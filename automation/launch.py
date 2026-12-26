#!/usr/bin/env python3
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
"""Detach exactly one finite RoutePilot supervisor, without a system service."""
import argparse
import json
import os
import pwd
import select
import signal
import sys
import time
from runner import ROOT, Halt, Runner, atomic_json, local, read_json, validate_queue


def launch(probe=False, probe_directory=None, session_directory=None):
    if pwd.getpwuid(os.getuid()).pw_name != 'routepilot':
        raise Halt('must_run_as_routepilot')
    directory = local((probe_directory or ROOT / '.automation/disconnect-probe') if probe else (session_directory or ROOT / '.automation'))
    runner = Runner(directory)
    # A persistent launch receipt prevents repeated double-forks/races. Never
    # remove it to retry a failed session; failures require explicit review.
    if any(runner.path(name).exists() for name in ('state.json', 'STOP', 'launch.json')):
        raise Halt('existing_session_review_required')
    with runner.lock():
        if any(runner.path(name).exists() for name in ('state.json', 'STOP', 'launch.json')):
            raise Halt('existing_session_review_required')
        if probe:
            queue = {'version': 1, 'authorization': {},
                     'limits': {'session_seconds': 180, 'task_seconds': 120,
                                'attempt_seconds': 120, 'token_limit': None},
                     'tasks': [{'id': 'RP-01', 'depends_on': [], 'prompt': 'Harmless disconnect probe',
                                'acceptance': ['probe_alive']}]}
            atomic_json(runner.path('queue.json'), queue)
        else:
            queue = validate_queue(read_json(runner.path('queue.json')))
            runner.authorize(queue)
            if queue.get('session_started_at', 0) + queue['limits']['session_seconds'] <= time.time():
                raise Halt('session_timeout')
        available, _, disk = runner.probe()
        if available < 350 or disk < 1024:
            raise Halt('resources')
        # Atomic one-shot claim, before detaching. No authentication is read.
        with runner.path('launch.json').open('x') as stream:
            json.dump({'status': 'launching', 'requested_at': time.time(), 'probe': probe}, stream)
    argv = [sys.executable, '-B', str(ROOT / 'automation/runner.py'), 'run']
    argv.extend(['--probe', '--probe-directory', str(directory)] if probe else ['--directory', str(directory)])
    return detach_supervisor(runner, argv, probe)


def detach_supervisor(runner, argv, probe=False):
    """Shared one-shot detachment; caller must claim a receipt under the lock."""
    directory = runner.directory
    read_fd, write_fd = os.pipe()
    intermediate = os.fork()
    if intermediate == 0:
        try:
            os.close(read_fd)
            os.setsid()
            # The supervisor is reparented independently of this short-lived
            # launch process. Child guards still track the supervisor's life.
            second = os.fork()
            if second:
                os._exit(0)
            os.chdir(ROOT)
            os.umask(0o077)
            signal.signal(signal.SIGHUP, signal.SIG_IGN)
            with open(os.devnull, 'rb') as source, open(os.devnull, 'ab') as sink:
                os.dup2(source.fileno(), 0)
                os.dup2(sink.fileno(), 1)
                os.dup2(sink.fileno(), 2)
            pid = os.getpid()
            atomic_json(runner.path('launch.json'), {
                'status': 'detached', 'pid': pid, 'requested_at': time.time(), 'probe': probe})
            os.write(write_fd, str(pid).encode())
            os.close(write_fd)
            os.execv(sys.executable, argv)
        except BaseException as error:
            atomic_json(runner.path('launch-failure.json'), {
                'status': 'detach_failed', 'exception': type(error).__name__,
                'time': time.time(), 'automatic_retry': False})
            os._exit(2)
    os.close(write_fd)
    os.waitpid(intermediate, 0)
    if not select.select([read_fd], [], [], 5)[0]:
        os.close(read_fd)
        raise Halt('detach_handshake_failed')
    value = os.read(read_fd, 64)
    os.close(read_fd)
    if not value:
        raise Halt('detach_failed')
    pid = int(value)
    for _ in range(40):
        if runner.path('state.json').exists():
            state = runner.status()
            if state.get('supervisor_pid') != pid:
                time.sleep(0.05)
                continue
            return {'pid': pid, 'status': state['status'], 'task': state.get('active_task'),
                    'deadline': state.get('deadline'), 'log_directory': str(directory)}
        time.sleep(0.05)
    return {'pid': pid, 'status': 'starting_unconfirmed', 'log_directory': str(directory)}



def launch_team():
    from team import Team, DEADLINE, SESSION
    if pwd.getpwuid(os.getuid()).pw_name != 'routepilot':
        raise Halt('must_run_as_routepilot')
    runner = Team()
    with runner.lock():
        state = read_json(runner.path('state.json'))
        queue = validate_queue(read_json(runner.path('queue.json')))
        if state['status'] != 'prepared' or any(runner.path(n).exists() for n in ('launch.json', 'STOP', 'resize-transition.json', 'deadline-transition.json', 'frontend-transition.json')):
            raise Halt('existing_team_review_required')
        if state['session_id'] != SESSION or state['deadline'] != DEADLINE or time.time() >= DEADLINE:
            raise Halt('session_timeout')
        runner.state = state
        runner.monotonic_deadline = time.monotonic() + max(0, DEADLINE - time.time())
        runner.authorize(queue)
        runner.guards(queue, preflight=True)
        from team_permissions import verify_worker_permissions
        verify_worker_permissions(runner)
        # Claim before forking. Failed launch claims are retained, never retried
        # automatically or erased to get another supervisor.
        with runner.path('launch.json').open('x') as stream:
            json.dump({'status': 'launching', 'requested_at': time.time(), 'team': True,
                       'session_id': SESSION, 'deadline': DEADLINE}, stream)
    return detach_supervisor(runner, [sys.executable, '-B', str(ROOT / 'automation/team.py'), 'run'])


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=('start', 'probe', 'team'))
    parser.add_argument('--directory', help='Prepared project-local session directory')
    args = parser.parse_args()
    if args.directory and args.command != 'start':
        parser.error('--directory is only for start')
    try:
        print(json.dumps(launch_team() if args.command == 'team' else launch(args.command == 'probe', session_directory=args.directory), indent=2))
    except (Halt, OSError, ValueError, KeyError) as error:
        print(json.dumps({'status': 'blocked', 'reason': error.reason if isinstance(error, Halt)
                          else 'launch_error'}))
        sys.exit(2)
