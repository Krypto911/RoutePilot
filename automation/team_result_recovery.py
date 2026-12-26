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
"""Audited manual recovery of invalid-result stops; never launches a process."""
import copy
import shutil
import time
import uuid
from runner import Halt, atomic_json, read_json


def resume_result_repair(team):
    import team as controls
    team.recover()
    with team.lock():
        state = read_json(team.path('state.json'))
        if not ((state['status'] == 'blocked_failure' and state.get('reason') == 'invalid_result') or (state['status'] == 'prepared' and state.get('reason') is None and state.get('result_repair'))):
            raise Halt('invalid_result_stop_required')
        if state['session_id'] != controls.SESSION or state['deadline'] != controls.DEADLINE:
            raise Halt('unexpected_session')
        if time.time() >= state['deadline']:
            raise Halt('session_timeout')
        if any(p.exists() for p in (team.path('STOP'), controls.SOURCE/'STOP', controls.ROOT/'.automation/STOP')):
            raise Halt('stopped')
        if state.get('child_pid') or state.get('active_executions') or not (state.get('process_evidence') or {}).get('cleanup_confirmed'):
            raise Halt('worker_cleanup_unconfirmed')
        recovery = read_json(controls.ROOT/state['recovery_record'])
        if any(not r['within_ownership'] or r.get('integration_stage') not in (None, 'verified', 'rolled_back_verified') for r in recovery['workspaces']):
            raise Halt('partial_integration_requires_review')
        archive = team.path('result-repair-' + uuid.uuid4().hex)
        archive.mkdir()
        for name in ('state.json', 'board.json', 'queue.json', 'authorization.json', 'launch.json'):
            if team.path(name).exists():
                shutil.copy2(team.path(name), archive/name)
        previous = copy.deepcopy(state)
        for key, row in state['board'].items():
            if row.get('blocker') != 'invalid_result':
                continue
            if row.get('submitted_report'):
                row.update(status='submitted', blocker=None)
            elif key in state['completed'] and row.get('accepted_increments'):
                # Keep the accepted baseline; preserve the unfinished increment
                # separately. Never call the reserved branding candidate accepted.
                row['unfinished_increment'] = {'workspace': row['workspace'], 'reason': 'review_pipeline_incomplete',
                                               'diff_sha256': row.get('diff_sha256')}
                row.update(status='accepted', blocker=None)
            else:
                raise Halt('submission_evidence_required')
        state.update(status='prepared', reason=None, phase='prepared', active_task=None,
                     active_role=None, active_executions=[], child_pid=None, supervisor_pid=None,
                     instructions_digest=team.instruction_digest())
        state['result_repair'] = {'archive': str(archive.relative_to(controls.ROOT)), 'at': time.time(),
                                 'historical_raw_result': 'not retained by ephemeral runner; exact historical failure unknown'}
        for field in ('attempts', 'task_elapsed', 'tokens', 'failures', 'deadline', 'completed', 'configured_concurrency'):
            if state[field] != previous[field]:
                raise Halt('repair_budget_changed')
        if team.path('launch.json').exists():
            team.path('launch.json').rename(archive/'rearmed-launch.json')
        team.state = state
        team.checkpoint('result_repair_prepared')
        return {'status': 'prepared_not_running', 'archive': str(archive), 'configured_concurrency': state['configured_concurrency'],
                'deadline_utc': controls.utc(state['deadline']), 'automatic_launch': False}


def recover_integration(team):
    """Restore only journaled files after failed integration; archive every byte."""
    import team as controls
    team.recover()
    with team.lock():
        state = read_json(team.path('state.json'))
        if state['status'] != 'blocked_failure' or state.get('reason') != 'integration_checks_failed':
            raise Halt('failed_integration_required')
        if state['session_id'] != controls.SESSION or state['deadline'] != controls.DEADLINE:
            raise Halt('unexpected_session')
        if time.time() >= state['deadline']:
            raise Halt('session_timeout')
        if any(p.exists() for p in (team.path('STOP'), controls.SOURCE/'STOP', controls.ROOT/'.automation/STOP')):
            raise Halt('stopped')
        if state.get('child_pid') or state.get('active_executions') or not (state.get('process_evidence') or {}).get('cleanup_confirmed'):
            raise Halt('worker_cleanup_unconfirmed')
        row = state['board'][state['active_task']]
        directory = controls.local(controls.ROOT/row['workspace'])
        path = directory/'integration.json'
        journal = read_json(path)
        if journal['task'] != row['id'] or journal['stage'] not in ('interrupted_or_failed', 'rollback_prepared', 'rolled_back_verified'):
            raise Halt('failed_integration_journal_required')
        for name in journal['files']:
            if not controls.allowed(name, row['files']):
                raise Halt('file_ownership_violation')
            target = controls.local(controls.ROOT/name)
            current = controls.sha(target) if target.exists() else None
            expected = (journal['before'].get(name), journal['after'].get(name)) if journal['stage'] != 'interrupted_or_failed' else (journal['after'].get(name),)
            if current not in expected:
                raise Halt('integration_recovery_source_changed')
            if name in journal['before'] and controls.sha(controls.local(directory/'before'/name)) != journal['before'][name]:
                raise Halt('integration_recovery_baseline_changed')
        if journal['stage'] == 'interrupted_or_failed':
            archive = team.path('integration-recovery-' + uuid.uuid4().hex)
            archive.mkdir()
            for name in ('state.json', 'launch.json'):
                if team.path(name).exists():
                    shutil.copy2(team.path(name), archive/name)
            shutil.copy2(path, archive/'original-integration.json')
            journal.update(stage='rollback_prepared', rollback_archive=str(archive.relative_to(controls.ROOT)))
            atomic_json(path, journal)
        archive = controls.local(controls.ROOT/journal['rollback_archive'])
        for name in journal['files']:
            target = controls.local(controls.ROOT/name)
            saved = controls.local(archive/'applied'/name)
            if target.exists() and controls.sha(target) == journal['after'].get(name):
                if not saved.exists():
                    saved.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(target, saved)
                if controls.sha(saved) != journal['after'][name]:
                    raise Halt('rollback_archive_changed')
            if name in journal['before']:
                shutil.copyfile(directory/'before'/name, target)
            elif target.exists():
                # The exact bytes are archived above and remain in candidate/.
                target.unlink()
        if any((controls.sha(controls.ROOT/n) if (controls.ROOT/n).exists() else None) != journal['before'].get(n) for n in journal['files']):
            raise Halt('rollback_verification_failed')
        journal['stage'] = 'rolled_back_verified'
        atomic_json(path, journal)
        row.update(status='blocked', blocker='integration_checks_failed', previous_workspace=row['workspace'])
        state.update(status='prepared',reason=None,phase='prepared',active_task=None,active_role=None,
                     child_pid=None,supervisor_pid=None,active_executions=[],instructions_digest=team.instruction_digest())
        if team.path('launch.json').exists():
            team.path('launch.json').rename(archive/'rearmed-launch.json')
        team.state=state
        team.checkpoint('integration_rollback_verified')
        return {'status':'prepared_not_running','blocked_task':row['id'],'archive':str(archive),'automatic_launch':False}
