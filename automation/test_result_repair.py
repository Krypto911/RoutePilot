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
import json
import unittest
from unittest.mock import patch
import test_parallel
import test_team
import team
from runner import Halt, read_json

class ResultRepairTests(test_parallel.ParallelTests):
    def test_invalid_review_is_recorded_and_sibling_continues(self):
        self.parallel()
        def factory(role, stage, task, row, directory):
            if task['id'] == 'RP-03' and stage == 'peer_review':
                report = {'outcome':'complete', 'checks':[{'id':'trip_persistence','passed':True}],
                          'role':role,'stage':stage,'task_id':task['id'],'decision':'approve',
                          'diff_sha256':row['diff_sha256'], 'changed_files':[], 'findings':[],
                          'blocker':{'category':'none','operation':'none','detail':''}}
                return test_team.emit(report)
            return self.factory(role,stage,task,row,directory)
        self.assertEqual(self.r.run_parallel(factory,self.checks),2)
        s = self.state()
        self.assertEqual(s['reason'],'task_specific_blockers')
        self.assertEqual(s['board']['RP-03']['blocker'],'invalid_result')
        self.assertIn('RP-04',s['completed'])
        evidence = list(self.directory.glob('invalid-result-*.json'))
        self.assertEqual(len(evidence),1)
        record = read_json(evidence[0])
        self.assertEqual(record['expected_checks'],['peer_review_diff'])
        self.assertEqual(record['result']['checks'][0]['id'],'trip_persistence')
        self.assertEqual(record['phase'],'peer_review')

    def test_strict_checks_reject_duplicates_strings_and_extra_keys(self):
        task={'id':'RP-03','acceptance':['peer_review_diff']}
        for checks in ([{'id':'peer_review_diff','passed':'true'}],
                       [{'id':[],'passed':True}],
                       [{'id':'peer_review_diff','passed':True,'extra':1}],
                       [{'id':'peer_review_diff','passed':True}]*2):
            with self.subTest(checks=checks), self.assertRaisesRegex(Halt,'invalid_result'):
                self.r.validate_result({'outcome':'complete','checks':checks},task)
        self.r.validate_result({'outcome':'complete','checks':[{'id':'peer_review_diff','passed':True}]},task)

    def test_expired_submission_does_not_stop_independent_task(self):
        self.parallel()
        s=self.state(); row=s['board']['RP-03']
        row.update(status='submitted',submitted_report={'decision':'ready'},workspace='unused',deadline=0)
        self.save(s)
        with patch.object(self.r,'_finish_submission',side_effect=Halt('task_timeout')):
            self.r.finish_submission(self.queue,self.queue['tasks'][2],row,self.project,(True,{}))
        self.assertEqual(row['blocker'],'task_timeout')
        self.assertEqual(self.r.ready_batch(self.queue),['RP-04'])

    def test_global_stops_still_propagate_from_review(self):
        self.parallel()
        for reason in ('sandbox','authentication','usage_limit','resources','approval_required','agent_exit','cleanup_unconfirmed','session_timeout','review_diff_mismatch'):
            with self.subTest(reason=reason), patch.object(self.r,'_finish_submission',side_effect=Halt(reason)), self.assertRaisesRegex(Halt,reason):
                self.r.finish_submission(self.queue,self.queue['tasks'][2],self.r.state['board']['RP-03'],self.project,(True,{}))

    def test_recovery_preserves_budgets_and_submission_without_launch(self):
        from team_result_recovery import resume_result_repair
        self.parallel()
        row=self.r.claim('RP-03'); directory=self.r.assignment(row,1)
        s=self.state();s.update(status='blocked_failure',reason='invalid_result',
                              process_evidence={'cleanup_confirmed':True},active_executions=[])
        s['board']['RP-03'].update(status='blocked',blocker='invalid_result',submitted_report={'decision':'ready'})
        self.save(s)
        with patch.object(team,'SESSION',s['session_id']),patch.object(team,'DEADLINE',s['deadline']):
            result=resume_result_repair(self.r)
        self.assertEqual(result['status'],'prepared_not_running')
        after=self.state()
        for field in ('attempts','task_elapsed','tokens','failures','deadline','completed','configured_concurrency'):
            self.assertEqual(s[field],after[field])
        self.assertEqual(after['board']['RP-03']['status'],'submitted')
        self.assertIsNone(after['supervisor_pid'])
        self.assertTrue((directory/'candidate/app/core.mjs').exists())

    def test_failed_integration_rollback_preserves_candidate_and_budgets(self):
        from team_result_recovery import recover_integration
        self.parallel()
        def checks(task,row,root,report):
            return self.checks(task,row,root,report,passed=root!=self.project)
        self.assertEqual(self.r.run_parallel(self.factory,checks),2)
        before=self.state()
        self.assertEqual(before['reason'],'integration_checks_failed')
        row=before['board']['RP-03'];directory=self.project/row['workspace']
        self.assertIn('2', (self.project/'app/core.mjs').read_text())
        with patch.object(team,'SESSION',before['session_id']),patch.object(team,'DEADLINE',before['deadline']):
            result=recover_integration(self.r)
        self.assertEqual(result['status'],'prepared_not_running')
        self.assertIn('1', (self.project/'app/core.mjs').read_text())
        self.assertIn('2', (directory/'candidate/app/core.mjs').read_text())
        self.assertEqual(read_json(directory/'integration.json')['stage'],'rolled_back_verified')
        for field in ('attempts','task_elapsed','tokens','deadline','completed'):
            self.assertEqual(before[field],self.state()[field])
        self.assertEqual(self.state()['board']['RP-04']['status'],'submitted')

    def test_task_sandbox_denial_accounts_usage_and_continues_sibling(self):
        self.parallel()
        def factory(role,stage,task,row,directory):
            command=self.factory(role,stage,task,row,directory)
            if stage=='coding' and task['id']=='RP-03':
                event={'type':'item.completed','item':{'type':'command_execution','id':'denial',
                    'command':'touch /synthetic/outside','exit_code':1,'status':'failed',
                    'aggregated_output':"touch: cannot touch '/synthetic/outside': Permission denied"}}
                command[-1]='print('+repr(json.dumps(event))+',flush=True)\n'+command[-1]
            return command
        before=self.state()
        self.assertEqual(self.r.run_parallel(factory,self.checks),2)
        state=self.state()
        self.assertIn('RP-04',state['completed'])
        self.assertEqual(state['board']['RP-03']['blocker'],'task_sandbox_denied')
        lane=read_json(self.project/state['board']['RP-03']['workspace']/'execution/state.json')
        self.assertGreaterEqual(lane['tokens']-before['tokens'],3)
        path=state['board']['RP-03']['blocker_details']['evidence']
        self.assertEqual(read_json(__import__('pathlib').Path(path))['command'],'touch /synthetic/outside')
        self.assertEqual(state['reason'],'task_specific_blockers')

    def test_every_coding_role_has_explicit_never_and_isolated_workspace(self):
        for role in team.ROLES:
            with self.subTest(role=role):
                cwd=self.project/'candidate'
                command=self.r.model_command(cwd,False)
                self.assertEqual(command[command.index('--ask-for-approval')+1],'never')
                self.assertEqual(command[command.index('--sandbox')+1],'workspace-write')
                self.assertEqual(command[command.index('--cd')+1],str(cwd))
                self.assertIn('approval_policy="never"',command)
                self.assertIn('sandbox_workspace_write.writable_roots='+json.dumps([str(cwd)]),command)
                self.assertNotIn('--dangerously-bypass-approvals-and-sandbox',command)
        review=self.r.model_command(self.project,True)
        self.assertEqual(review[review.index('--sandbox')+1],'read-only')
        self.assertIn('approval_policy="never"',review)

if __name__=='__main__':unittest.main()
