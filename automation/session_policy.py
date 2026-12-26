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
"""Audited, local deadline override for the existing recovery session only."""
import json
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
POLICY = ROOT/'.automation/recovery-session/team/session-policy.json'
ORIGINAL_DEADLINE = 1790672241.4858441
EXTENDED_DEADLINE = datetime(2026,9,30,5,7,tzinfo=timezone.utc).timestamp()
SESSION_ID = '3b4c131eb675416c92190bd3f2cc9aa9'


def deadline():
    if not POLICY.exists():
        return ORIGINAL_DEADLINE
    policy = json.loads(POLICY.read_text())
    if policy.get('session_id') != SESSION_ID or policy.get('deadline') != EXTENDED_DEADLINE:
        raise ValueError('Invalid authorized session policy')
    return policy['deadline']


def utc(value):
    return datetime.fromtimestamp(value,timezone.utc).strftime('%Y-%m-%d %H:%M:%S UTC')


def extend(team):
    """No new session and no launch; caller must hold the original project lock."""
    import shutil
    import time
    import uuid
    from runner import Halt, read_json, atomic_json, digest
    with team.lock():
        state=read_json(team.path('state.json'))
        if state['session_id']!=SESSION_ID or state['status'] not in ('prepared','blocked_limit'):
            raise Halt('deadline_extension_requires_stopped_team')
        if state.get('reason') not in (None,'stopped'):
            raise Halt('global_block_requires_review')
        transaction=team.path('deadline-transition.json')
        if POLICY.exists() and state['deadline']==deadline() and not transaction.exists():
            return {'status':'already_configured','deadline_utc':utc(deadline())}
        if state['deadline'] not in (ORIGINAL_DEADLINE,EXTENDED_DEADLINE):
            raise Halt('unexpected_session_deadline')
        if transaction.exists():
            tx=read_json(transaction)
            archive=ROOT/tx['archive']
            if not archive.resolve().is_relative_to(team.directory):
                raise Halt('invalid_deadline_transaction')
            state=read_json(archive/'state.json')
        else:
            archive=team.path('deadline-extension-'+uuid.uuid4().hex);archive.mkdir()
            for name in ('state.json','queue.json','authorization.json'):
                shutil.copy2(team.path(name),archive/name)
            atomic_json(transaction,{'archive':str(archive.relative_to(ROOT))})
        policy={'session_id':SESSION_ID,'previous_deadline':ORIGINAL_DEADLINE,
                'deadline':EXTENDED_DEADLINE,'deadline_utc':utc(EXTENDED_DEADLINE),'recorded_at':time.time(),
                'authorization':'User explicitly extended existing team authorization to September 30, 2026 at 05:07:00 UTC; no unlimited retries, spending, purchases or extra credits.',
                'history':str(archive.relative_to(ROOT))}
        atomic_json(POLICY,policy)
        state['deadline']=EXTENDED_DEADLINE
        state.setdefault('authorization_events',[]).append(policy)
        for row in state['board'].values():
            if row['status']=='pending': row['deadline']=EXTENDED_DEADLINE
        queue=read_json(archive/'queue.json')
        queue['authorized_deadline']=EXTENDED_DEADLINE
        queue['authorization']['reference'] += ' '+policy['authorization']
        auth=read_json(archive/'authorization.json')
        auth.update(deadline=EXTENDED_DEADLINE,deadline_extension=policy)
        atomic_json(team.path('queue.json'),queue)
        atomic_json(team.path('authorization.json'),auth)
        state.update(queue_digest=digest(queue),authorization_digest=digest(auth))
        team.state=state
        team.state['instructions_digest']=team.instruction_digest()
        team.checkpoint('user_deadline_extension')
        transaction.rename(archive/'completed-transition.json')
        return {'status':'deadline_extended_not_running','deadline':EXTENDED_DEADLINE,'deadline_utc':utc(EXTENDED_DEADLINE),
                'remaining_seconds':int(EXTENDED_DEADLINE-time.time()),'history':str(archive)}
