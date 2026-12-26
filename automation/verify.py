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
"""Run fixed independent checks sequentially and emit the runner result schema."""
import argparse
import hashlib
import time
import uuid
import json
from pathlib import Path
import subprocess
import sys
from runner import ROOT, read_json, local, atomic_json


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('task')
    parser.add_argument('--directory', default=str(ROOT / '.automation'))
    parser.add_argument('--session', default='manual')
    parser.add_argument('--attempt', type=int, default=0)
    args = parser.parse_args()
    key = args.task
    directory = local(args.directory)
    queue = read_json(directory / 'queue.json')
    started = time.time()
    hashes = {str(p.relative_to(ROOT)): hashlib.sha256(p.read_bytes()).hexdigest()
              for p in sorted((ROOT / 'app').rglob('*')) if p.is_file()}
    hashes['automation/acceptance.mjs'] = hashlib.sha256((ROOT / 'automation/acceptance.mjs').read_bytes()).hexdigest()
    task = next(t for t in queue['tasks'] if t['id'] == key)
    passed = True
    evidence = []
    command = ['node', str(ROOT / 'automation/acceptance.mjs'), key]
    result = subprocess.run(command, cwd=ROOT, capture_output=True, timeout=45)
    try:
        summary = json.loads(result.stdout)
        passed = result.returncode == 0 and summary.get('ok') is True and summary.get('assertions', 0) > 0
    except (ValueError, TypeError):
        summary = {'ok': False, 'category': 'invalid_check_output'}
        passed = False
    # The inputs are synthetic only; store bounded assertion metadata, no raw stdout.
    evidence.append({'check': 'independent_app_contract', 'exit_code': result.returncode, 'summary': summary})
    if key == 'RP-11':
        result = subprocess.run([sys.executable, '-B', str(ROOT/'automation/serial_checks.py')],
                                cwd=ROOT, capture_output=True, timeout=45)
        # Unit tests use isolated locks explicitly; no second real coding session.
        evidence.append({'check': 'runner_simulations', 'exit_code': result.returncode})
        passed = passed and result.returncode == 0
    directory = directory / 'verification'
    directory.mkdir(exist_ok=True)
    atomic_json(directory / (key + '-' + uuid.uuid4().hex + '.json'), {
        'task': key, 'session_id': args.session, 'attempt': args.attempt,
        'started_at': started, 'finished_at': time.time(), 'hashes': hashes,
        'evidence': evidence, 'passed': passed})
    final = {'outcome': 'complete' if passed else 'retryable',
             'checks': [{'id': c, 'passed': passed} for c in task['acceptance']]}
    print(json.dumps({'type': 'item.completed', 'item': {'type': 'agent_message', 'text': json.dumps(final)}}))
    print(json.dumps({'type': 'turn.completed', 'usage': {'input_tokens': 0, 'output_tokens': 0}}))


if __name__ == '__main__':
    main()
