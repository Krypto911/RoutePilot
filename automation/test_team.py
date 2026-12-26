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
"""Serial team simulations. No live Codex or detached launcher is executed."""
import copy
import json
from pathlib import Path
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

from runner import ROOT, Halt, atomic_json
import team
from team import Team, allowed, overlaps, inventory


def emit(final, prefix='', delay=0):
    events = [{'type': 'item.completed', 'item': {'type': 'agent_message', 'text': json.dumps(final)}},
              {'type': 'turn.completed', 'usage': {'input_tokens': 2, 'output_tokens': 1}}]
    code = 'import time\n' + prefix + '\n'
    if delay:
        code += f'time.sleep({delay})\n'
    for event in events:
        code += 'print(' + repr(json.dumps(event)) + ',flush=True)\n'
    return [sys.executable, '-B', '-c', code]


class TeamTests(unittest.TestCase):
    def setUp(self):
        base = ROOT / '.automation/tests'
        base.mkdir(exist_ok=True)
        self.tmp = tempfile.TemporaryDirectory(dir=base)
        self.base = Path(self.tmp.name)
        self.project = self.base / 'project'
        self.project.mkdir()
        (self.project/'app').mkdir()
        (self.project/'app/core.mjs').write_text('export const value = 1;\n')
        (self.project/'tests').mkdir()
        for name in team.TRACKED_DOCS + team.CONTROL_DOCS:
            path = self.project/name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text('Synthetic fixture\n')
        self.source = self.project/'.automation/recovery-session'
        self.source.mkdir(parents=True)
        self.directory = self.project/'records'
        self.directory.mkdir()
        self.patches = [patch.object(team, 'ROOT', self.project), patch.object(team, 'SOURCE', self.source)]
        for p in self.patches:p.start()
        self.r = Team(self.directory, resource_probe=lambda:(600,20,5000))
        queue = json.loads((ROOT/'.automation/recovery-session/queue.json').read_text())
        queue['tasks'] = queue['tasks'][:3]
        queue.pop('session_started_at', None)
        queue['limits'].update(session_seconds=30, task_seconds=20, attempt_seconds=10)
        for task in queue['tasks']:task['budget_seconds'] = 20
        self.queue = queue
        atomic_json(self.directory/'queue.json', queue)
        previous = json.loads((ROOT/'.automation/recovery-session/state.json').read_text())
        previous.update(deadline=time.time()+30, status='prepared', reason=None, phase='prepared',
                        active_role=None, child_pid=None, supervisor_pid=None, resource_peaks={},
                        queue_digest=team.digest(queue), instructions_digest=self.r.instruction_digest(),
                        swap_baseline=20, board={}, last_diagnostic=None)
        for key in list(previous['attempts']):
            if key not in ('RP-01','RP-02','RP-03'):
                previous['attempts'].pop(key); previous['task_elapsed'].pop(key)
        for task in queue['tasks']:
            key = task['id']
            previous['board'][key] = {'id':key,'title':task['title'],'owner':team.OWNERS[key],
                  'dependencies':task['depends_on'],'files':['app/core.mjs'], 'deadline':previous['deadline'],
                  'budget_seconds':20,'attempt_budget':2,'attempt_seconds':10,
                  'status':'accepted' if key in previous['completed'] else 'pending',
                  'changed_files':[],'check_results':[],'review_outcome':None,'blocker':None}
        self.r.state = previous
        self.r.checkpoint('test_prepared')
        self.calls = []

    def tearDown(self):
        for p in reversed(self.patches):p.stop()
        self.tmp.cleanup()

    def state(self):return json.loads((self.directory/'state.json').read_text())

    def save(self, state):
        atomic_json(self.directory/'state.json', state)
        self.r.state = state

    def factory(self, role, stage, task, row, directory, decision=None):
        self.calls.append((role,stage))
        final = {'outcome':'complete','checks':[{'id':task['acceptance'][0],'passed':True}],
                 'role':role,'task_id':task['id'],'stage':stage,
                 'decision':decision or ('approve' if 'review' in stage else 'ready'),
                 'diff_sha256':row.get('diff_sha256',''), 'changed_files':['app/core.mjs'] if stage=='coding' else [],
                 'findings':[], 'blocker':{'category':'none','operation':'none','detail':''}}
        prefix = ''
        if stage == 'coding':
            prefix = "from pathlib import Path\nPath('app/core.mjs').write_text('export const value = 2;\\n')"
        return emit(final,prefix)

    def checks(self, task, row, root, report, passed=True):
        atomic_json(report, {'task':task['id'],'passed':passed,'checks':[{'check':'synthetic_independent','passed':passed}]})
        final={'outcome':'complete' if passed else 'retryable','checks':[{'id':task['acceptance'][0],'passed':passed}]}
        return emit(final)

    def test_full_pipeline_separate_roles_and_real_diff(self):
        before = self.state()
        self.assertEqual(self.r.run_team(self.factory,self.checks),0)
        state = self.state()
        self.assertEqual(self.calls,[('coordinator','intake'),('data','coding'),('quality','peer_review'),('coordinator','integration_review')])
        self.assertEqual((self.project/'app/core.mjs').read_text(),'export const value = 2;\n')
        self.assertEqual(state['completed'],['RP-01','RP-02','RP-03'])
        self.assertEqual(state['attempts']['RP-03'],2)
        self.assertEqual(state['deadline'],before['deadline'])
        self.assertGreater(state['task_elapsed']['RP-03'],before['task_elapsed']['RP-03'])
        row=state['board']['RP-03']
        self.assertEqual(row['status'],'accepted')
        self.assertEqual(row['reviewer'],'quality')
        self.assertEqual(len(row['check_results']),2)
        self.assertTrue(all(c['passed'] for c in row['check_results']))
        directory=self.project/row['workspace']
        # Relative workspace may contain ..? Production is under ROOT; test's
        # patched ROOT siblings are represented by absolute-like paths below.
        self.assertTrue(row['diff_sha256'])

    def test_intake_has_its_own_honest_gate(self):
        def factory(role,stage,task,row,directory):
            if stage == 'intake':
                self.assertEqual(task['acceptance'], ['intake_scope'])
                self.assertEqual((directory/'candidate/app/core.mjs').read_text(), 'export const value = 1;\n')
            elif stage == 'peer_review':
                self.assertEqual(task['acceptance'], ['peer_review_diff'])
            elif stage == 'coding':
                self.assertEqual(task['acceptance'], ['trip_persistence'])
            return self.factory(role,stage,task,row,directory)
        self.assertEqual(self.r.run_team(factory,self.checks),0)

    def test_contradictory_coding_decision_cannot_skip_checks(self):
        def factory(role,stage,task,row,directory):
            return self.factory(role,stage,task,row,directory,'blocked' if stage=='coding' else None)
        with patch.object(self.r, 'check_candidate') as checks:
            self.assertEqual(self.r.run_team(factory,self.checks),2)
            checks.assert_not_called()
        self.assertEqual(self.state()['reason'],'role_report_blocked')
        self.assertNotIn(('quality','peer_review'),self.calls)
        self.assertEqual((self.project/'app/core.mjs').read_text(),'export const value = 1;\n')

    def test_corrective_retry_preserves_partial_candidate(self):
        state=self.state();state['attempts']['RP-03']=0;state['task_elapsed']['RP-03']=0;self.save(state)
        coding_calls=0
        reviews=0
        def factory(role,stage,task,row,directory):
            nonlocal coding_calls,reviews
            if stage=='coding':
                coding_calls+=1
                if coding_calls==2:
                    self.assertEqual((directory/'candidate/app/core.mjs').read_text(),'export const value = 2;\n')
            decision=None
            if stage=='peer_review':
                reviews+=1
                if reviews==1:decision='reject'
            return self.factory(role,stage,task,row,directory,decision)
        self.assertEqual(self.r.run_team(factory,self.checks),0)
        self.assertEqual(self.state()['attempts']['RP-03'],2)
        self.assertEqual(len(list(self.directory.glob('workspaces/*/baseline.json'))),2)

    def test_rejected_review_never_integrates(self):
        def factory(role,stage,task,row,directory):
            return self.factory(role,stage,task,row,directory,'reject' if stage=='peer_review' else None)
        self.assertEqual(self.r.run_team(factory,self.checks),2)
        self.assertEqual(self.state()['reason'],'retry_limit')
        self.assertEqual(self.state()['board']['RP-03']['review_outcome'],'rejected')
        self.assertEqual((self.project/'app/core.mjs').read_text(),'export const value = 1;\n')
        self.assertEqual(self.state()['completed'],['RP-01','RP-02'])

    def test_claim_race_exactly_one_owner(self):
        results=[]
        barrier=threading.Barrier(2)
        def claim():
            r=Team(self.directory,resource_probe=lambda:(600,20,5000))
            barrier.wait()
            try:r.claim('RP-03');results.append('claimed')
            except Halt as error:results.append(error.reason)
        threads=[threading.Thread(target=claim) for _ in range(2)]
        for t in threads:t.start()
        for t in threads:t.join(timeout=3)
        self.assertEqual(sorted(results),['claimed','task_already_claimed'])

    def test_dependencies_file_ownership_and_capacity(self):
        state=self.state();state['board']['RP-02']['status']='pending';self.save(state)
        with self.assertRaisesRegex(Halt,'dependencies_incomplete'):self.r.claim('RP-03')
        state['board']['RP-02']['status']='accepted'
        state['board']['RP-01']['status']='running';self.save(state)
        with self.assertRaisesRegex(Halt,'file_ownership_conflict'):self.r.claim('RP-03')
        state['board']['RP-01']['files']=['README.md'];self.save(state)
        with self.assertRaisesRegex(Halt,'capacity_limit'):self.r.claim('RP-03')

    def test_glob_overlap(self):
        self.assertTrue(overlaps(['app/**'],['app/core.mjs']))
        self.assertTrue(overlaps(['app/x.mjs'],['app/**']))
        self.assertFalse(overlaps(['tests/**'],['app/**']))
        self.assertFalse(allowed('app-other/file',['app/**']))

    def test_expires_before_claim_preserves_attempts(self):
        state=self.state();state['deadline']=time.time()-1;self.save(state)
        with self.assertRaisesRegex(Halt,'session_timeout'):self.r.claim('RP-03')
        self.assertEqual(self.state()['attempts'],state['attempts'])

    def test_genuine_error_cleans_worker_and_stops_all(self):
        def factory(role,stage,task,row,directory):
            if stage=='coding':
                event={'type':'error','error':{'code':'sandbox','message':'sandbox failed'}}
                return [sys.executable,'-B','-c',"import time;print("+repr(json.dumps(event))+",flush=True);time.sleep(5)"]
            return self.factory(role,stage,task,row,directory)
        self.assertEqual(self.r.run_team(factory,self.checks),2)
        state=self.state()
        self.assertEqual(state['reason'],'sandbox')
        self.assertEqual(state['process_evidence']['exit_source'],'supervisor_cleanup')
        self.assertIsNone(state['process_evidence']['agent_exit_code'])
        self.assertTrue(state['process_evidence']['cleanup_confirmed'])
        self.assertIsNone(state['child_pid'])
        self.assertEqual(state['board']['RP-03']['status'],'blocked')
        self.assertEqual(state['attempts']['RP-03'],2)

    def test_worker_crash_has_no_automatic_reassignment(self):
        def factory(role,stage,task,row,directory):
            if stage=='coding':return [sys.executable,'-B','-c','raise SystemExit(7)']
            return self.factory(role,stage,task,row,directory)
        self.assertEqual(self.r.run_team(factory,self.checks),2)
        self.assertEqual(self.state()['reason'],'agent_exit')
        self.assertEqual(self.state()['process_evidence']['agent_exit_code'],7)
        with self.assertRaisesRegex(Halt,'existing_team_review_required'):
            self.r.run_team(self.factory,self.checks)

    def test_expiry_during_call_cleans_process(self):
        state=self.state();state['deadline']=time.time()+.25;self.save(state)
        def factory(role,stage,task,row,directory):
            command=self.factory(role,stage,task,row,directory)
            command[-1]='import time\ntime.sleep(2)\n'+command[-1]
            return command
        self.assertEqual(self.r.run_team(factory,self.checks),2)
        state=self.state()
        self.assertEqual(state['reason'],'session_timeout')
        self.assertTrue(state['process_evidence']['cleanup_confirmed'])
        self.assertEqual(state['board']['RP-03']['status'],'expired')

    def test_unowned_file_blocks_integration(self):
        def factory(role,stage,task,row,directory):
            command=self.factory(role,stage,task,row,directory)
            if stage=='coding':command[-1]="from pathlib import Path\nPath('README.md').write_text('wrong')\n"+command[-1]
            return command
        self.assertEqual(self.r.run_team(factory,self.checks),2)
        self.assertEqual(self.state()['reason'],'file_ownership_violation')
        self.assertEqual((self.project/'README.md').read_text(),'Synthetic fixture\n')

    def test_same_author_cannot_approve_diff(self):
        row=self.r.claim('RP-03')
        directory=self.r.assignment(row,2)
        row['reviewer']=row['owner'];row['review_outcome']='approved'
        self.r.inspect_diff(row,directory)
        with self.assertRaisesRegex(Halt,'peer_review_required'):
            self.r.integrate(self.queue,self.queue['tasks'][2],row,directory,self.checks)

    def test_assignment_refuses_previous_live_process(self):
        row=self.r.claim('RP-03')
        self.r.state['child_pid']=999999
        with self.assertRaisesRegex(Halt,'previous_worker_not_stopped'):
            self.r.assignment(row,2)

    def test_launcher_duplicate_and_expiry_refuse_before_detach(self):
        import launch
        state=self.state()
        with patch('team.Team', return_value=self.r), patch.object(team,'DEADLINE',state['deadline']), \
             patch.object(team,'SESSION',state['session_id']), patch.object(self.r,'authorize'), \
             patch('team_permissions.verify_worker_permissions') as permissions, \
             patch('launch.detach_supervisor',return_value={'status':'synthetic_detach'}) as detach:
            self.assertEqual(launch.launch_team()['status'],'synthetic_detach')
            with self.assertRaisesRegex(Halt,'existing_team_review_required'):
                launch.launch_team()
            self.assertEqual(detach.call_count,1)
            permissions.assert_called_once_with(self.r)
        # No real fork occurred. A separate expired fixture cannot claim a receipt.
        expired=self.directory/'expired';expired.mkdir()
        r=Team(expired,resource_probe=lambda:(600,20,5000))
        state['deadline']=time.time()-1
        atomic_json(expired/'state.json',state);atomic_json(expired/'queue.json',self.queue)
        with patch('team.Team',return_value=r),patch.object(team,'DEADLINE',state['deadline']), \
             patch('launch.detach_supervisor') as detach, self.assertRaisesRegex(Halt,'session_timeout'):
            launch.launch_team()
        self.assertFalse((expired/'launch.json').exists())
        detach.assert_not_called()

    def test_normal_sandbox_command_and_role_inputs(self):
        row=self.state()['board']['RP-03']
        path=self.project
        for readonly in (True,False):
            cmd=self.r.model_command(path,readonly)
            self.assertEqual(cmd[cmd.index('--sandbox')+1],'read-only' if readonly else 'workspace-write')
            self.assertEqual(cmd[cmd.index('--cd')+1],str(path))
            self.assertIn('--no-daemon',cmd)
            self.assertIn('--ignore-user-config',cmd)
            self.assertFalse(any('bypass' in arg for arg in cmd))
            self.assertIn('features.multi_agent=false',cmd)
        for role in team.ROLES:
            prompt=self.r.task_prompt(self.queue,self.queue['tasks'][2],row,role,'coding',path)
            self.assertIn(team.utc(self.r.state['deadline']),prompt)
            self.assertIn('historical_stop',prompt)
            self.assertIn('assigned_files',prompt)

    def test_stop_latch_before_call(self):
        self.r.stop()
        self.assertEqual(self.r.run_team(self.factory,self.checks),2)
        self.assertEqual(self.calls,[])
        self.assertEqual(self.state()['reason'],'stopped')

    def test_claim_refuses_exhausted_attempts(self):
        state=self.state();state['attempts']['RP-03']=2;self.save(state)
        with self.assertRaisesRegex(Halt,'retry_limit'):self.r.claim('RP-03')

    def test_integration_failure_retains_journal_and_partial_changes(self):
        def checks(task,row,root,report):return self.checks(task,row,root,report,root!=self.project)
        self.assertEqual(self.r.run_team(self.factory,checks),2)
        self.assertEqual(self.state()['reason'],'integration_checks_failed')
        self.assertNotIn('RP-03',self.state()['completed'])
        journals=list(self.directory.glob('workspaces/*/integration.json'))
        self.assertEqual(len(journals),1)
        journal=json.loads(journals[0].read_text())
        self.assertEqual(journal['stage'],'interrupted_or_failed')
        self.assertEqual(journal['applied'],['app/core.mjs'])
        self.assertEqual((journals[0].parent/'before/app/core.mjs').read_text(),'export const value = 1;\n')

    def test_recovery_reconciles_partial_changes_without_budget_reset(self):
        def checks(task,row,root,report):return self.checks(task,row,root,report,root!=self.project)
        self.r.run_team(self.factory,checks)
        before=self.state()
        self.assertEqual(self.r.recover(),2)
        after=self.state()
        for key in ('attempts','task_elapsed','tokens','deadline','completed','status'):
            self.assertEqual(after[key],before[key])
        evidence=json.loads((self.project/after['recovery_record']).read_text())
        self.assertTrue(evidence['project_lock_reacquired'])
        self.assertFalse(evidence['automatic_resume'])
        self.assertEqual(evidence['workspaces'][0]['main_file_states']['app/core.mjs'],'candidate')

    def test_check_wrapper_keeps_sandbox_and_serial_node_tests(self):
        import team_checks
        command=team_checks.sandbox_command(self.project,['node','--test','--test-concurrency=1','tests/a.test.mjs'])
        self.assertEqual(command[:3],['codex','--no-daemon','sandbox'])
        self.assertTrue(any('extends=":read-only"' in part for part in command))
        self.assertIn('--include-managed-config',command)
        self.assertIn('--permission-profile',command)
        self.assertTrue(any('network={enabled=false}' in part for part in command))
        self.assertTrue(any('\":slash_tmp\"=\"read\"' in part for part in command))
        self.assertIn('--test-concurrency=1',command)
        self.assertFalse(any('bypass' in arg for arg in command))


if __name__ == '__main__':unittest.main()
