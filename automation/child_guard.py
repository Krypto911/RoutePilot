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
"""Synchronous Linux child guard; no scheduler, service, or detached worker.

Owns the task's process group and kills that group on parent death or timeout.
Only runner.py invokes this internal helper. It inherits pipes and the lock.
"""
import ctypes
import json
from pathlib import Path
import os
import signal
import subprocess
import sys
import time


def main():
    expected_parent = int(sys.argv[1])
    seconds = float(sys.argv[2])
    lock_fd = int(sys.argv[3])
    receipt = Path(sys.argv[4])
    command = sys.argv[5:]

    def record(stage, code=None):
        receipt.write_text(json.dumps({'stage': stage, 'agent_exit_code': code}) + '\n')
    if os.getpgrp() != os.getpid() or not command or not 0 < seconds <= 5400:
        return 2

    def shutdown(_signal=None, _frame=None):
        # The runner created this new session; this PID owns the group.
        os.killpg(os.getpgrp(), signal.SIGKILL)

    signal.signal(signal.SIGTERM, shutdown)
    signal.signal(signal.SIGINT, shutdown)
    # Linux PR_SET_PDEATHSIG. Failure is a stop, never an unguarded fallback.
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.prctl(1, signal.SIGTERM, 0, 0, 0) != 0:
        record('parent_death_guard_failed')
        return 2
    if os.getppid() != expected_parent:
        shutdown()
    deadline = time.monotonic() + seconds
    try:
        process = subprocess.Popen(command, pass_fds=(lock_fd,))
    except OSError:
        record('spawn_failed')
        return 2
    try:
        return_code = process.wait(timeout=max(0.001, deadline - time.monotonic()))
        record('agent_exited', return_code)
        # The main runner cleans the entire group before advancing the queue.
        return return_code if return_code >= 0 else 2
    except subprocess.TimeoutExpired:
        record('guard_timeout')
        shutdown()
    return 2


if __name__ == "__main__":
    sys.exit(main())
