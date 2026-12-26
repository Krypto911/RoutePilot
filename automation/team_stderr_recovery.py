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
"""Explicit recovery of a reviewed generic-stderr shutdown; never auto-launch."""
import copy
import re
import shutil
import time
import uuid
from runner import Halt, atomic_json, read_json, local


def resume_stderr_repair(team):
    import team as controls
    # Reacquiring the inherited project lock proves guarded workers released it.
    with team.lock():
        state = read_json(team.path('state.json'))
        if state['status'] != 'blocked_failure' or state.get('reason') != 'stderr_error':
            raise Halt('stderr_shutdown_required')
        if state['session_id'] != controls.SESSION or state['deadline'] != controls.DEADLINE:
            raise Halt('unexpected_session')
        if time.time() >= state['deadline']:
            raise Halt('session_timeout')
        if state.get('configured_concurrency') != 2:
            raise Halt('parallel_configuration_missing')
        if state.get('child_pid') or state.get('active_executions'):
            raise Halt('worker_cleanup_unconfirmed')
        if any(p.exists() for p in (team.path('STOP'), controls.SOURCE/'STOP', controls.ROOT/'.automation/STOP')):
            raise Halt('stopped')
        previous = copy.deepcopy(state)
        rows = []
        origin = False
        for key, row in state['board'].items():
            if row['status'] not in ('running', 'assigned', 'review'):
                continue
            if key in state['completed'] or not row.get('workspace'):
                raise Halt('unexpected_interrupted_task')
            directory = local(controls.ROOT/row['workspace'])
            lane = read_json(directory/'execution/state.json')
            evidence = lane.get('process_evidence') or {}
            if (lane.get('session_id') != state['session_id'] or lane.get('active_task') != key
                    or lane.get('child_pid') or evidence.get('cleanup_confirmed') is not True
                    or evidence.get('attempt') != state['attempts'][key]
                    or evidence.get('stop_reason') not in ('stderr_error', 'stopped')):
                raise Halt('worker_cleanup_unconfirmed')
            if evidence['stop_reason'] == 'stderr_error':
                diagnostic = lane.get('last_diagnostic') or {}
                if diagnostic.get('classification') != 'stderr_error' or diagnostic.get('source') != 'stderr':
                    raise Halt('stderr_evidence_required')
                if diagnostic.get('severity') in ('fatal', 'panic') or re.search(r'\b(?:fatal|panic|panicked|traceback)\b', diagnostic.get('message', ''), re.I):
                    raise Halt('terminal_stderr_review_required')
                origin = True
            if (directory/'integration.json').exists():
                raise Halt('partial_integration_requires_review')
            before = read_json(directory/'baseline.json')
            candidate = controls.workspace_inventory(directory/'candidate')
            changed = sorted(n for n in set(before)|set(candidate) if before.get(n)!=candidate.get(n))
            if any(not controls.allowed(n, row['files']) for n in changed):
                raise Halt('file_ownership_violation')
            row.update(previous_workspace=row['workspace'], candidate_hashes=candidate, changed_files=changed)
            can_retry = state['attempts'][key] < 2 and state['task_elapsed'][key] < row['budget_seconds']
            row.update(status='pending' if can_retry else 'blocked', blocker=None if can_retry else 'retry_or_time_limit')
            rows.append({'task':key,'workspace':row['workspace'],'candidate_hashes':candidate,
                         'changed_files':changed,'previous_deadline':row['deadline'],
                         'cleanup':evidence,'next_status':row['status']})
        if not origin:
            raise Halt('stderr_evidence_required')
        archive = team.path('stderr-recovery-'+uuid.uuid4().hex)
        archive.mkdir()
        for name in ('state.json','board.json','queue.json','authorization.json','launch.json'):
            if team.path(name).exists():
                shutil.copy2(team.path(name),archive/name)
        atomic_json(archive/'inspection.json', {'at':time.time(),'project_lock_reacquired':True,
            'original_error':'unrecoverable: only over-redacted stderr retained; cause unknown',
            'scope':'User-authorized known backlog continuation after reviewed diagnostic repair; no unknown operation replay.',
            'workspaces':rows,'automatic_launch':False})
        state.update(status='prepared', reason=None, phase='prepared', active_task=None, active_role=None,
                     active_executions=[], child_pid=None, supervisor_pid=None,
                     instructions_digest=team.instruction_digest())
        state['stderr_recovery'] = {'archive':str(archive.relative_to(controls.ROOT)), 'at':time.time(),
                                   'original_error_recovered':False,'tasks':[r['task'] for r in rows]}
        for field in ('attempts','task_elapsed','tokens','failures','deadline','completed','configured_concurrency'):
            if state[field] != previous[field]:
                raise Halt('recovery_budget_changed')
        # Archive the existing launch receipt, never a stop latch or lock.
        if team.path('launch.json').exists():
            team.path('launch.json').rename(archive/'rearmed-launch.json')
        team.state = state
        team.checkpoint('reviewed_stderr_recovery_prepared')
        return {'status':'prepared_not_running','archive':str(archive),'tasks':[r['task'] for r in rows],
                'attempts_preserved':state['attempts'],'deadline_utc':controls.utc(state['deadline']),
                'configured_concurrency':2,'automatic_launch':False}
