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
"""Interactive, no-echo credential entry. No network requests and no budget resets."""
import getpass
import json
import os
from pathlib import Path

import re
import sys
import time
from server import DIRECTORY, LIMIT, Ledger, atomic_json


def main():
    if os.geteuid() == 0 or not sys.stdin.isatty():
        raise SystemExit('Run interactively as a non-root user from a private local checkout.')
    if DIRECTORY.is_symlink(): raise SystemExit('Unexpected configuration path.')
    DIRECTORY.mkdir(mode=0o700, parents=True, exist_ok=True); os.chmod(DIRECTORY, 0o700)
    path = DIRECTORY / 'config.json'
    if path.exists(): raise SystemExit('Configuration already exists. No keys or spending counters were changed.')
    print('Use a dedicated TomTom FREE account/project with NO payment card or paid plan. Enable Geocoding v2, Reverse Geocoding v2 and Routing v1. Use a separate OpenAI project key with at most $10 funded for this test and automatic recharge off. Do not paste keys into chat.')
    if input('Is that dedicated TomTom key on the no-card free plan? Type FREE: ').strip() != 'FREE':
        raise SystemExit('Setup stopped before reading keys; no provider calls made.')
    openai = getpass.getpass('OpenAI project API key (hidden): ').strip()
    tomtom = getpass.getpass('TomTom API key (hidden): ').strip()
    if not re.fullmatch(r'[A-Za-z0-9_.-]{20,512}', openai) or not re.fullmatch(r'[A-Za-z0-9_.-]{16,512}', tomtom):
        raise SystemExit('A key has an unexpected format. Nothing was saved.')
    usage = DIRECTORY / 'usage.json'
    if usage.exists():
        Ledger(usage)  # preserve an existing allowance, including uncertain requests
    else:
        # Exclusive creation prevents a second setup from replacing an existing ledger.
        with usage.open('x') as stream:
            os.chmod(usage, 0o600)
            json.dump({'version': 1, 'limit': LIMIT, 'charged': 0, 'maps': 0, 'blocked': False}, stream)
            stream.flush(); os.fsync(stream.fileno())
    atomic_json(path, {'openai_key': openai, 'tomtom_key': tomtom, 'tomtom_free_dedicated': True, 'approved_test_usd': 10, 'created_at': time.time(), 'expires_at': time.time() + 7 * 86400})
    print('Configuration saved privately. $10 test ledger preserved. No provider calls or charges were made. Next: python3 -B connected/server.py')


if __name__ == '__main__': main()
