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
"""Explicit stderr recovery preserves history and remaining budgets."""
import copy
import json
import unittest
from unittest.mock import patch
import test_parallel
import team
from runner import Halt, atomic_json, read_json
from team_stderr_recovery import resume_stderr_repair


class StderrRecoveryTests(unittest.TestCase):
    setUp=test_parallel.ParallelTests.setUp
    tearDown=test_parallel.ParallelTests.tearDown
    state=test_parallel.ParallelTests.state
    save=test_parallel.ParallelTests.save
    parallel=test_parallel.ParallelTests.parallel

    def fixture(self):
        self.parallel()
        s=self.state();s.update(status='blocked_failure',reason='stderr_error',active_task=None,
                               active_executions=[],child_pid=None)
        for key in ('RP-03','RP-04'):
            row=s['board'][key];row.update(status='running');s['attempts'][key]=1;s['task_elapsed'][key]=2.5
            d=self.directory/'workspaces'/(key+'-attempt-1');d.mkdir(parents=True)
            row['workspace']=str(d.relative_to(self.project))
            baseline=team.inventory(self.project);atomic_json(d/'baseline.json',baseline)
            (d/'candidate').mkdir();team.copy_files(self.project,d/'candidate',baseline)
            (d/'candidate'/row['files'][0]).write_text('preserved partial fixture\n')
            lane=copy.deepcopy(s);lane.update(active_task=key,child_pid=None,
                process_evidence={'attempt':1,'cleanup_confirmed':True,'stop_reason':'stderr_error' if key=='RP-03' else 'stopped'},
                last_diagnostic={'classification':'stderr_error','source':'stderr'})
            (d/'execution').mkdir();atomic_json(d/'execution/state.json',lane)
        atomic_json(self.directory/'launch.json',{'pid':123,'historical':True})
        self.save(s);return s

    def recover(self):
        s=self.state()
        with patch.object(team,'SESSION',s['session_id']),patch.object(team,'DEADLINE',s['deadline']):
            return resume_stderr_repair(self.r)

    def test_preserves_budgets_partial_candidates_and_receipt(self):
        before=self.fixture();result=self.recover();after=self.state()
        self.assertEqual(result['status'],'prepared_not_running')
        for name in ('attempts','task_elapsed','tokens','failures','deadline','completed','configured_concurrency'):
            self.assertEqual(before[name],after[name])
        for key in ('RP-03','RP-04'):
            row=after['board'][key];self.assertEqual(row['status'],'pending')
            self.assertEqual(row['deadline'],before['board'][key]['deadline'])
            self.assertEqual(row['previous_workspace'],before['board'][key]['workspace'])
            self.assertEqual((self.project/row['workspace']/'candidate'/row['files'][0]).read_text(),'preserved partial fixture\n')
        archive=self.project/after['stderr_recovery']['archive']
        self.assertEqual(read_json(archive/'state.json'),before)
        self.assertTrue((archive/'rearmed-launch.json').exists());self.assertFalse((self.directory/'launch.json').exists())
        with self.assertRaisesRegex(Halt,'stderr_shutdown_required'):self.recover()

    def test_real_stops_and_unconfirmed_cleanup_refuse_rearm(self):
        before=self.fixture()
        for reason in ('authentication','sandbox','usage_limit','approval_required','resources','agent_exit'):
            s=copy.deepcopy(before);s['reason']=reason;self.save(s)
            with self.assertRaisesRegex(Halt,'stderr_shutdown_required'):self.recover()
        self.save(before);(self.directory/'STOP').write_text('user stop')
        with self.assertRaisesRegex(Halt,'stopped'):self.recover()
        (self.directory/'STOP').unlink()
        path=self.project/before['board']['RP-03']['workspace']/'execution/state.json'
        lane=read_json(path);lane['process_evidence']['cleanup_confirmed']=False;atomic_json(path,lane)
        with self.assertRaisesRegex(Halt,'worker_cleanup_unconfirmed'):self.recover()
        self.assertEqual(self.state(),before)

    def test_exhausted_attempt_not_replenished(self):
        s=self.fixture();s['attempts']['RP-03']=2;self.save(s)
        p=self.project/s['board']['RP-03']['workspace']/'execution/state.json'
        lane=read_json(p);lane['process_evidence']['attempt']=2;atomic_json(p,lane)
        self.recover();after=self.state()
        self.assertEqual(after['attempts']['RP-03'],2);self.assertEqual(after['board']['RP-03']['status'],'blocked')
        self.assertEqual(after['board']['RP-04']['status'],'pending')

    def test_explicit_fatal_stderr_cannot_use_generic_recovery(self):
        before=self.fixture()
        p=self.project/before['board']['RP-03']['workspace']/'execution/state.json'
        lane=read_json(p);lane['last_diagnostic']['message']='fatal [redacted]';atomic_json(p,lane)
        with self.assertRaisesRegex(Halt,'terminal_stderr_review_required'):self.recover()
        self.assertEqual(self.state(),before)

    def test_ownership_and_partial_integration_refuse_rearm(self):
        s=self.fixture();d=self.project/s['board']['RP-03']['workspace']
        p=d/'candidate/app/not-owned.mjs';p.write_text('out of scope')
        with self.assertRaisesRegex(Halt,'file_ownership_violation'):self.recover()
        p.unlink();atomic_json(d/'integration.json',{'stage':'applying'})
        with self.assertRaisesRegex(Halt,'partial_integration_requires_review'):self.recover()
        self.assertEqual(self.state(),s)


if __name__=='__main__':unittest.main()
