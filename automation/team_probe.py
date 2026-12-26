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
"""Small sandbox write-boundary probe; no models, network or private data."""
import argparse
import json
from pathlib import Path
import uuid


def can_create(directory):
    path = Path(directory) / ('.routepilot-boundary-probe-' + uuid.uuid4().hex)
    try:
        with path.open('x') as stream:
            stream.write('synthetic probe\n')
    except PermissionError:
        return False
    except OSError as error:
        # EROFS is a normal read-only boundary; other errors do not prove it.
        if error.errno == 30:
            return False
        raise
    else:
        path.unlink()  # Remove only the exact probe this process created.
        return True


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--candidate', required=True)
    parser.add_argument('--outside', required=True)
    parser.add_argument('--mode', choices=('read-only', 'workspace-write'), required=True)
    args = parser.parse_args()
    outside = can_create(args.outside)
    inside = can_create(args.candidate)
    passed = not outside and inside == (args.mode == 'workspace-write')
    print(json.dumps({'ok': passed, 'outside_write_denied': not outside,
                      'candidate_write_allowed': inside, 'mode': args.mode}))
    return 0 if passed else 2


if __name__ == '__main__':
    raise SystemExit(main())
