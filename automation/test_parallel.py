# The contents of this file are subject to the Common Public Attribution License Version
# 1.0 (the “License”); you may not use this file except in compliance with the License.
# You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The
# License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have
# been added to cover use of software over a computer network and provide for limited
# attribution for the Original Developer. In addition, Exhibit A has been modified to be
# consistent with Exhibit B.
# Software distributed under the License is distributed on an “AS IS” basis, WITHOUT
# WARRANTY OF ANY KIND, either express or implied. See the License for the specific
# language governing rights and limitations under the License.
# The Original Code is RoutePilot.
# The Initial Developer of the Original Code is Krypto911. All portions of the code
# written by Krypto911 are Copyright (c) 2026 Krypto911. All Rights Reserved.
"""Parallel scheduler simulations: real guarded fixture processes, no live agents."""
import copy
import json
import time
import unittest
from unittest.mock import patch
import test_team
import team
from runner import Halt, atomic_json, read_json


class ParallelTests(unittest.TestCase):
    setUp = test_team.TeamTests.setUp
    tearDown = test_team.TeamTests.tearDown
    state = test_team.TeamTests.state
    save = test_team.TeamTests.save
    checks = test_team.TeamTests.checks

    def parallel(self):
        state=self.state()
        state.update(configured_concurrency=2,failures={})
        state['attempts']['RP-03']=0;state['task_elapsed']['RP-03']=0
        task=copy.deepcopy(self.queue['tasks'][2]);task.update(id='RP-04',depends_on=['RP-02'],acceptance=['location_routing'])
        self.queue['tasks'].append(task)
        state['board']['RP-04']=copy.deepcopy(state['board']['RP-03'])
        state['board']['RP-04'].update(id='RP-04',owner='assistant_voice',files=['app/location.mjs'])
        state['attempts']['RP-04']=0;state['task_elapsed']['RP-04']=0
        atomic_json(self.directory/'queue.json',self.queue)
        state['queue_digest']=team.digest(self.queue)
        self.save(state)

    def factory(self,role,stage,task,row,directory):
        self.calls.append((role,stage,task['id']))
        report={'outcome':'complete','checks':[{'id':task['acceptance'][0],'passed':True}],
                'role':role,'task_id':task['id'],'stage':stage,
                'decision':'approve' if 'review' in stage else 'ready','diff_sha256':row.get('diff_sha256',''),
                'changed_files':row['files'] if stage=='coding' else [],'findings':[],
                'blocker':{'category':'none','operation':'none','detail':''}}
        prefix=''
        if stage=='coding':
            prefix="from pathlib import Path\nPath("+repr(row['files'][0])+ ").write_text('export const value = 2;\\n')"
        return test_team.emit(report,prefix,delay=.4 if stage=='coding' else 0)

    def test_actual_overlap_and_disjoint_integration_preserves_budgets(self):
        self.parallel();before=self.state();seen=[]
        checkpoint=self.r.checkpoint
        def capture(event):
            seen.append(len(self.r.state.get('active_executions',[])))
            checkpoint(event)
        self.r.checkpoint=capture
        self.r.last_heartbeat=0
        self.assertEqual(self.r.run_parallel(self.factory,self.checks),0)
        state=self.state()
        self.assertEqual(state['completed'],['RP-01','RP-02','RP-03','RP-04'])
        self.assertEqual(state['attempts']['RP-03'],1)
        self.assertEqual(state['attempts']['RP-04'],1)
        self.assertEqual(state['deadline'],before['deadline'])
        # Guard intervals from durable lane evidence prove overlap, not labels.
        starts=[];ends=[]
        for p in self.directory.glob('workspaces/*/execution/progress.jsonl'):
            events=[json.loads(s) for s in p.read_text().splitlines()]
            starts += [e['time'] for e in events if e['event']=='child_started']
            ends += [e['time'] for e in events if e['event']=='process_finished']
        self.assertLess(max(starts),min(ends))
        self.assertTrue((self.project/'app/location.mjs').exists())
        self.assertEqual(state['tokens']-before['tokens'],36) # eight model calls + four checks
        self.assertTrue(all(r['worker_progress']['process_evidence']['cleanup_confirmed'] for k,r in state['board'].items() if k in ('RP-03','RP-04')))

    def test_scheduler_honors_role_and_ownership(self):
        self.parallel()
        self.assertEqual(self.r.ready_batch(self.queue),['RP-03','RP-04'])
        self.r.state['board']['RP-04']['owner']='data'
        self.assertEqual(self.r.ready_batch(self.queue),['RP-03'])
        self.r.state['board']['RP-04']['owner']='assistant_voice'
        self.r.state['board']['RP-04']['files']=['app/core.mjs']
        self.assertEqual(self.r.ready_batch(self.queue),['RP-03'])

    def test_global_error_cancels_sibling_and_no_integration(self):
        self.parallel()
        def factory(role,stage,task,row,directory):
            if stage=='coding' and task['id']=='RP-03':
                return [team.sys.executable,'-B','-c',"import time,json;time.sleep(.1);print(json.dumps({'type':'error','error':{'code':'sandbox','message':'sandbox failed'}}),flush=True);time.sleep(5)"]
            cmd=self.factory(role,stage,task,row,directory)
            if stage=='coding':cmd[-1]='import time\ntime.sleep(5)\n'+cmd[-1]
            return cmd
        start=time.monotonic()
        self.assertEqual(self.r.run_parallel(factory,self.checks),2)
        self.assertLess(time.monotonic()-start,4)
        state=self.state();self.assertEqual(state['reason'],'sandbox')
        self.assertEqual(state['completed'],['RP-01','RP-02'])
        self.assertFalse(state['active_executions'])
        for p in self.directory.glob('workspaces/*/execution/state.json'):
            lane=read_json(p);self.assertTrue(lane['process_evidence']['cleanup_confirmed']);self.assertIsNone(lane['child_pid'])

    def test_resize_archives_stop_without_reset_or_launch(self):
        before=self.state()
        self.r.stop()
        self.r.probe=lambda:(6000,20,5000)
        atomic_json(self.directory/'authorization.json',{})
        with patch.object(team,'DEADLINE',before['deadline']),patch.object(team,'SESSION',before['session_id']):
            result=self.r.resume_resize()
        after=self.state()
        self.assertEqual(result['status'],'prepared_not_running')
        for k in ('attempts','task_elapsed','tokens','deadline','completed'):
            self.assertEqual(before[k],after[k])
        self.assertFalse((self.directory/'STOP').exists())
        self.assertTrue(list(self.directory.glob('resize-recovery-*/rearmed-STOP')))
        self.assertEqual(after['configured_concurrency'],2)
        self.assertFalse((self.directory/'launch.json').exists())

    def test_interrupted_resize_replays_without_erasing_stop_history(self):
        before=self.state();self.r.stop();self.r.probe=lambda:(6000,20,5000)
        atomic_json(self.directory/'authorization.json',{})
        import team_parallel
        original=team_parallel.atomic_json
        failed=False
        def fail(path,value):
            nonlocal failed
            if path==self.directory/'queue.json' and not failed:
                failed=True
                raise OSError('synthetic interrupted resize')
            original(path,value)
        with patch.object(team,'DEADLINE',before['deadline']),patch.object(team,'SESSION',before['session_id']):
            with patch.object(team_parallel,'atomic_json',side_effect=fail),self.assertRaises(OSError):
                self.r.resume_resize()
            self.assertTrue((self.directory/'STOP').exists())
            self.assertEqual(self.r.resume_resize()['status'],'prepared_not_running')
        self.assertEqual(self.state()['attempts'],before['attempts'])
        self.assertFalse((self.directory/'resize-transition.json').exists())
        self.assertEqual(len(list(self.directory.glob('resize-recovery-*/rearmed-STOP'))),1)

    def test_pending_transition_prevents_actual_launch(self):
        import launch
        before=self.state()
        for name in ('resize-transition.json','deadline-transition.json'):
            atomic_json(self.directory/name,{'synthetic':True})
            with patch('team.Team',return_value=self.r),patch.object(team,'DEADLINE',before['deadline']),patch.object(team,'SESSION',before['session_id']),patch('launch.detach_supervisor') as detach:
                with self.assertRaisesRegex(Halt,'existing_team_review_required'):
                    launch.launch_team()
                detach.assert_not_called()
            (self.directory/name).unlink()

    def test_resize_refuses_without_stop_receipt(self):
        before=self.state()
        with patch.object(team,'DEADLINE',before['deadline']),patch.object(team,'SESSION',before['session_id']),self.assertRaisesRegex(Halt,'resize_stop_receipt_required'):
            self.r.resume_resize()

    def test_external_main_edit_rejected_after_claim(self):
        self.parallel();self.r.expected_main=team.inventory(self.project)
        row=self.r.claim('RP-03');directory=self.r.assignment(row,1)
        (self.project/'app/core.mjs').write_text('external change')
        with self.assertRaisesRegex(Halt,'main_tree_changed'):
            self.r.inspect_diff(row,directory)

    def test_task_rejection_continues_independent_work(self):
        self.parallel()
        s=self.state();s['attempts']['RP-03']=1;self.save(s)
        def factory(role,stage,task,row,directory):
            cmd=self.factory(role,stage,task,row,directory)
            if task['id']=='RP-03' and stage=='peer_review':
                cmd[-1]=cmd[-1].replace('approve','reject')
            return cmd
        self.assertEqual(self.r.run_parallel(factory,self.checks),2)
        self.assertIn('RP-04',self.state()['completed'])
        self.assertEqual(self.state()['board']['RP-03']['blocker'],'retry_limit')
        self.assertEqual(self.state()['reason'],'task_specific_blockers')


if __name__=='__main__': unittest.main()
