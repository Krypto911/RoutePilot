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
"""Deadline transition preserves history and recovers interrupted writes."""
import unittest
from unittest.mock import patch
import test_team
import session_policy as policy
from runner import atomic_json, read_json


class PolicyTests(unittest.TestCase):
    setUp=test_team.TeamTests.setUp
    tearDown=test_team.TeamTests.tearDown
    state=test_team.TeamTests.state
    save=test_team.TeamTests.save

    def configure(self):
        state=self.state();state['deadline']=policy.ORIGINAL_DEADLINE
        state['session_id']=policy.SESSION_ID
        self.save(state)
        atomic_json(self.directory/'authorization.json',{'deadline':policy.ORIGINAL_DEADLINE})
        return state

    def test_extension_preserves_consumed_budgets_and_records(self):
        before=self.configure()
        with patch.object(policy,'ROOT',self.project),patch.object(policy,'POLICY',self.directory/'session-policy.json'):
            result=policy.extend(self.r)
            self.assertEqual(result['deadline_utc'],'2026-09-30 05:07:00 UTC')
            self.assertEqual(policy.deadline(),policy.EXTENDED_DEADLINE)
            self.assertEqual(policy.extend(self.r)['status'],'already_configured')
        after=self.state()
        for key in ('session_id','attempts','task_elapsed','tokens','completed','started_at'):
            self.assertEqual(before.get(key),after.get(key))
        self.assertEqual(after['deadline'],policy.EXTENDED_DEADLINE)
        original=read_json(next(self.directory.glob('deadline-extension-*/state.json')))
        self.assertEqual(original,before)
        self.assertFalse((self.directory/'launch.json').exists())

    def test_interrupted_extension_replays_preserved_transaction(self):
        before=self.configure();real=policy.__dict__.get('atomic_json')
        import runner
        original=runner.atomic_json
        failed=False
        def fail(path,value):
            nonlocal failed
            if path==self.directory/'queue.json' and not failed:
                failed=True
                raise OSError('synthetic interrupted write')
            original(path,value)
        with patch.object(policy,'ROOT',self.project),patch.object(policy,'POLICY',self.directory/'session-policy.json'):
            with patch.object(runner,'atomic_json',side_effect=fail),self.assertRaises(OSError):
                policy.extend(self.r)
            self.assertTrue((self.directory/'deadline-transition.json').exists())
            self.assertEqual(policy.extend(self.r)['status'],'deadline_extended_not_running')
        after=self.state()
        self.assertEqual(after['attempts'],before['attempts'])
        self.assertEqual(after['deadline'],policy.EXTENDED_DEADLINE)
        self.assertEqual(len(after['authorization_events']),1)
        self.assertFalse((self.directory/'deadline-transition.json').exists())


if __name__=='__main__':unittest.main()
