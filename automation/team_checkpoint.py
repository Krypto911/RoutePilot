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
"""Explicit controlled frontend reprioritization after a completed coding batch."""
import copy
import time
import uuid
from runner import Halt, atomic_json, read_json, digest

FRONTEND_FILES=['app/index.html','app/styles.css','app/app.mjs','app/hos.mjs','tests/rp06.test.mjs','tests/frontend.test.mjs']
FRONTEND_PROMPT='''Prioritize a first reviewable mobile-first frontend increment alongside the existing modules. Preserve accepted shell/dashboard behavior and module APIs. Build clear responsive navigation, large touch controls, readable contrast, consistent styling, active trip/destination/manual HOS/saved stops and useful quick actions. Give Trip, Nearby Stops, HOS, Assistant, Documents and Settings coherent screen layouts. Connect to implemented functionality via shared state and existing module hooks. Clearly label synthetic demos and unavailable integrations; never imply live truck routing, fuel prices, compliance or working voice. Include useful empty/loading/validation/error states. Implement the original manual HOS API and UI in this increment. Own only assigned shell, styles, HOS and frontend tests; never edit trips/location/other feature modules. Work from any preserved prepared increment, inspect and complete it before requesting acceptance. Optional visual polish follows a usable increment. No new dependencies, network calls or purchases.'''


def resume_frontend(team):
    import shutil
    import team as controls
    team.recover()
    with team.lock():
        transaction=team.path('frontend-transition.json')
        if transaction.exists():
            return team.finish_resize_transition(transaction)
        state=read_json(team.path('state.json'))
        if state['session_id']!=controls.SESSION or state['deadline']!=controls.DEADLINE:
            raise Halt('unexpected_session')
        if state['status']!='blocked_limit' or state.get('reason')!='stopped' or not team.path('STOP').exists():
            raise Halt('controlled_stop_required')
        recovery=read_json(controls.ROOT/state['recovery_record'])
        if any(not r['within_ownership'] or r.get('integration_stage') not in (None,'verified') for r in recovery['workspaces']):
            raise Halt('partial_integration_requires_review')
        queue=read_json(team.path('queue.json'))
        for key,row in state['board'].items():
            if row['status']=='accepted' or not row.get('workspace'):
                continue
            directory=controls.ROOT/row['workspace']
            lane=read_json(directory/'execution/state.json')
            if lane.get('child_pid') or not (lane.get('process_evidence') or {}).get('cleanup_confirmed'):
                raise Halt('worker_cleanup_unconfirmed')
            reports=[read_json(controls.ROOT/p) for p in lane['board'][key].get('reports',[]) if '/coding-' in p]
            if not reports or reports[-1].get('decision') not in ('ready','reject'):
                raise Halt('coding_submission_missing')
            report=reports[-1]
            row.update(status='submitted',blocker=None,submitted_report=report)
        row=state['board']['RP-06']
        if row['status']!='pending' or state['attempts']['RP-06']!=0:
            raise Halt('frontend_already_assigned')
        row.update(files=FRONTEND_FILES,priority=-1,title='Usable frontend and manual HOS')
        task=next(t for t in queue['tasks'] if t['id']=='RP-06')
        task['prompt']=FRONTEND_PROMPT
        task['title']=row['title']
        archive=team.path('frontend-checkpoint-'+uuid.uuid4().hex);archive.mkdir()
        for name in ('state.json','queue.json','authorization.json','STOP','launch.json'):
            if team.path(name).exists():shutil.copy2(team.path(name),archive/name)
        auth=read_json(team.path('authorization.json'))
        auth['frontend_checkpoint']={'time':time.time(),'reference':'User authorized immediate frontend implementation through controlled checkpoint and resume; preserve budgets/deadline, isolated ownership, peer review and coordinator integration.'}
        state.update(status='prepared',reason=None,phase='prepared',active_task=None,active_role=None,active_executions=[],child_pid=None,supervisor_pid=None,
                     queue_digest=digest(queue),authorization_digest=digest(auth),instructions_digest=team.instruction_digest())
        atomic_json(transaction,{'archive':str(archive.relative_to(controls.ROOT)), 'queue':queue,'authorization':auth,'state':state,'stop_sha256':controls.sha(team.path('STOP'))})
        return team.finish_resize_transition(transaction)
