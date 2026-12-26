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
"""Fixed checks against an isolated candidate, inside the normal Codex sandbox."""
import argparse
import json
from pathlib import Path
import selectors
import subprocess
import sys
import time
from runner import ROOT, atomic_json, local


def bounded(command, cwd, timeout=45):
    """The supervisor's inherited process group owns all descendants."""
    process = subprocess.Popen(command, cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    selector = selectors.DefaultSelector()
    for stream in (process.stdout, process.stderr):
        selector.register(stream, selectors.EVENT_READ)
    outputs = {process.stdout: bytearray(), process.stderr: bytearray()}
    deadline = time.monotonic() + timeout
    try:
        while selector.get_map():
            if time.monotonic() >= deadline:
                raise TimeoutError('check_timeout')
            for key, _ in selector.select(0.1):
                import os
                data = os.read(key.fd, 8192)
                if not data:
                    selector.unregister(key.fileobj)
                else:
                    outputs[key.fileobj].extend(data)
                    if sum(map(len, outputs.values())) > 262144:
                        raise ValueError('check_output_limit')
        code = process.wait(timeout=max(.01, deadline - time.monotonic()))
        return code, bytes(outputs[process.stdout]), bytes(outputs[process.stderr])
    finally:
        selector.close()
        if process.poll() is None:
            process.kill()
        process.wait()
        process.stdout.close()
        process.stderr.close()


def sandbox_command(root, argv, mode='read-only'):
    # Installed 0.158.0 has `sandbox COMMAND`, not `sandbox linux COMMAND`.
    parent = ':workspace' if mode == 'workspace-write' else ':read-only'
    return ['codex', '--no-daemon', 'sandbox', '--include-managed-config',
            '--permission-profile', 'routepilot-check',
            '-c', 'permissions.routepilot-check={extends=' + json.dumps(parent) +
            ', network={enabled=false}, filesystem={":slash_tmp"="read", ":tmpdir"="read"}}',
            '--cd', str(root), '--', *argv]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--root', required=True)
    parser.add_argument('--task', required=True)
    parser.add_argument('--acceptance', required=True)
    parser.add_argument('--report', required=True)
    parser.add_argument('--probe-only', action='store_true')
    parser.add_argument('--control-tests')
    parser.add_argument('--accepted', default='')
    args = parser.parse_args()
    root, report = local(args.root), local(args.report)
    checks = []
    passed = True
    probe = [sys.executable, '-B', str(ROOT / 'automation/team_probe.py'),
             '--candidate', str(root), '--outside', str(report.parent), '--mode',
             'workspace-write' if args.probe_only else 'read-only']
    base_mode = 'workspace-write' if args.probe_only else 'read-only'
    commands = [('sandbox_boundary', probe, root, base_mode)]
    if not args.probe_only:
        tasks = list(dict.fromkeys([*filter(None,args.accepted.split(',')),args.task]))
        if any(t not in {f'RP-{i:02d}' for i in range(1,13)} for t in tasks):
            raise ValueError('invalid accepted task')
        for task in tasks:
            commands.append(('independent_contract', ['node', 'automation/acceptance.mjs', task, '--task-only'], root, base_mode))
    tests = sorted(root.glob('tests/*.test.mjs'))
    if tests and not args.probe_only:
        commands.append(('app_regressions', ['node', '--test', '--test-concurrency=1', *[str(p.relative_to(root)) for p in tests]], root, base_mode))
    if args.control_tests:
        harness = local(args.control_tests)
        commands.append(('sandbox_boundary', [sys.executable, '-B', str(ROOT/'automation/team_probe.py'),
                        '--candidate', str(harness), '--outside', str(report.parent), '--mode', 'workspace-write'], harness, 'workspace-write'))
        commands.append(('control_regressions', [sys.executable, '-B', 'automation/serial_checks.py'], harness, 'workspace-write'))
    for name, argv, cwd, mode in commands:
        check_timeout = 120 if name == "control_regressions" else 45
        code, stdout, stderr = bounded(sandbox_command(cwd, argv, mode), cwd, timeout=check_timeout)
        # CLI/sandbox failures are structured global errors, never retryable tests.
        from runner import stderr_failure
        failure = stderr_failure(stderr.decode(errors='replace'))
        if failure:
            print(json.dumps({'type': 'error', 'error': {'code': failure, 'message': failure}}), flush=True)
            return 2
        ok = code == 0
        if name == 'sandbox_boundary':
            try:
                ok = ok and json.loads(stdout).get('ok') is True
            except (ValueError, TypeError):
                ok = False
            if not ok:
                print(json.dumps({'type': 'error', 'error': {'code': 'sandbox', 'message': 'sandbox boundary failed'}}), flush=True)
                return 2
        row = {'check': name, 'exit_code': code, 'passed': ok, 'sandbox': mode}
        if name == 'independent_contract':
            try:
                summary = json.loads(stdout)
                ok = ok and summary.get('ok') is True and type(summary.get('assertions')) is int and summary['assertions'] > 0
                row.update(assertions=summary.get('assertions', 0), passed=ok)
            except (ValueError, TypeError):
                ok = False
                row['passed'] = False
        checks.append(row)
        passed = passed and ok
    atomic_json(report, {'task': args.task, 'time': time.time(), 'passed': passed, 'checks': checks,
                         'sandbox': 'workspace-write' if args.probe_only else 'read-only', 'network': False})
    final = {'outcome': 'complete' if passed else 'retryable',
             'checks': [{'id': args.acceptance, 'passed': passed}]}
    print(json.dumps({'type': 'item.completed', 'item': {'type': 'agent_message', 'text': json.dumps(final)}}))
    print(json.dumps({'type': 'turn.completed', 'usage': {'input_tokens': 0, 'output_tokens': 0}}))
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (OSError, ValueError, TimeoutError, subprocess.TimeoutExpired):
        print(json.dumps({'type': 'error', 'message': 'independent check failure'}))
        sys.exit(2)
