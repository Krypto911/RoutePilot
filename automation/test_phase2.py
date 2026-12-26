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
"""Offline tests: fixture subprocesses only; never detach or execute a model."""
import copy
import json
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import patch
import phase2
import team
from runner import ROOT, Halt, atomic_json, read_json
from test_team import emit


class Phase2Tests(unittest.TestCase):
    def setUp(self):
        base=ROOT/'.automation/tests';base.mkdir(exist_ok=True)
        self.temp=tempfile.TemporaryDirectory(dir=base);self.project=Path(self.temp.name)
        original=phase2.Phase2Team(self.project/'inventory-helper')
        names=original.source_inventory(ROOT)
        team.copy_files(ROOT,self.project,names)
        self.old=self.project/'.automation/recovery-session/team/state.json';self.old.parent.mkdir(parents=True)
        atomic_json(self.old,{'status':'complete','active_executions':[],'child_pid':None,'attempts':{'RP-03':2},'tokens':7346650})
        self.old_bytes=self.old.read_bytes()
        self.patches=[patch.object(phase2,'ROOT',self.project),patch.object(team,'ROOT',self.project)]
        for p in self.patches:p.start()
        self.r=phase2.Phase2Team(self.project/'records',resource_probe=lambda:(7000,0,5000))
        self.calls=[]
        phase2.prepare(self.r)

    def tearDown(self):
        for p in reversed(self.patches):p.stop()
        self.temp.cleanup()

    def test_preparation_and_preflight_do_not_start_clock(self):
        before=self.r.path('state.json').read_bytes()
        with self.r.lock(): result=self.r.preflight_locked(permissions=False)
        self.assertIsNone(self.r.status()['deadline']);self.assertIsNone(self.r.status()['started_at'])
        self.assertFalse(self.r.status()['team_running']);self.assertEqual(result['configured_concurrency'],2)
        self.assertEqual(self.r.path('state.json').read_bytes(),before)
        self.assertEqual(self.old.read_bytes(),self.old_bytes)
        self.assertFalse(self.r.path('launch.json').exists())
        with self.assertRaisesRegex(Halt,'already_prepared'):phase2.prepare(self.r)

    def test_launch_clock_once_and_failed_detach_cannot_reset(self):
        with self.r.lock():
            self.r.preflight_locked(permissions=False)
            with patch.object(phase2.time,'time',return_value=1800000000):self.r.anchor_launch()
        state=read_json(self.r.path('state.json'))
        self.assertEqual(state['deadline']-state['started_at'],43200)
        with self.assertRaisesRegex(Halt,'existing_session_review_required'):self.r.anchor_launch()
        self.assertEqual(read_json(self.r.path('state.json'))['deadline'],1800043200)
        self.assertEqual(self.old.read_bytes(),self.old_bytes)

    def test_stop_and_recovery_preserve_attempts_and_deadline(self):
        with self.r.lock():self.r.anchor_launch()
        s=read_json(self.r.path('state.json'));s.update(status='running',supervisor_pid=999999)
        s['attempts']['P2-01']=2;atomic_json(self.r.path('state.json'),s)
        self.r.stop();self.r.recover()
        result=read_json(self.r.path('state.json'))
        self.assertEqual(result['attempts']['P2-01'],2);self.assertEqual(result['deadline'],s['deadline'])
        self.assertEqual(result['status'],'interrupted');self.assertTrue(self.r.path('STOP').exists())
        self.assertTrue(self.r.path('launch.json').exists())
        with self.r.lock(),self.assertRaises(Halt):self.r.preflight_locked(permissions=False)

    def test_queue_and_ownership_constraints(self):
        q=read_json(self.r.path('queue.json'))
        self.assertEqual(self.r.ready_batch(q),['P2-01','P2-06'])
        self.r.state['board']['P2-01']['status']='accepted'
        self.assertEqual(self.r.ready_batch(q),['P2-03','P2-04'])
        self.r.state['board']['P2-04']['files']=['app/live-session.mjs']
        self.assertNotIn('P2-04',self.r.ready_batch(q))
        q['limits']['session_seconds']=43201
        with self.assertRaises(Halt):self.r.validate_task_queue(q)

    def test_sandbox_and_provider_controls(self):
        cmd=self.r.model_command(self.project,False)
        self.assertIn('sandbox_workspace_write.network_access=false',cmd)
        self.assertIn('forced_login_method="chatgpt"',cmd)
        self.assertIn('features.apps=false',cmd)
        self.assertTrue(cmd[cmd.index('--output-schema')+1].endswith('phase2-result.schema.json'))
        self.assertFalse(phase2.config()['provider_calls'])
        manifest=self.r.source_inventory(self.project)
        self.assertIn('connected/providers.py',manifest)
        self.assertFalse(any('.automation/' in n or '.codex/' in n for n in manifest))

    def test_shared_lock_prevents_duplicate_and_changed_source_blocks(self):
        other=phase2.Phase2Team(self.project/'other',resource_probe=lambda:(7000,0,5000))
        other.lock_path=self.r.lock_path
        with self.r.lock(),self.assertRaisesRegex(Halt,'already_active'): 
            with other.lock():pass
        (self.project/'app/voice.mjs').write_text('changed')
        with self.r.lock(),self.assertRaisesRegex(Halt,'source_changed'):self.r.preflight_locked(permissions=False)

    def test_direct_run_without_manual_receipt_refused(self):
        with self.assertRaises((Halt,FileNotFoundError)):self.r.run_parallel()
        self.assertIsNone(read_json(self.r.path('state.json'))['deadline'])

    def test_failure_isolation_and_genuine_global_stops(self):
        from phase2_checks import check_failure
        trace="FAIL: test_example (test_connected.ProviderTests)\nTraceback (most recent call last):\nAssertionError: expected result\nFAILED (failures=1)\n"
        self.assertIsNone(check_failure('backend_regressions',1,trace))
        self.assertEqual(check_failure('backend_regressions',1,trace+'\nPermissionError: [Errno 30] Read-only file system'),'sandbox')
        self.assertEqual(check_failure('backend_regressions',1,'authentication failed'),'authentication')
        self.assertEqual(check_failure('backend_regressions',1,'Traceback (most recent call last):\nlauncher crashed'),'stderr_error')
        checks=[{'id':'phase_two_checks','passed':False}]
        self.assertNotEqual(self.r.failure_signature({'id':'P2-03'},checks),self.r.failure_signature({'id':'P2-04'},checks))
        self.r.current_report=None
        event={'type':'error','error':{'code':'sandbox','message':'sandbox failure'}}
        with self.assertRaisesRegex(Halt,'sandbox'):
            self.r.consume(json.dumps(event).encode(),{'commands':set(),'final':None,'metered':False},{'id':'P2-01'})

    def test_clock_tampering_and_third_attempt_rejected(self):
        with self.r.lock():self.r.anchor_launch()
        q=read_json(self.r.path('queue.json'));self.r.monotonic_deadline=time.monotonic()+43200
        self.r.state['deadline']+=1
        with self.assertRaisesRegex(Halt,'clock_changed'):self.r.guards(q)
        self.r.state['deadline']-=1;self.r.state['attempts']['P2-01']=2
        atomic_json(self.r.path('state.json'),self.r.state)
        with self.assertRaisesRegex(Halt,'retry_limit'):self.r.claim('P2-01')

    def factory(self,role,stage,task,row,directory):
        self.calls.append((role,stage,task['id']))
        report={'outcome':'complete','checks':[{'id':task['acceptance'][0],'passed':True}],
                'role':role,'task_id':task['id'],'stage':stage,
                'decision':'approve' if 'review' in stage else 'ready','diff_sha256':row.get('diff_sha256',''),
                'changed_files':row['files'] if stage=='coding' else [],'findings':[],
                'blocker':{'category':'none','operation':'none','detail':''}}
        prefix=''
        if stage=='coding':
            names=phase2.config()['tasks'][int(task['id'][-2:])-1]['required_files']
            prefix='from pathlib import Path\n'+ '\n'.join('Path('+repr(n)+').write_text("synthetic fixture\\n")' for n in names)
        return emit(report,prefix,delay=.3 if stage=='coding' else 0)

    def checks(self,task,row,root,report):
        value={'task':row['id'],'passed':True,'checks':[]}
        prefix='from pathlib import Path\nPath('+repr(str(report))+').write_text('+repr(json.dumps(value))+')'
        return emit({'outcome':'complete','checks':[{'id':'phase_two_checks','passed':True}]},prefix)

    def test_exhausted_task_does_not_cancel_independent_work(self):
        with self.r.lock():self.r.anchor_launch()
        def factory(role,stage,task,row,directory):
            cmd=self.factory(role,stage,task,row,directory)
            if task['id']=='P2-01' and stage=='coding':
                report={'outcome':'retryable','checks':[{'id':task['acceptance'][0],'passed':False}],
                    'role':role,'task_id':task['id'],'stage':stage,'decision':'reject','diff_sha256':'',
                    'changed_files':[],'findings':[],'blocker':{'category':'none','operation':'none','detail':''}}
                return emit(report)
            return cmd
        self.assertEqual(self.r.run_parallel(factory,self.checks),2)
        s=read_json(self.r.path('state.json'))
        self.assertEqual(s['attempts']['P2-01'],2)
        self.assertEqual(s['board']['P2-01']['status'],'blocked')
        self.assertIn('P2-06',s['completed'])
        self.assertEqual(s['reason'],'task_specific_blockers')

    def test_full_scheduler_fixture_roles_review_integration_cleanup(self):
        with self.r.lock():self.r.anchor_launch()
        deadline=self.r.state['deadline'];before=self.old.read_bytes()
        self.assertEqual(self.r.run_parallel(self.factory,self.checks),0)
        s=read_json(self.r.path('state.json'))
        self.assertEqual(s['status'],'complete');self.assertEqual(len(s['completed']),8)
        self.assertEqual(s['deadline'],deadline);self.assertEqual(self.old.read_bytes(),before)
        self.assertEqual(set(s['attempts'].values()),{1})
        self.assertEqual(set(r for r,_,_ in self.calls),set(team.ROLES))
        for row in s['board'].values():
            self.assertNotEqual(row['owner'],row['reviewer'])
            self.assertTrue(row['worker_progress']['process_evidence']['cleanup_confirmed'])
        self.assertEqual(s['active_executions'],[])
        # Actual fixture coding guard lifetimes overlap, rather than a cap label alone.
        intervals=[]
        for f in self.r.path('workspaces').glob('*/execution/progress.jsonl'):
            events=[json.loads(line) for line in f.read_text().splitlines()]
            starts=[e['time'] for e in events if e['event']=='child_started'];ends=[e['time'] for e in events if e['event']=='process_finished']
            intervals.append((starts[0],ends[-1]))
        self.assertTrue(any(max(a[0],b[0])<min(a[1],b[1]) for i,a in enumerate(intervals) for b in intervals[i+1:]))

if __name__=='__main__':unittest.main()
