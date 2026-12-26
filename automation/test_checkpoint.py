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
"""Controlled checkpoint resumes submitted reviews without replaying coding."""
import copy
import unittest
from unittest.mock import patch
import test_parallel
import team
from team_checkpoint import resume_frontend, FRONTEND_FILES
from runner import Halt, atomic_json


class CheckpointTests(unittest.TestCase):
    setUp=test_parallel.ParallelTests.setUp
    tearDown=test_parallel.ParallelTests.tearDown
    state=test_parallel.ParallelTests.state
    save=test_parallel.ParallelTests.save
    checks=test_parallel.ParallelTests.checks
    factory=test_parallel.ParallelTests.factory

    def fixture(self):
        state=self.state();state['configured_concurrency']=2
        task=copy.deepcopy(self.queue['tasks'][2]);task.update(id='RP-06',depends_on=['RP-02'],acceptance=['manual_hos'])
        self.queue['tasks'].append(task)
        state['board']['RP-06']=copy.deepcopy(state['board']['RP-03'])
        state['board']['RP-06'].update(id='RP-06',owner='interface',files=['app/hos.mjs'])
        state['attempts']['RP-06']=0;state['task_elapsed']['RP-06']=0
        atomic_json(self.directory/'queue.json',self.queue)
        atomic_json(self.directory/'authorization.json',{})
        state['queue_digest']=team.digest(self.queue)
        self.save(state)

    def test_finished_coding_is_reviewed_without_extra_attempt(self):
        self.fixture()
        # Keep RP06 out of initial coding batch, then make it eligible through the checkpoint.
        state=self.state();state['board']['RP-06']['dependencies']=['RP-03'];self.save(state)
        check=self.r.check_candidate
        stopped=False
        def stop_at_check(queue,task,row,directory,root,phase,check_factory=None):
            nonlocal stopped
            if phase=='candidate_checks' and not stopped:
                stopped=True;self.r.stop()
            return check(queue,task,row,directory,root,phase,check_factory)
        with patch.object(self.r,'check_candidate',side_effect=stop_at_check):
            self.assertEqual(self.r.run_parallel(self.factory,self.checks),2)
        before=self.state()
        self.assertEqual(before['reason'],'stopped')
        with patch.object(team,'DEADLINE',before['deadline']),patch.object(team,'SESSION',before['session_id']):
            result=resume_frontend(self.r)
        self.assertEqual(result['status'],'prepared_not_running')
        after=self.state()
        self.assertEqual(after['board']['RP-03']['status'],'submitted')
        self.assertEqual(after['board']['RP-06']['files'],FRONTEND_FILES)
        for key in ('attempts','task_elapsed','tokens','deadline','completed'):
            self.assertEqual(after[key],before[key])
        self.calls.clear()
        self.assertEqual(self.r.run_parallel(self.factory,self.checks),0)
        self.assertFalse(any(stage=='coding' and task=='RP-03' for _,stage,task in self.calls))
        self.assertEqual(self.state()['attempts']['RP-03'],before['attempts']['RP-03'])
        self.assertIn('RP-03',self.state()['completed'])
        self.assertTrue(list(self.directory.glob('frontend-checkpoint-*/rearmed-STOP')))

    def test_cannot_reassign_live_or_unstopped_state(self):
        self.fixture()
        before=self.state()
        with patch.object(team,'DEADLINE',before['deadline']),patch.object(team,'SESSION',before['session_id']),self.assertRaisesRegex(Halt,'controlled_stop_required'):
            resume_frontend(self.r)


if __name__=='__main__':unittest.main()
