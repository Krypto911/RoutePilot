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
"""Fixed offline Phase 2 gates. Candidate checks never use live credentials/providers."""
import argparse
import json
import re
import shutil
import sys
import time
import uuid
from runner import ROOT, local, atomic_json, diagnostic_text, stderr_context, stderr_failure
from team_checks import bounded, sandbox_command
from phase2 import config


def check_failure(name, code, stderr):
    reason = stderr_failure(stderr)
    # unittest emits tracebacks on expected assertion failures. Exit 1 plus its
    # structured summary establishes test rejection, not a crashed launcher.
    if (name == "backend_regressions" and code == 1 and reason == "stderr_error"
            and re.search(r"(?m)^FAILED \(.*(?:failures|errors)=\d+.*\)$", stderr)):
        return None
    return reason

def main():
    p=argparse.ArgumentParser();p.add_argument('--root',required=True);p.add_argument('--task',required=True)
    p.add_argument('--report',required=True);p.add_argument('--probe-only',action='store_true');a=p.parse_args()
    root=local(a.root);report=local(a.report)
    task=next(t for t in config()['tasks'] if t['id']==a.task)
    mode='workspace-write' if a.probe_only else 'read-only'
    commands=[('sandbox_boundary',[sys.executable,'-B',str(ROOT/'automation/team_probe.py'),'--candidate',str(root),'--outside',str(report.parent),'--mode',mode],root,mode)]
    if not a.probe_only:
        commands += [('preserved_app_contract',['node','automation/acceptance.mjs','RP-12'],root,'read-only'),
                     ('app_regressions',['node','--test','--test-concurrency=1',*[str(f.relative_to(root)) for f in sorted(root.glob('tests/*.test.mjs'))]],root,'read-only')]
        harness=report.parent/('offline-backend-'+uuid.uuid4().hex);harness.mkdir()
        for f in (root/'connected').glob('*.py'): shutil.copy2(f,harness/f.name)
        # Tests receive synthetic transports; even unexpected network calls are denied by sandbox.
        commands.append(('backend_regressions',[sys.executable,'-B','-m','unittest','discover','-p','test_*.py','-v'],harness,'workspace-write'))
    checks=[];passed=True
    if not a.probe_only:
        missing=[n for n in task['required_files'] if not (root/n).is_file() or (root/n).stat().st_size==0]
        checks.append({'check':'task_deliverables','passed':not missing,'missing':missing})
        passed=not missing
    for name,argv,cwd,sandbox in commands:
        code,out,err=bounded(sandbox_command(cwd,argv,sandbox),cwd,timeout=45)
        fatal=check_failure(name,code,err.decode(errors='replace'))
        if fatal:
            print(json.dumps({'type':'error','error':{'code':fatal,'message':fatal}}),flush=True);return 2
        ok=code==0
        if name=='sandbox_boundary':
            try:ok=ok and json.loads(out).get('ok') is True
            except ValueError:ok=False
            if not ok:
                print(json.dumps({'type':'error','error':{'code':'sandbox','message':'sandbox boundary failed'}}),flush=True);return 2
        row={'check':name,'exit_code':code,'passed':ok,'sandbox':sandbox}
        if not ok:
            # Synthetic test output only; retain useful test names plus redacted diagnostics.
            text=(out+err).decode(errors='replace')
            row['diagnostic']=diagnostic_text(text[-16000:])
            row['context']=stderr_context(text[-16000:])
            row['failed_tests']=[line[:250] for line in text.splitlines() if line.startswith(('not ok ','FAIL: test_','ERROR: test_'))][:30]
        checks.append(row);passed=passed and ok
    atomic_json(report,{'task':a.task,'time':time.time(),'passed':passed,'checks':checks,'network':False,'provider_calls':0})
    final={'outcome':'complete' if passed else 'retryable','checks':[{'id':'phase_two_checks','passed':passed}]}
    print(json.dumps({'type':'item.completed','item':{'type':'agent_message','text':json.dumps(final)}}))
    print(json.dumps({'type':'turn.completed','usage':{'input_tokens':0,'output_tokens':0}}));return 0

if __name__=='__main__':
    try:raise SystemExit(main())
    except (OSError,ValueError,TimeoutError,StopIteration):
        print(json.dumps({'type':'error','error':{'code':'check_failure','message':'offline check infrastructure failure'}}));raise SystemExit(2)
