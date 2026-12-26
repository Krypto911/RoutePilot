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
"""Prepare ONE new session only after explicit renewed user authorization.

Never launches, changes the predecessor, or resets its deadline/attempt records.
"""
import argparse
import copy
import hashlib
import json
import time
from runner import ROOT, Runner, Halt, atomic_json, read_json, validate_queue

DESTINATION = ROOT / '.automation/recovery-session'


def prepare(authorization, hours=6):
    if not authorization.strip() or not 0 < hours <= 8:
        raise Halt('renewed_authorization_and_bounded_hours_required')
    original = Runner()
    with original.lock():
        if DESTINATION.exists():
            raise Halt('recovery_already_prepared_review_required')
        previous = read_json(original.path('state.json'))
        if previous['status'] == 'running' or previous['deadline'] > time.time():
            raise Halt('predecessor_not_closed_and_expired')
        if previous['session_id'] != '8e1be50036ba477fb14a9d50e6a19480':
            raise Halt('unexpected_predecessor')
        queue = copy.deepcopy(read_json(original.path('queue.json')))
        queue['session_started_at'] = time.time()
        queue['limits']['session_seconds'] = hours * 3600
        queue['authorization']['reference'] = authorization
        queue['predecessor'] = previous
        # Recheck preserved foundation/dashboard before any further coding.
        # No claim is inferred from an old task-named verification file.
        for task in queue['tasks'][:2]:
            task['recovery_verify_only'] = True
            task['budget_seconds'] = 120
        validate_queue(queue)
        DESTINATION.mkdir(mode=0o700)
        atomic_json(DESTINATION / 'predecessor.json', previous)
        atomic_json(DESTINATION / 'queue.json', queue)
        return {'status': 'prepared_not_launched', 'directory': str(DESTINATION),
                'deadline': queue['session_started_at'] + hours * 3600}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--authorize', required=True, help='Exact renewed user authorization reference')
    parser.add_argument('--hours', type=float, default=6)
    args = parser.parse_args()
    try:
        print(json.dumps(prepare(args.authorize, args.hours), indent=2))
    except (Halt, OSError, ValueError, KeyError) as error:
        parser.exit(2, (error.reason if isinstance(error, Halt) else 'recovery_preparation_failed') + '\n')
