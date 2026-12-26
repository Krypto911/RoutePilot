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
"""Five-role, bounded parallel continuation of the existing RoutePilot session.

The coordinator executor owns the board and integration. Model roles are actual
separate `codex exec` processes, never Python role placeholders. No public API,
new budget, daemon service, automatic restart or sandbox override is provided.
"""
import argparse
import copy
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import difflib
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
import time
import uuid

from runner import (ROOT, Runner, Halt, MAX_LOG, atomic_json, read_json, local,
                    digest, resources, codex_command, diagnostic_text, validate_queue)

SOURCE = ROOT / '.automation/recovery-session'
DIRECTORY = SOURCE / 'team'
from session_policy import deadline as configured_deadline, utc
DEADLINE = configured_deadline()
SESSION = '3b4c131eb675416c92190bd3f2cc9aa9'
AUTHORIZATION = ('User 2026-09-29 standing RoutePilot authorization and coordinated team assignment: '
                 'routine development, diagnosis, repair, tests, project configuration, private operation, '
                 'narrow project-local directory permissions, free local dependencies if needed within resources, '
                 'and bounded ordinary technical recovery; preserve data, other projects and existing services; '
                 'one coordinator and four workers; approved RP-01 through RP-12 only; '
                 'existing recovery session with its explicitly extended deadline in session-policy.json; '
                 'manual server-terminal detached team launch only, no extra charges, public deployment, infrastructure, '
                 'credentials, additional session, deadline reset or sandbox bypass.')
ROLES = {
    'coordinator': 'Task board, dependency order, assignments, acceptance, integration and handoff',
    'interface': 'Shell/dashboard maintenance, facilities, HOS forms, settings, accessibility',
    'data': 'Trips, persistence, validated import/export, storage errors and scoped deletion',
    'assistant_voice': 'Local assistant, optional speech, location and unavailable-provider boundaries',
    'quality': 'Independent checks, actual-diff peer review, regressions and owned defect fixes',
}
OWNERS = {'RP-01': 'interface', 'RP-02': 'interface', 'RP-03': 'data',
          'RP-04': 'assistant_voice', 'RP-05': 'interface', 'RP-06': 'interface',
          'RP-07': 'assistant_voice', 'RP-08': 'assistant_voice', 'RP-09': 'data',
          'RP-10': 'interface', 'RP-11': 'quality', 'RP-12': 'coordinator'}
APP_FILES = ['app/index.html', 'app/styles.css', 'app/app.mjs', 'app/core.mjs']
FILES = {key: APP_FILES + ['tests/**'] for key in OWNERS}
FILES['RP-05'] += ['app/facilities.mjs']
FILES['RP-08'] += ['app/voice.mjs']
FILES['RP-09'] += ['app/samples/**']
FILES['RP-11'] = ['app/**', 'tests/**', 'MORNING_REPORT.md']
FILES['RP-12'] = ['README.md', 'MORNING_REPORT.md']
STATUSES = {'pending', 'assigned', 'running', 'review', 'accepted', 'blocked', 'expired'}
STAGE_GATES = {'intake': 'intake_scope', 'peer_review': 'peer_review_diff',
               'integration_review': 'integration_review_diff'}
TRACKED_DOCS = ['README.md', 'MORNING_REPORT.md', 'TASKS.md', 'PROJECT_PLAN.md']
CONTROL_DOCS = ['automation/MODULE_OWNERSHIP.md', 'AGENTS.md', 'TEAM_BRIEF.md', 'automation/APP_CONTRACT.md', 'automation/acceptance.mjs']


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def allowed(name, patterns):
    return any(name == p or (p.endswith('/**') and name.startswith(p[:-2])) for p in patterns)


def overlaps(left, right):
    return any(allowed(a.removesuffix('/**') + '/x' if a.endswith('/**') else a, right)
               or allowed(b.removesuffix('/**') + '/x' if b.endswith('/**') else b, left)
               for a in left for b in right)


def inventory(root):
    """Bounded, no symlinks, no Git/credentials/history in worker snapshots."""
    result = {}
    paths = [*root.glob('app/**/*'), *root.glob('tests/**/*')]
    paths += [root / n for n in TRACKED_DOCS + CONTROL_DOCS]
    for path in sorted(set(paths)):
        if path.is_symlink():
            raise Halt('symlink_path')
        if path.is_file():
            if path.stat().st_size > 1048576:
                raise Halt('oversized_source')
            result[str(path.relative_to(root))] = sha(path)
    if len(result) > 300 or sum((root / n).stat().st_size for n in result) > 16 * 1048576:
        raise Halt('source_limit')
    return result


def workspace_inventory(root):
    result = {}
    for path in root.rglob('*'):
        if path.is_symlink():
            raise Halt('symlink_path')
        if path.relative_to(root).parts[0] == '.git':
            continue
        if path.is_file():
            if path.stat().st_size > 1048576:
                raise Halt('oversized_source')
            result[str(path.relative_to(root))] = sha(path)
    if len(result) > 350:
        raise Halt('source_limit')
    return result


def copy_files(source, destination, names):
    for name in names:
        path = local(destination / name)
        path.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(local(source / name), path)


