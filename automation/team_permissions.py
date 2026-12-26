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
"""Resolve and probe unattended permissions locally; no model or network calls."""
import json
import subprocess
import sys
import time
from runner import Halt, atomic_json


def verify_worker_permissions(team):
    import team as controls
    from team_checks import sandbox_command
    probe = team.path('permission-probe')
    candidate = probe/'candidate'
    candidate.mkdir(parents=True, exist_ok=True)
    results=[]
    for readonly in (False, True):
        command=team.model_command(candidate,readonly)
        mode=command[command.index('--sandbox')+1]
        configs=[command[i+1] for i,v in enumerate(command) if v=='-c']
        if command[command.index('--ask-for-approval')+1]!='never' or 'approval_policy="never"' not in configs:
            raise Halt('worker_approval_policy_invalid')
        if command[command.index('--cd')+1]!=str(candidate) or mode!=('read-only' if readonly else 'workspace-write'):
            raise Halt('worker_workspace_invalid')
        # prompt-input resolves the effective permissions without executing a turn.
        args=['codex','--no-daemon','--ask-for-approval','never','--sandbox',mode,'--cd',str(candidate)]
        for value in configs:args.extend(['-c',value])
        args+=['debug','prompt-input','Permission inspection only; no task execution.']
        response=subprocess.run(args,cwd=candidate,capture_output=True,timeout=30)
        if response.returncode:
            raise Halt('effective_permissions_unavailable')
        data=json.loads(response.stdout)
        permissions=[c['text'] for item in data if item.get('role')=='developer' for c in item.get('content',[])
                     if c.get('type')=='input_text' and c.get('text','').startswith('<permissions instructions>')]
        if len(permissions)!=1 or 'Approval policy is currently never.' not in permissions[0] or f'`sandbox_mode` is `{mode}`' not in permissions[0]:
            raise Halt('effective_permissions_mismatch')
        if not readonly and f'The writable root is `{candidate}`.' not in permissions[0]:
            raise Halt('effective_writable_root_mismatch')
        argv=[sys.executable,'-B',str(controls.ROOT/'automation/team_probe.py'),'--candidate',str(candidate),'--outside',str(probe),'--mode',mode]
        response=subprocess.run(sandbox_command(candidate,argv,mode),cwd=candidate,capture_output=True,timeout=30)
        if response.returncode:
            raise Halt('sandbox')
        boundary=json.loads(response.stdout)
        if boundary.get('ok') is not True:
            raise Halt('sandbox')
        results.append({'stage':'review' if readonly else 'coding','approval_policy':'never','sandbox_mode':mode,
                        'cwd':str(candidate),'writable_roots':[] if readonly else [str(candidate)],
                        'effective_permissions':permissions[0],'boundary':boundary})
    evidence={'time':time.time(),'all_roles':['coordinator','interface','data','assistant_voice','quality'],
              'roles_share_model_command':True,'model_calls':0,'worker_network_access':False,'settings':results}
    atomic_json(team.path('effective-permissions.json'),evidence)
    return evidence
