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
"""Serial automation checks; deliberately never run a detached-launch test."""
import argparse
import json
from pathlib import Path
import resource
import sys
import time
import unittest
from runner import ROOT, Runner, atomic_json, local, resources


def flatten(suite):
    for item in suite:
        if isinstance(item, unittest.TestSuite):
            yield from flatten(item)
        else:
            yield item


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--report')
    args = parser.parse_args()
    all_tests = unittest.defaultTestLoader.discover(str(ROOT/'automation'), pattern='test_*.py')
    tests = list(flatten(all_tests))
    excluded = [t.id() for t in tests if t._testMethodName == 'test_detached_launch_survives_launching_session_and_stops']
    suite = unittest.TestSuite(t for t in tests if t.id() not in excluded)
    started = time.time()
    before = resources()
    with Runner(ROOT/'.automation/recovery-session').lock():
        # Test names/fixtures can mention safety errors; keep them on stdout,
        # distinct from the sandbox CLI's diagnostic stderr channel.
        result = unittest.TextTestRunner(stream=sys.stdout, verbosity=2).run(suite)
    after = resources()
    report = {'tests': result.testsRun, 'passed': result.wasSuccessful(),
              'failures': len(result.failures), 'errors': len(result.errors),
              'excluded': excluded, 'elapsed_seconds': time.time()-started,
              'resources_before': {'available_mib': before[0], 'swap_mib': before[1]},
              'resources_after': {'available_mib': after[0], 'swap_mib': after[1]},
              'test_process_peak_rss_mib': resource.getrusage(resource.RUSAGE_SELF).ru_maxrss/1024,
              'largest_child_peak_rss_mib': resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss/1024,
              'concurrency': 1, 'live_codex_calls': 0, 'detached_workers': 0}
    if args.report:
        atomic_json(local(args.report), report)
    print(json.dumps(report))
    return 0 if result.wasSuccessful() else 1


if __name__ == '__main__':
    raise SystemExit(main())