def git_snapshot(path):
    # This independent repository records the preserved uncommitted baseline.
    # It never commits or changes the user's root .git or global Git identity.
    env = os.environ.copy()
    for name in list(env):
        if name.startswith('GIT_'):
            env.pop(name)
    env.update(GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL=os.devnull)
    for command in (['git', '-c', 'init.templateDir=', 'init', '--quiet', str(path)],
                    ['git', '-C', str(path), 'add', '--all'],
                    ['git', '-C', str(path), '-c', 'user.name=RoutePilot',
                     '-c', 'user.email=routepilot@localhost', '-c', 'core.hooksPath=/dev/null',
                     '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'Preserved assignment baseline']):
        subprocess.run(command, check=True, capture_output=True, timeout=15, env=env)


def metric(group=None):
    ram, swap, disk = resources()
    rss = 0
    if group:
        for proc in Path('/proc').glob('[0-9]*'):
            try:
                fields = (proc / 'stat').read_text().rsplit(')', 1)[1].split()
                if int(fields[2]) == group:  # field 5: process group
                    for line in (proc / 'status').read_text().splitlines():
                        if line.startswith('VmRSS:'):
                            rss += int(line.split()[1]) / 1024
            except (OSError, ValueError, IndexError):
                continue
    return {'time': time.time(), 'available_mib': ram, 'swap_used_mib': swap,
            'disk_free_mib': disk, 'load_1m': os.getloadavg()[0], 'group_rss_mib': rss}


from team_parallel import ParallelMixin


class Team(ParallelMixin, Runner):
    def __init__(self, directory=None, resource_probe=resources):
        super().__init__(directory or DIRECTORY, resource_probe)
        self.current_prompt = None
        self.current_report = None
        self.operation_blocker = None
        self.last_metric = 0
        self.write_human = self.directory == DIRECTORY
        self.expected_main = None

    def source_inventory(self, root):
        return inventory(root)

    def validate_task_queue(self, queue):
        return validate_queue(queue)

    def instruction_digest(self):
        base = super().instruction_digest()
        names = ['automation/team-result.schema.json', 'TEAM_BRIEF.md', 'automation/MODULE_OWNERSHIP.md', '.automation/recovery-session/team/session-policy.json']
        return digest([base, *[sha(ROOT / n) if (ROOT / n).exists() else None for n in names]])

    @contextmanager
    def board_lock(self):
        with self.path('board.lock').open('a+') as stream:
            fcntl.flock(stream, fcntl.LOCK_EX)
            yield

    def checkpoint(self, event):
        if self.state is not None and 'board' in self.state:
            for key, row in self.state['board'].items():
                row['attempts_consumed'] = self.state['attempts'][key]
                row['elapsed_seconds'] = self.state['task_elapsed'][key]
        super().checkpoint(event)
        if self.state is not None and 'board' in self.state:
            atomic_json(self.path('board.json'), {'projection_of': 'state.json',
                        'session_id': self.state['session_id'], 'updated_at': self.state['updated_at'],
                        'tasks': self.state['board']})
            self.human_report()

    def human_report(self):
        s = self.state
        lines = ['# RoutePilot team status', '',
                 f"Updated: {time.strftime('%Y-%m-%d %H:%M:%S UTC', time.gmtime(s['updated_at']))}",
                 f"State: {s['status']}; phase: {s.get('phase', 'prepared')}",
                 f"Configured concurrency: {s.get('configured_concurrency', 1)} model executions total; checks and reviews run separately.",
                 f"Actual model executions recorded active: {len(s.get('active_executions', [])) or (1 if s.get('child_pid') and s.get('active_role') else 0)}",
                 f"Active coding workers: {len(s.get('active_executions', [])) or (1 if s.get('child_pid') and s.get('phase') == 'coding' else 0)}",
                 f"Deadline: {utc(s['deadline'])}; remaining at update: {max(0, int(s['deadline']-time.time()))} seconds.",
                 'For current liveness use team.py status; stale files are not proof of a live worker.', '',
                 'Verified accepted RP tasks: ' + (', '.join(s['completed']) or 'none'),
                 'Historical RP-03 trigger: unknown; original records preserved. No unspecified operation is authorized.', '',
                 '| Task | Owner | Status | Attempt | Deadline UTC | Review / blocker |',
                 '| --- | --- | --- | --- | --- | --- |']
        for key, row in s['board'].items():
            deadline = time.strftime('%H:%M:%S', time.gmtime(row['deadline']))
            lines.append(f"| {key} | {row['owner']} | {row['status']} | {s['attempts'][key]}/2 | {deadline} | {row.get('review_outcome') or row.get('blocker') or 'none'} |")
        lines += ['', 'Accepted features: RP-01 application shell and RP-02 dashboard were independently verified before team preparation.',
                  'Later features are accepted only after candidate checks, a different role’s diff review, coordinator approval and integration checks.',
                  'This is a synthetic private prototype, not native background voice, wake-word detection, verified truck routing, app-store distribution or billing.']
        self.path('TEAM_STATUS.md').write_text('\n'.join(lines) + '\n')
        if self.write_human:
            (ROOT / 'TEAM_STATUS.md').write_text('\n'.join(lines) + '\n')

    def guards(self, queue, preflight=False):
        if any(self.path(n).exists() for n in ('resize-transition.json','deadline-transition.json','frontend-transition.json')):
            raise Halt('recovery_transition_pending')
        super().guards(queue, preflight)
        if self.state.get('authorization_digest') and digest(read_json(self.path('authorization.json'))) != self.state['authorization_digest']:
            raise Halt('authorization_changed')
        if self.state.get('source_state_sha256') and sha(SOURCE / 'state.json') != self.state['source_state_sha256']:
            raise Halt('predecessor_changed')
        row = self.state.get('board', {}).get(self.state.get('active_task'))
        if row and row['status'] != 'accepted' and time.time() >= row['deadline']:
            raise Halt('session_timeout' if row['deadline'] >= self.state['deadline'] else 'task_timeout')
        if (SOURCE / 'STOP').exists() or (ROOT / '.automation/STOP').exists():
            raise Halt('stopped')
        if time.monotonic() - self.last_metric >= 2:
            sample = metric(self.state.get('child_pid'))
            self.last_metric = time.monotonic()
            self.state['resource_latest'] = sample
            phase = self.state.get('phase', 'preflight')
            peak = self.state.setdefault('resource_peaks', {}).setdefault(phase, {'rss_mib': 0, 'min_available_mib': sample['available_mib'], 'max_swap_mib': sample['swap_used_mib'], 'max_load_1m': 0})
            peak['rss_mib'] = max(peak['rss_mib'], sample['group_rss_mib'])
            peak['min_available_mib'] = min(peak['min_available_mib'], sample['available_mib'])
            peak['max_swap_mib'] = max(peak['max_swap_mib'], sample['swap_used_mib'])
            peak['max_load_1m'] = max(peak['max_load_1m'], sample['load_1m'])

    def consume(self, raw, result, task):
        try:
            event = json.loads(raw)
            item = event.get('item', {}) if isinstance(event, dict) else {}
            if event.get('type') == 'item.completed' and item.get('type') == 'command_execution':
                from runner import command_error_reason
                output = item.get('aggregated_output', '')
                denied_lines = [line for line in output.splitlines() if re.match(r'(?i)^\s*(?:(?:/[^\s:]*/)?(?:bash|sh|mkdir|cp|mv|rm|touch|cat|sed|rg|python3?|node|git|find|ls|chmod|chown|ln|tee):|PermissionError:)', line)
                                and re.search(r'(?i)permission denied|read.only.file.system|errno\s+(?:13|30)\b', line)] if isinstance(output,str) else []
                if (command_error_reason(item) == 'sandbox' and denied_lines and not item.get('error')
                        and item.get('status') not in ('denied','declined','approval_required','approval_denied')
                        and isinstance(item.get('command'),str) and isinstance(item.get('id'),str)
                        and not re.search(r'(?i)bwrap:|sandbox-exec:|failed.*(?:namespace|sandbox)|sandbox.*(?:failed|error)', output)
                        and not any(command_error_reason(dict(item,aggregated_output=line)) in ('authentication','usage_limit','resources') for line in output.splitlines())):
                    evidence = self.path('operation-denied-' + uuid.uuid4().hex + '.json')
                    atomic_json(evidence, {'task':task['id'],'phase':self.state.get('phase'),
                                          'command':item['command'],'exit_code':item.get('exit_code'),
                                          'diagnostic_lines':denied_lines,'automatic_escalation':False})
                    evidence.chmod(0o600)
                    self.operation_blocker = {'category':'sandbox','operation':'shell_command','evidence':str(evidence)}
                    self.state['operation_blocker'] = self.operation_blocker
                    # Drain the turn for usage accounting; never accept this task.
                    safe = dict(event, item=dict(item, aggregated_output='Recorded task-local denied operation.'))
                    return super().consume(json.dumps(safe).encode(), result, task)
            if event.get('type') == 'item.completed' and item.get('type') == 'agent_message':
                report = json.loads(item.get('text', ''))
                if isinstance(report, dict) and 'outcome' in report:
                    self.current_report = report
                    blocker = report.get('blocker', {})
                    if isinstance(blocker, dict) and blocker.get('category') in ('approval', 'authentication', 'usage_limit', 'sandbox', 'resources'):
                        reason = 'approval_required' if blocker['category'] == 'approval' else blocker['category']
                        if reason != 'sandbox' or not self.operation_blocker:
                            raise Halt(reason)
        except (ValueError, TypeError, AttributeError):
            pass
        value = super().consume(raw, result, task)
        if self.operation_blocker and isinstance(event,dict) and event.get('type') == 'turn.completed':
            raise Halt('task_sandbox_denied')
        return value

    def diagnostic(self, source, text, reason=None):
        super().diagnostic(source, text, reason)
        if self.current_report and isinstance(self.current_report.get('blocker'), dict):
            blocker = self.current_report['blocker']
            # Persist only enumerated operation/category plus redacted prose.
            category = blocker.get('category')
            operation = blocker.get('operation')
            if category in ('none', 'approval', 'authentication', 'usage_limit', 'sandbox', 'resources', 'ownership', 'unknown') and operation in ('none', 'assigned_file_edit', 'outside_assigned_files', 'network_access', 'package_install', 'credential_change', 'deployment', 'shell_command', 'unknown'):
                self.state['reported_blocker'] = {'category': category, 'operation': operation,
                    'detail': diagnostic_text(str(blocker.get('detail', '')))}

    def claim(self, key):
        with self.board_lock():
            self.state = read_json(self.path('state.json'))
            row = self.state['board'][key]
            if self.state.get('child_pid'):
                raise Halt('previous_worker_not_stopped')
            if time.time() >= self.state['deadline']:
                raise Halt('session_timeout')
            if row['status'] != 'pending':
                raise Halt('task_already_claimed')
            if any(self.state['board'][d]['status'] != 'accepted' for d in row['dependencies']):
                raise Halt('dependencies_incomplete')
            for other in self.state['board'].values():
                if other['status'] in ('assigned', 'running', 'review'):
                    if overlaps(row['files'], other['files']):
                        raise Halt('file_ownership_conflict')
                    if self.state.get('configured_concurrency', 1) == 1:
                        raise Halt('capacity_limit')
                    if other['owner'] == row['owner']:
                        raise Halt('role_already_assigned')
            active = sum(r['status'] in ('assigned', 'running', 'review') for r in self.state['board'].values())
            if active >= self.state.get('configured_concurrency', 1):
                raise Halt('capacity_limit')
            if self.state['attempts'][key] >= 2:
                raise Halt('retry_limit')
            row['status'] = 'assigned'
            row['assigned_at'] = time.time()
            row['deadline'] = min(self.state['deadline'], time.time() + max(0, row['budget_seconds'] - self.state['task_elapsed'][key]))
            row['claim_id'] = uuid.uuid4().hex
            self.state['active_task'] = key
            self.checkpoint('task_claimed')
            return row

    def assignment(self, row, number):
        if self.state.get('child_pid'):
            raise Halt('previous_worker_not_stopped')
        directory = self.path('workspaces') / f"{row['id']}-attempt-{number}"
        directory.mkdir(parents=True, exist_ok=False)
        before = directory / 'before'
        candidate = directory / 'candidate'
        before.mkdir(); candidate.mkdir()
        hashes = self.source_inventory(ROOT)
        copy_files(ROOT, before, hashes)
        copy_files(ROOT, candidate, hashes)
        git_snapshot(candidate)
        if row.get('previous_workspace'):
            previous = local(ROOT / row['previous_workspace']) / 'candidate'
            if workspace_inventory(previous) != row['candidate_hashes']:
                raise Halt('previous_candidate_changed')
            for name in row['changed_files']:
                target = local(candidate / name)
                if name in row['candidate_hashes']:
                    target.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(previous / name, target)
                elif target.exists():
                    target.unlink()  # Fresh copy only; before/ remains intact.
        atomic_json(directory / 'baseline.json', hashes)
        row['accepted_baseline'] = list(self.state['completed'])
        row['workspace'] = str(directory.relative_to(ROOT))
        row['baseline_sha256'] = digest(hashes)
        self.checkpoint('workspace_prepared')
        return directory

    def inspect_diff(self, row, directory):
        before = read_json(directory / 'baseline.json')
        after = workspace_inventory(directory / 'candidate')
        changed = sorted(n for n in set(before) | set(after) if before.get(n) != after.get(n))
        if any(not allowed(n, row['files']) for n in changed):
            raise Halt('file_ownership_violation')
        if self.source_inventory(ROOT) != (self.expected_main if self.expected_main is not None else before):
            raise Halt('main_tree_changed')
        diff = []
        for name in changed:
            if name.startswith('app/assets/') and name.endswith('.png'):
                for base, manifest in ((directory / 'before', before), (directory / 'candidate', after)):
                    if name in manifest and not (base / name).read_bytes().startswith(b'\x89PNG\r\n\x1a\n'):
                        raise Halt('invalid_png_asset')
                diff.append(f"Binary PNG asset {name}: {before.get(name, 'absent')} -> {after.get(name, 'absent')}\n")
                continue
            old = (directory / 'before' / name).read_text().splitlines(True) if name in before else []
            new = (directory / 'candidate' / name).read_text().splitlines(True) if name in after else []
            diff.extend(difflib.unified_diff(old, new, fromfile='before/' + name, tofile='candidate/' + name))
        text = ''.join(diff)
        if len(text.encode()) > 2 * 1048576:
            raise Halt('diff_limit')
        (directory / 'review.diff').write_text(text)
        row['changed_files'] = changed
        row['diff_sha256'] = hashlib.sha256(text.encode()).hexdigest()
        row['candidate_hashes'] = after
        self.checkpoint('diff_recorded')
        return changed

    def model_command(self, cwd, readonly):
        command = codex_command()
        command[command.index('--cd') + 1] = str(cwd)
        command[command.index('--sandbox') + 1] = 'read-only' if readonly else 'workspace-write'
        command[command.index('--output-schema') + 1] = str(ROOT / 'automation/team-result.schema.json')
        # All five coding roles use their isolated candidate as the explicit root.
        command[command.index('sandbox_workspace_write.writable_roots=[]')] = 'sandbox_workspace_write.writable_roots=' + json.dumps([] if readonly else [str(cwd)])
        command[-1:-1] = ['-c', 'sandbox_mode=' + json.dumps('read-only' if readonly else 'workspace-write')]
        return command

    def task_prompt(self, queue, task, row, role, stage, directory):
        data = {'authorization': AUTHORIZATION, 'session_id': self.state['session_id'],
                'session_deadline_utc': utc(self.state['deadline']),
                'task_deadline_epoch': row['deadline'], 'role': role, 'role_scope': ROLES[role],
                'stage': stage, 'task': task, 'assigned_files': row['files'],
                'required_report_checks': task['acceptance'] if stage == 'coding' else [STAGE_GATES[stage]],
                'application_acceptance': task['acceptance'],
                'attempts_consumed': self.state['attempts'][row['id']],
                'remaining_task_seconds': max(0, row['budget_seconds']-self.state['task_elapsed'][row['id']]),
                'decisions': queue['authorization']['decisions'],
                'diff_sha256': row.get('diff_sha256', ''), 'previous_review': row.get('review_findings', []),
                'previous_workspace': row.get('previous_workspace'),
                'historical_stop': 'Original RP-03 event unavailable. Do not infer a false positive or repeat an unspecified operation.'}
        return ("You are one actual RoutePilot team agent. Read TEAM_BRIEF.md and AGENTS.md in the assigned checkout (under candidate/ for review stages), "
                "and automation/APP_CONTRACT.md plus automation/MODULE_OWNERSHIP.md. This current explicit user authorization supersedes older restrictions "
                "against team roles and historical session dates, but no platform permission. Work only in this checkout. "
                "No network/provider calls, installs, credentials, other projects, public publishing, background workers, "
                "or delegation. All data synthetic. No automatic microphone/location request. Do not edit .git, automation/, "
                "AGENTS.md, TEAM_BRIEF.md or unassigned files. Request coordination with a blocked result for shared edits. "
                "Only the coordinator executor integrates; never access or modify the main working tree. "
                "Use installed node checks: node automation/acceptance.mjs " + row['id'] + " --task-only; node --test --test-concurrency=1 tests/*.test.mjs. "
                "Old task prompt examples using automation/verify.py are superseded by these commands in isolated checkouts. "
                "Do not weaken checks. Stop on genuine approval/authentication/usage/sandbox/resource failures and report "
                "the exact operation category; no escalation or bypass. Ordinary assertion failures may be corrected within this attempt. "
                "The final response must match the provided schema with this role, task_id, stage, exact required_report_checks IDs (do not add application_acceptance IDs), "
                "truthful passed booleans for required_report_checks and diff_sha256 supplied below. "
                "Intake/review gates describe completion of that read-only phase, not passage of unimplemented application checks. "
                "Independent application checks separately gate integration. changed_files lists actual relative edited files. "
                "For coding use decision ready when done. For intake inspect the accepted baseline and known authorized "
                "next task, use ready only when scope is safe; do not replay unknown historical operations. "
                "For peer_review and integration_review you are read-only: inspect review.diff, before/, candidate/, "
                "and independent-checks.json in the current review directory. Examine actual code and evidence, "
                "not just author claims. Approve only if acceptance, behavior, scope, accessibility and privacy are sound. "
                "Use decision reject with actionable findings for defects. You cannot approve your own authorship. "
                "Never claim native background voice, wake-word, verified routing, live prices/parking, paid integrations "
                "or app-store support works. Report untested device/browser behavior honestly.\n" + json.dumps(data))

    def model_call(self, queue, task, row, role, stage, directory, factory=None):
        self.guards(queue, preflight=True)
        self.current_report = None
        self.operation_blocker = None
        self.state.update(active_role=role, phase=stage)
        row['status'] = 'running' if stage == 'coding' else ('review' if 'review' in stage else 'assigned')
        self.checkpoint('role_started')
        cwd = directory / 'candidate' if stage in ('intake', 'coding') else directory
        bounded_task = dict(task, budget_seconds=min(row['budget_seconds'], self.state['task_elapsed'][row['id']] + (2100 if stage == 'coding' else 300)))
        if stage != 'coding':
            bounded_task['acceptance'] = [STAGE_GATES[stage]]
        command = factory(role, stage, bounded_task, row, directory) if factory else self.model_command(cwd, stage != 'coding')
        # The CLI writes its final message even if our strict parser rejects it.
        if factory is None:
            output = directory / (stage + '-raw-' + uuid.uuid4().hex + '.txt')
            command += ['--output-last-message', str(output)]
            row['last_raw_result'] = str(output.relative_to(ROOT))
        try:
            passed = self.attempt(queue, bounded_task, self.state['attempts'][row['id']], command,
                                  prompt_text=self.task_prompt(queue, task, row, role, stage, directory), process_cwd=cwd)
        except Halt as error:
            if error.reason == 'task_sandbox_denied':
                row['blocker_details'] = self.operation_blocker
            if error.reason == 'acceptance_failed' and self.current_report and self.current_report.get('blocker', {}).get('category') == 'ownership':
                passed = False
                self.state['last_result'] = {'outcome':'blocked','checks':self.current_report['checks']}
            else:
                raise
        finally:
            self.state['active_role'] = None
            self.checkpoint('role_finished')
        report = self.current_report
        if not isinstance(report, dict) or report.get('role') != role or report.get('task_id') != row['id'] or report.get('stage') != stage:
            raise Halt('invalid_role_report')
        if report.get('decision') not in ('ready', 'approve', 'reject', 'blocked'):
            raise Halt('invalid_role_report')
        if report['decision'] == 'blocked':
            if report.get('blocker', {}).get('category') != 'ownership':
                raise Halt('role_report_blocked')
            self.store_report(row, role, stage, report, directory)
            return False, report
        if stage in ('intake', 'coding') and report['decision'] not in ('ready', 'reject'):
            raise Halt('invalid_stage_decision')
        if 'review' in stage and report['decision'] not in ('approve', 'reject'):
            raise Halt('invalid_stage_decision')
        if 'review' in stage and report.get('diff_sha256') != row['diff_sha256']:
            raise Halt('review_diff_mismatch')
        self.store_report(row, role, stage, report, directory)
        return passed, report

    def store_report(self, row, role, stage, report, directory):
        findings = []
        for finding in report.get('findings', [])[:20]:
            if isinstance(finding, dict):
                name = finding.get('file')
                findings.append({'file': name if isinstance(name, str) and allowed(name, row['files']) else 'redacted',
                    'category': finding.get('category') if finding.get('category') in ('correctness', 'privacy', 'accessibility', 'scope', 'tests', 'limitation') else 'limitation',
                    'detail': diagnostic_text(str(finding.get('detail', '')))})
        record = {'role': role, 'task': row['id'], 'stage': stage, 'time': time.time(),
                  'decision': report['decision'], 'outcome': report['outcome'],
                  'checks': self.state['last_result']['checks'], 'diff_sha256': row.get('diff_sha256'),
                  'findings': findings, 'process_evidence': self.state.get('process_evidence')}
        path = directory / (stage + '-' + role + '-' + uuid.uuid4().hex + '.json')
        atomic_json(path, record)
        row.setdefault('reports', []).append(str(path.relative_to(ROOT)))
        if 'review' in stage:
            row['review_findings'] = findings
        self.checkpoint('role_report_recorded')

    def check_candidate(self, queue, task, row, directory, root, phase, check_factory=None):
        self.guards(queue, preflight=True)
        self.state.update(phase=phase, active_role=None)
        report_path = directory / (phase + '-' + uuid.uuid4().hex + '.json')
        command = (check_factory(task, row, root, report_path) if check_factory else
                   [sys.executable, '-B', str(ROOT / 'automation/team_checks.py'), '--root', str(root),
                    '--task', row['id'], '--acceptance', task['acceptance'][0], '--report', str(report_path)])
        if phase != 'sandbox_probe' and check_factory is None:
            accepted = self.state['completed'] if phase == 'integration_checks' else row.get('accepted_baseline', self.state['completed'])
            command.extend(['--accepted', ','.join(accepted)])
        if phase == 'sandbox_probe' and check_factory is None:
            command.append('--probe-only')
        if row['id'] == 'RP-11' and phase != 'sandbox_probe' and check_factory is None:
            harness = directory / ('control-tests-' + phase)
            harness.mkdir(exist_ok=False)
            copy_files(root, harness, inventory(root))
            controls = [str(p.relative_to(ROOT)) for p in (ROOT/'automation').glob('*.py')]
            controls += ['automation/team-result.schema.json', 'automation/result.schema.json']
            copy_files(ROOT, harness, controls)
            for source, target in ((ROOT/'.automation/queue.json', harness/'.automation/queue.json'),
                                   (SOURCE/'state.json', harness/'.automation/recovery-session/state.json'),
                                   (SOURCE/'queue.json', harness/'.automation/recovery-session/queue.json')):
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(source, target)
            command.extend(['--control-tests', str(harness)])
        self.checkpoint('checks_started')
        passed = self.attempt(queue, task, self.state['attempts'][row['id']], command, verifying=True)
        if not report_path.exists():
            raise Halt('check_evidence_missing')
        evidence = read_json(report_path)
        if evidence.get('task') != row['id'] or evidence.get('passed') is not passed:
            raise Halt('check_evidence_mismatch')
        row.setdefault('check_results', []).append({'phase': phase, 'passed': passed, 'evidence': str(report_path.relative_to(ROOT))})
        if phase == 'candidate_checks':
            atomic_json(directory / 'independent-checks.json', evidence)
        self.checkpoint('checks_finished')
        return passed

    def integrate(self, queue, task, row, directory, check_factory=None):
        before = read_json(directory / 'baseline.json')
        candidate = directory / 'candidate'
        current = self.source_inventory(ROOT)
        expected = self.expected_main if self.expected_main is not None else before
        if current != expected or workspace_inventory(candidate) != row['candidate_hashes']:
            raise Halt('integration_source_changed')
        if any(current.get(n) != before.get(n) for n in row['changed_files']):
            raise Halt('integration_owned_file_changed')
        if row.get('reviewer') == row['owner'] or row.get('review_outcome') != 'approved':
            raise Halt('peer_review_required')
        checks = read_json(directory / 'independent-checks.json')
        if checks.get('task') != row['id'] or checks.get('passed') is not True:
            raise Halt('independent_checks_required')
        journal = {'task': row['id'], 'stage': 'prepared', 'before': before,
                   'after': row['candidate_hashes'], 'files': row['changed_files'], 'applied': []}
        path = directory / 'integration.json'
        atomic_json(path, journal)
        self.state['phase'] = 'integrating'
        self.checkpoint('integration_started')
        try:
            for name in row['changed_files']:
                self.guards(queue)
                target = local(ROOT / name)
                if name not in row['candidate_hashes']:
                    # Preserve removed files in before/; no destructive reset.
                    target.unlink()
                else:
                    target.parent.mkdir(parents=True, exist_ok=True)
                    temporary = target.with_name(target.name + '.team-tmp')
                    if temporary.exists():
                        raise Halt('integration_temp_exists')
                    shutil.copyfile(candidate / name, temporary)
                    os.replace(temporary, target)
                journal['applied'].append(name)
                journal['stage'] = 'applying'
                atomic_json(path, journal)
            if not self.check_candidate(queue, task, row, directory, ROOT, 'integration_checks', check_factory):
                raise Halt('integration_checks_failed')
            journal['stage'] = 'verified'
            atomic_json(path, journal)
        except BaseException:
            # Preserve every partial edit and journal. Recovery must reconcile,
            # never discard a worker's changes or silently retry integration.
            journal['stage'] = 'interrupted_or_failed'
            atomic_json(path, journal)
            raise
        row['status'] = 'accepted'
        self.state['verification'][row['id']] = 'passed'
        self.state['completed'].append(row['id'])
        self.project_progress()
        self.expected_main = self.source_inventory(ROOT)
        self.checkpoint('task_accepted')

    def project_progress(self):
        if not self.write_human:
            return
        start = '<!-- routepilot-team-progress -->'
        end = '<!-- /routepilot-team-progress -->'
        summary = (start + '\nCurrent authoritative team status: TEAM_STATUS.md and '
                   '.automation/recovery-session/team/state.json. Verified accepted: ' +
                   ', '.join(self.state['completed']) + '. Authorized deadline: ' + utc(self.state['deadline']) + '. '
                   'Historical entries below do not override this status.\n' + end + '\n\n')
        for name in ('TASKS.md', 'PROJECT_PLAN.md'):
            path = ROOT / name
            content = path.read_text()
            if content.startswith(start):
                content = content.split(end, 1)[1].lstrip('\n')
            path.write_text(summary + content)

    def run_team(self, factory=None, check_factory=None):
        with self.lock():
            self.state = read_json(self.path('state.json'))
            if self.state['status'] != 'prepared':
                raise Halt('existing_team_review_required')
            if factory is None:
                receipt = read_json(self.path('launch.json'))
                if receipt.get('pid') != os.getpid():
                    raise Halt('manual_launcher_required')
            queue = validate_queue(read_json(self.path('queue.json')))
            self.monotonic_deadline = time.monotonic() + max(0, self.state['deadline'] - time.time())
            self.state.update(status='running', supervisor_pid=os.getpid(), supervisor_started_at=time.time())
            self.checkpoint('team_started')
            try:
                if factory is None:
                    self.authorize(queue)
                self.guards(queue, preflight=True)
                for task in queue['tasks']:
                    key = task['id']
                    if key in self.state['completed']:
                        continue
                    self.claim(key)
                    row = self.state['board'][key]
                    while self.state['attempts'][key] < 2:
                        number = self.state['attempts'][key] + 1
                        directory = self.assignment(row, number)
                        if factory is None:
                            if not self.check_candidate(queue, task, row, directory, directory / 'candidate', 'sandbox_probe', check_factory):
                                raise Halt('sandbox')
                        # Coordinator first inspects existing baseline; no coding
                        # attempt is consumed by this read-only scope assessment.
                        ok, report = self.model_call(queue, task, row, 'coordinator', 'intake', directory, factory)
                        if not ok or report['decision'] != 'ready':
                            raise Halt('coordinator_intake_blocked')
                        self.state['attempts'][key] = number
                        row['attempt_deadline'] = min(row['deadline'], time.time() + 2100)
                        self.checkpoint('coding_attempt_started')
                        ok, report = self.model_call(queue, task, row, row['owner'], 'coding', directory, factory)
                        self.inspect_diff(row, directory)
                        ok = ok and report['decision'] == 'ready'
                        if ok:
                            ok = self.check_candidate(queue, task, row, directory, directory / 'candidate', 'candidate_checks', check_factory)
                        if ok:
                            reviewer = 'quality' if row['owner'] != 'quality' else 'interface'
                            row['reviewer'] = reviewer
                            ok, review = self.model_call(queue, task, row, reviewer, 'peer_review', directory, factory)
                            ok = ok and review['decision'] == 'approve'
                            row['review_outcome'] = 'approved' if ok else 'rejected'
                        if ok and row['owner'] != 'coordinator':
                            ok, review = self.model_call(queue, task, row, 'coordinator', 'integration_review', directory, factory)
                            ok = ok and review['decision'] == 'approve'
                        if ok:
                            # Reviewers are read-only, and hashes must still match.
                            self.integrate(queue, task, row, directory, check_factory)
                            break
                        row['review_outcome'] = 'rejected'
                        row['status'] = 'assigned'
                        self.checkpoint('review_rejected')
                        if number >= 2:
                            raise Halt('retry_limit')
                        # Preserve rejected candidate, make its partial changes
                        # available as explicit reference in the next attempt.
                        row['previous_workspace'] = row['workspace']
                    else:
                        raise Halt('retry_limit')
                self.state.update(status='complete', active_task=None, active_role=None, phase='complete')
                self.checkpoint('team_complete')
                return 0
            except Halt as error:
                return self.block(error.reason)
            except (OSError, ValueError, TypeError, KeyError, subprocess.SubprocessError) as error:
                self.state['runner_exception'] = type(error).__name__
                return self.block('team_error')

    def block(self, reason):
        key = self.state.get('active_task')
        if key and key in self.state.get('board', {}):
            row = self.state['board'][key]
            row['status'] = 'expired' if reason in ('session_timeout', 'task_timeout', 'attempt_timeout') else 'blocked'
            row['blocker'] = reason
        self.state['active_role'] = None
        if reason == 'session_timeout':
            for row in self.state.get('board', {}).values():
                if row['status'] != 'accepted':
                    row['status'] = 'expired'
        return super().block(reason)

    def status(self):
        state = super().status()
        held = state.get('lock_held', False)
        recent = time.time() - state.get('updated_at', 0) < 15
        state['active_worker_count'] = (None if held and not recent else
                                        1 if held and state.get('child_pid') and state.get('active_role') else 0)
        state['active_count_known'] = not held or recent
        state['deadline_utc'] = utc(state.get('deadline', DEADLINE))
        state['remaining_seconds'] = max(0, int(state.get('deadline', DEADLINE) - time.time()))
        state['configured_concurrency'] = state.get('configured_concurrency', 1)
        if state.get('active_executions'):
            state['active_worker_count'] = len(state['active_executions']) if held and recent else (None if held else 0)
        return state

    def preflight(self):
        with self.lock():
            self.state = read_json(self.path('state.json'))
            queue = validate_queue(read_json(self.path('queue.json')))
            if self.state['status'] != 'prepared' or any(self.path(n).exists() for n in ('launch.json','STOP','resize-transition.json','deadline-transition.json','frontend-transition.json')):
                raise Halt('existing_team_review_required')
            if self.state['session_id'] != SESSION or self.state['deadline'] != DEADLINE:
                raise Halt('session_policy_mismatch')
            self.monotonic_deadline = time.monotonic() + max(0,self.state['deadline']-time.time())
            self.authorize(queue)
            self.guards(queue,preflight=True)
            if self.state.get('configured_concurrency') != 2:
                raise Halt('parallel_configuration_missing')
            ram,swap,disk = self.probe()
            if ram < 2048 or os.cpu_count() < 2:
                raise Halt('resources')
            from team_permissions import verify_worker_permissions
            verify_worker_permissions(self)
            return {'status':'ready_for_manual_launch','deadline_utc':utc(self.state['deadline']),
                    'configured_concurrency':2,'ready_tasks':self.ready_batch(queue),
                    'available_mib':ram,'swap_used_mib':swap,'cpu_count':os.cpu_count(),
                    'remaining_seconds':int(self.state['deadline']-time.time()),'team_running':False}

    def recover(self):
        with self.lock():
            self.state = read_json(self.path('state.json'))
            rows = []
            for key, row in self.state.get('board', {}).items():
                if not row.get('workspace'):
                    continue
                directory = local(ROOT / row['workspace'])
                before = read_json(directory / 'baseline.json')
                candidate = workspace_inventory(directory / 'candidate')
                changed = sorted(n for n in set(before) | set(candidate) if before.get(n) != candidate.get(n))
                record = {'task': key, 'workspace': row['workspace'], 'changed_files': changed,
                          'within_ownership': all(allowed(n, row['files']) for n in changed)}
                journal_path = directory / 'integration.json'
                if journal_path.exists():
                    journal = read_json(journal_path)
                    record['integration_stage'] = journal['stage']
                    actual = {}
                    for name in journal['files']:
                        path = local(ROOT / name)
                        value = sha(path) if path.exists() else None
                        actual[name] = ('candidate' if value == journal['after'].get(name) else
                                        'before' if value == journal['before'].get(name) else 'unexpected')
                    record['main_file_states'] = actual
                rows.append(record)
            path = self.path('recovery-' + uuid.uuid4().hex + '.json')
            atomic_json(path, {'time': time.time(), 'project_lock_reacquired': True,
                        'previous_child_pid': self.state.get('child_pid'), 'agent_exit_code': None,
                        'workspaces': rows, 'automatic_resume': False,
                        'deadline': self.state['deadline'], 'attempts': self.state['attempts']})
            self.state['recovery_record'] = str(path.relative_to(ROOT))
            self.state['child_pid'] = None
            self.state['active_role'] = None
            if self.state['status'] == 'running':
                self.state['interruption_evidence'] = {'exit_source': 'unknown_after_supervisor_interruption',
                                                     'agent_exit_code': None, 'project_lock_reacquired': True}
                return self.block('interrupted')
            self.checkpoint('recovery_review_recorded')
            return 2  # Review required; never signal that this is a resume.


def prepare():
    team = Team()
    with team.lock():
        if team.path('state.json').exists() or team.path('launch.json').exists():
            raise Halt('team_already_prepared')
        previous = read_json(SOURCE / 'state.json')
        queue = read_json(SOURCE / 'queue.json')
        if previous['session_id'] != SESSION or previous['deadline'] != DEADLINE:
            raise Halt('unexpected_session')
        if time.time() >= DEADLINE:
            raise Halt('session_timeout')
        if previous.get('child_pid') is not None or previous['status'] == 'running':
            raise Halt('predecessor_reconciliation_required')
        if previous.get('reason') != 'approval_required' or not previous.get('process_evidence', {}).get('cleanup_confirmed'):
            raise Halt('predecessor_stop_requires_review')
        if any(previous.get('verification', {}).get(key) != 'passed' for key in ('RP-01', 'RP-02')):
            raise Halt('baseline_verification_missing')
        if (SOURCE / 'STOP').exists() or (ROOT / '.automation/STOP').exists():
            raise Halt('stopped')
        # Current user authorization explicitly permits the team and known app
        # scope. Preserve the old unknown event; do not fabricate its cause or
        # authorize any unknown blocked operation.
        queue = copy.deepcopy(queue)
        queue['authorization']['reference'] = AUTHORIZATION
        atomic_json(team.path('queue.json'), queue)
        atomic_json(team.path('authorization.json'), {
            'reference': AUTHORIZATION, 'deadline': DEADLINE, 'session_id': SESSION,
            'roles': ROLES, 'max_concurrency': 1, 'manual_launch_required': True,
            'historical_trigger': 'unknown; original records retained',
            'scope': 'Only existing approved RP backlog in assigned isolated files; no unspecified operation'})
        snapshot = team.path('preserved-source')
        snapshot.mkdir(exist_ok=False)
        originals = inventory(ROOT)
        copy_files(ROOT, snapshot, originals)
        atomic_json(snapshot / 'manifest.json', originals)
        state = copy.deepcopy(previous)
        state.update(status='prepared', reason=None, phase='prepared', child_pid=None,
                     supervisor_pid=None, active_role=None, board={},
                     historical_stop={'status': previous['status'], 'reason': previous['reason'],
                                      'diagnostic': previous.get('last_diagnostic'),
                                      'process_evidence': previous.get('process_evidence'),
                                      'resolution': 'Cause unknown. Current explicit user authorization covers only known assigned prototype work.'},
                     queue_digest=digest(queue), instructions_digest=team.instruction_digest(),
                     resource_peaks={}, resource_latest=metric(), configured_concurrency=1)
        state['authorization_digest'] = digest(read_json(team.path('authorization.json')))
        state['source_state_sha256'] = sha(SOURCE / 'state.json')
        state['last_diagnostic'] = None
        state['process_evidence'] = None
        for task in queue['tasks']:
            key = task['id']
            state['board'][key] = {
                'id': key, 'title': task['title'], 'owner': OWNERS[key],
                'dependencies': task['depends_on'], 'files': FILES[key],
                'deadline': DEADLINE, 'budget_seconds': task.get('budget_seconds', queue['limits']['task_seconds']),
                'attempt_budget': 2, 'attempt_seconds': min(2100, queue['limits']['attempt_seconds']),
                'status': 'accepted' if key in state['completed'] else 'pending',
                'changed_files': [], 'check_results': [], 'review_outcome': 'preserved_verification' if key in state['completed'] else None,
                'blocker': None}
        team.state = state
        team.checkpoint('team_prepared_from_existing_session')
        return {'status': 'prepared_not_running', 'session_id': SESSION, 'deadline': DEADLINE,
                'directory': str(team.directory), 'concurrency': 1}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=('prepare', 'run', 'status', 'stop', 'recover', 'resume-resize', 'extend-deadline', 'preflight', 'resume-frontend', 'resume-result-repair', 'recover-integration', 'resume-stderr-repair'))
    args = parser.parse_args()
    team = Team()
    def stopped(*_):
        team.stop_signal = True
    signal.signal(signal.SIGTERM, stopped)
    signal.signal(signal.SIGINT, stopped)
    signal.signal(signal.SIGHUP, stopped)
    try:
        if args.command == 'extend-deadline':
            from session_policy import extend
            result = extend(team)
        elif args.command == 'recover-integration':
            from team_result_recovery import recover_integration
            result = recover_integration(team)
        elif args.command == 'resume-stderr-repair':
            from team_stderr_recovery import resume_stderr_repair
            result = resume_stderr_repair(team)
        elif args.command == 'resume-result-repair':
            from team_result_recovery import resume_result_repair
            result = resume_result_repair(team)
        elif args.command == 'resume-frontend':
            from team_checkpoint import resume_frontend
            result = resume_frontend(team)
        elif args.command == 'preflight':
            result = team.preflight()
        elif args.command == 'prepare':
            result = prepare()
        elif args.command == 'run':
            state = read_json(team.path('state.json'))
            return team.run_parallel() if state.get('configured_concurrency', 1) > 1 else team.run_team()
        elif args.command == 'resume-resize':
            result = team.resume_resize()
        elif args.command == 'stop':
            result = team.stop()
        elif args.command == 'recover':
            # Acquired inherited lock proves the old group no longer owns it.
            # Records interrupted state only; no automatic resume or rollback.
            return team.recover()
        else:
            result = team.status()
        print(json.dumps(result, indent=2))
        return 0
    except (Halt, OSError, ValueError, KeyError, TypeError) as error:
        print(json.dumps({'status': 'blocked', 'reason': error.reason if isinstance(error, Halt) else 'invalid_team_metadata'}))
        return 2


if __name__ == '__main__':
    sys.exit(main())
