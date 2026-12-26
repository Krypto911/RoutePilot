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
"""Separate, manually launched Phase 2. No old-session recovery or budget reset."""
import argparse
import copy
import json
import os
import pwd
import signal
import sys
import time
import uuid
from pathlib import Path
from runner import ROOT, Runner, Halt, atomic_json, read_json, digest, resources, validate_queue
from team import Team, inventory, sha, copy_files, ROLES, STAGE_GATES
from session_policy import utc

DIRECTORY = ROOT / '.automation/phase2'
CONFIG = ROOT / 'automation/phase2-config.json'
AUTH = ('User approved separate Phase 2: 12 hours from manual team launch, five roles, '
        'two simultaneous AI executions including coordinator/reviews, two coding attempts per task, '
        '$0 additional spending, no paid provider calls/purchases. Target iPhone 17 Pro Max iOS 26.6.2. '
        'Implement Hey Malik, live GPS, truck navigation foundations and background/locked-screen feasibility. '
        'Preserve Phase 1, checkpoint a3e3902 and private credentials. No automatic restart.')


def config():
    c = read_json(CONFIG)
    if (c['phase'] != 'phase2' or c['session_seconds'] != 43200 or c['max_concurrency'] != 2
            or c['coding_attempts'] != 2 or c['spending_usd'] != 0 or c['provider_calls'] is not False
            or c['task_seconds'] != 3600 or c['attempt_seconds'] != 1500):
        raise Halt('phase2_policy_invalid')
    seen = set()
    for t in c['tasks']:
        if t['id'] != f'P2-{len(seen)+1:02d}' or t['owner'] not in ROLES or not set(t['depends_on']) <= seen:
            raise Halt('phase2_board_invalid')
        if not t['files'] or not set(t['required_files']) <= set(t['files']):
            raise Halt('phase2_ownership_invalid')
        for n in t['files']:
            if not (n.startswith(('app/', 'tests/', 'connected/')) or n.startswith('PHASE2_')) or '..' in n or '*' in n:
                raise Halt('phase2_ownership_invalid')
        seen.add(t['id'])
    if len(seen) != 8:
        raise Halt('phase2_board_invalid')
    return c


def queue_for(c):
    return {'version': 1, 'phase': 'phase2', 'authorization': {
        'implementation': True, 'unattended': True, 'bounded_time_usage_accepted': True,
        'reference': AUTH, 'decisions': {
            'stack_and_dependencies': 'Existing dependency-free stack; installed tools only.',
            'design': 'Preserve approved logo/navy-blue-white theme; accessible mobile states.',
            'storage_and_deletion': 'Preserve stored data; synthetic fixtures; memory-only live coordinates.',
            'region_units_truck_profile': 'Confirmed actual profile; no car fallback or compliance claim.'}},
        'limits': {'session_seconds': 43200, 'task_seconds': 3600, 'attempt_seconds': 1500, 'token_limit': None},
        'tasks': [dict(t, acceptance=['phase_two_checks'], budget_seconds=3600) for t in c['tasks']]}


class Phase2Team(Team):
    coding_local_failures = ("task_timeout", "attempt_timeout", "repeated_failure")

    def __init__(self, directory=None, resource_probe=resources):
        super().__init__(directory or DIRECTORY, resource_probe)
        self.write_human = False

    def validate_task_queue(self, queue):
        if queue != queue_for(config()):
            raise Halt('phase2_queue_changed')
        # Reuse structural validation without broadening legacy authorization.
        legacy = copy.deepcopy(queue)
        legacy['limits']['session_seconds'] = 28800
        for t in legacy['tasks']:
            t['id'] = t['id'].replace('P2-', 'RP-')
            t['depends_on'] = [v.replace('P2-', 'RP-') for v in t['depends_on']]
        validate_queue(legacy)
        return queue

    def source_inventory(self, root):
        result = inventory(root)
        for p in [*root.glob('connected/*.py'), *root.glob('PHASE2_*.md')]:
            if p.is_symlink() or p.stat().st_size > 1048576:
                raise Halt('invalid_phase2_source')
            result[str(p.relative_to(root))] = sha(p)
        for n in ('automation/phase2-config.json', 'automation/phase2-result.schema.json'):
            if (root/n).exists():
                result[n] = sha(root/n)
        return result

    def instruction_digest(self):
        return digest([super().instruction_digest(), sha(CONFIG), sha(ROOT/'automation/phase2-result.schema.json'), sha(ROOT/'PHASE2_BRIEF.md')])

    def report(self):
        s = self.state
        self.path('report.md').write_text(
            '# RoutePilot Phase 2\n\n' + json.dumps({k: s.get(k) for k in
            ('status','phase','reason','session_id','started_at','deadline','completed','attempts','tokens','active_executions')}, indent=2) + '\n')

    def human_report(self):
        self.report()

    def project_progress(self):
        pass  # Phase 1 human reports remain historical and untouched.

    def consume(self, raw, result, task):
        # Preserve global sandbox/approval stops; never reinterpret errno30 as retryable.
        try:
            event = json.loads(raw)
            item = event.get('item', {})
            if event.get('type') == 'item.completed' and item.get('type') == 'agent_message':
                report = json.loads(item.get('text',''))
                if isinstance(report, dict) and 'outcome' in report:
                    self.current_report = report
                    reason = report.get('blocker',{}).get('category')
                    if reason in ('approval','authentication','usage_limit','sandbox','resources'):
                        raise Halt('approval_required' if reason == 'approval' else reason)
        except (ValueError, TypeError, AttributeError):
            pass
        return Runner.consume(self, raw, result, task)

    def failure_signature(self, task, checks):
        return digest([self.state["session_id"], task["id"], self.state.get("phase"), [c["id"] for c in checks if not c["passed"]]])

    def guards(self, queue, preflight=False):
        Runner.guards(self, queue, preflight)
        auth = read_json(self.path('authorization.json'))
        if digest(auth) != self.state['authorization_digest'] or self.state['session_id'] != auth['session_id']:
            raise Halt('authorization_changed')
        if self.state.get('deadline') != self.state.get('started_at', 0) + 43200:
            raise Halt('phase2_clock_changed')
        if self.state.get('configured_concurrency') != 2:
            raise Halt('capacity_policy_changed')
        # Phase 1 stop records are historical. New project-wide stops remain binding.
        if (ROOT/'.automation/STOP').exists():
            raise Halt('stopped')
        row = self.state['board'].get(self.state.get('active_task'))
        if row and time.time() >= row['deadline']:
            raise Halt('task_timeout')

    def model_command(self, cwd, readonly):
        cmd = super().model_command(cwd, readonly)
        cmd[cmd.index('--output-schema')+1] = str(ROOT/'automation/phase2-result.schema.json')
        return cmd

    def task_prompt(self, queue, task, row, role, stage, directory):
        data = {'authorization': AUTH, 'device': config()['device'], 'session_id': self.state['session_id'],
                'session_deadline_utc': utc(self.state['deadline']), 'task_deadline': row['deadline'],
                'role': role, 'stage': stage, 'task': task, 'assigned_files': row['files'],
                'attempts_consumed': self.state['attempts'][row['id']],
                'remaining_task_seconds': max(0,row['budget_seconds']-self.state['task_elapsed'][row['id']]),
                'required_report_checks': task['acceptance'] if stage == 'coding' else [STAGE_GATES[stage]],
                'diff_sha256': row.get('diff_sha256',''), 'previous_review': row.get('review_findings',[])}
        return ('Read PHASE2_BRIEF.md and PHASE2_CONTRACTS.md if present. Phase 1 dates/scope in AGENTS.md and TEAM_BRIEF.md are historical; this explicit Phase 2 assignment controls. '
                'Work only in this isolated checkout, assigned files only; no delegation, background processes, installs, external/provider calls, credentials, purchases or service changes. '
                'Use existing ChatGPT authentication only, never API billing. All test inputs synthetic. Preserve original tests, artwork and features. '
                'No network is available. Do not access main workspace, .automation, .codex or private credentials. '
                'Run node --test --test-concurrency=1 tests/*.test.mjs and offline Python tests as appropriate. '
                'For coding return decision ready or reject and actual changed_files. For intake inspect scope and return ready or reject. '
                'Peer/integration review is read-only: inspect review.diff, before/, candidate/ and independent-checks.json; approve only actual sound changes. Never approve own work. '
                'Final JSON must match schema and exact required_report_checks, role, task_id, stage and supplied diff_sha256. '
                'Report ownership blockers; stop for genuine auth, usage, permission, sandbox and resource failures. '
                'Do not claim iPhone, background, locked-screen or live navigation tested from mocks.\n' + json.dumps(data))

    def check_candidate(self, queue, task, row, directory, root, phase, check_factory=None):
        if check_factory is None:
            def check_factory(t, r, candidate, report):
                return [sys.executable, '-B', str(ROOT/'automation/phase2_checks.py'),
                        '--root', str(candidate), '--task', r['id'], '--report', str(report),
                        *(['--probe-only'] if phase == 'sandbox_probe' else [])]
        return super().check_candidate(queue, task, row, directory, root, phase, check_factory)

    def status(self):
        s = Runner.status(self)
        deadline = s.get('deadline')
        live = s.get('liveness') == 'active_lock_and_recent_heartbeat'
        s.update(deadline_utc=utc(deadline) if deadline else 'not started — 12 hours from manual launch',
                 remaining_seconds=max(0,int(deadline-time.time())) if deadline else None,
                 team_running=live, active_worker_count=len(s.get('active_executions',[])) if live else 0,
                 paid_provider_calls_allowed=False, spending_usd=0)
        return s

    def preflight_locked(self, permissions=True):
        self.state = read_json(self.path('state.json'))
        queue = self.validate_task_queue(read_json(self.path('queue.json')))
        if self.state['status'] != 'prepared' or self.state['deadline'] is not None or any(self.path(n).exists() for n in ('STOP','launch.json')):
            raise Halt('phase2_existing_session_review_required')
        if self.state['instructions_digest'] != self.instruction_digest() or digest(queue) != self.state['queue_digest']:
            raise Halt('phase2_prepared_controls_changed')
        if digest(read_json(self.path('authorization.json'))) != self.state['authorization_digest']:
            raise Halt('authorization_changed')
        if self.source_inventory(ROOT) != read_json(self.path('baseline.json')):
            raise Halt('phase2_prepared_source_changed')
        if (ROOT/'.automation/STOP').exists():
            raise Halt('stopped')
        previous = read_json(ROOT/'.automation/recovery-session/team/state.json')
        if previous['status'] != 'complete' or previous.get('active_executions') or previous.get('child_pid'):
            raise Halt('phase1_reconciliation_required')
        self.authorize(queue)
        ram, swap, disk = self.probe()
        if ram < 2048 or disk < 1024 or os.cpu_count() < 2:
            raise Halt('resources')
        if permissions:
            from team_permissions import verify_worker_permissions
            verify_worker_permissions(self)
        return {'status':'ready_for_manual_launch', 'team_running':False, 'deadline_utc':'12 hours from manual launch',
                'configured_concurrency':2, 'coding_attempts':2, 'provider_calls':False,
                'resources':{'available_mib':ram,'swap_used_mib':swap,'disk_free_mib':disk,'cpus':os.cpu_count()},
                'ready_tasks':self.ready_batch(queue)}

    def anchor_launch(self):
        # Called under project lock after successful preflight, immediately before detach.
        if self.state['deadline'] is not None or self.path('launch.json').exists() or self.path('STOP').exists():
            raise Halt('phase2_existing_session_review_required')
        now = time.time()
        receipt = {'status':'launching','session_id':self.state['session_id'],'requested_at':now,'deadline':now+43200,'phase':'phase2'}
        with self.path('launch.json').open('x') as stream:
            json.dump(receipt,stream); stream.flush(); os.fsync(stream.fileno())
        self.state.update(started_at=now,deadline=now+43200,swap_baseline=self.probe()[1])
        for row in self.state['board'].values(): row['deadline']=self.state['deadline']
        self.checkpoint('manual_launch_clock_started')


def prepare(team):
    with team.lock():
        if any(team.path(n).exists() for n in ('state.json','launch.json','STOP','authorization.json')):
            raise Halt('phase2_already_prepared')
        c=config(); queue=queue_for(c)
        previous=read_json(ROOT/'.automation/recovery-session/team/state.json')
        if previous['status']!='complete' or previous.get('active_executions') or previous.get('child_pid'):
            raise Halt('phase1_reconciliation_required')
        import subprocess
        head=subprocess.run(['git','rev-parse','a3e3902^{commit}'],cwd=ROOT,capture_output=True,text=True,check=True).stdout.strip()
        if head != c['baseline']: raise Halt('baseline_checkpoint_mismatch')
        session='phase2-'+uuid.uuid4().hex
        auth={'reference':AUTH,'session_id':session,'duration_seconds':43200,'max_concurrency':2,
              'coding_attempts':2,'spending_usd':0,'provider_calls':False,'manual_launch_required':True}
        originals=team.source_inventory(ROOT)
        copy_files(ROOT,team.path('preserved-source'),originals)
        atomic_json(team.path('baseline.json'),originals)
        atomic_json(team.path('queue.json'),queue);atomic_json(team.path('authorization.json'),auth)
        team.state={'session_id':session,'status':'prepared','phase':'prepared','reason':None,'started_at':None,'deadline':None,
                    'configured_concurrency':2,'active_task':None,'active_role':None,'active_executions':[],
                    'child_pid':None,'supervisor_pid':None,'completed':[],'verification':{},'tokens':0,'failures':{},
                    'attempts':{t['id']:0 for t in c['tasks']},'task_elapsed':{t['id']:0 for t in c['tasks']},
                    'swap_baseline':team.probe()[1], 'queue_digest':digest(queue),'authorization_digest':digest(auth),
                    'instructions_digest':team.instruction_digest(),'phase1_state_sha256':sha(ROOT/'.automation/recovery-session/team/state.json'),
                    'baseline_commit':head,'board':{}}
        for t in c['tasks']:
            team.state['board'][t['id']]={'id':t['id'],'title':t['title'],'owner':t['owner'],'dependencies':t['depends_on'],
                'files':t['files'],'deadline':None,'budget_seconds':3600,'attempt_budget':2,'attempt_seconds':1500,
                'status':'pending','changed_files':[],'check_results':[],'review_outcome':None,'blocker':None,
                'priority': 0 if t['id'] in ('P2-01','P2-03','P2-04') else 1}
        team.checkpoint('phase2_prepared_no_clock_started')
        return team.status()


def launch(team):
    if pwd.getpwuid(os.getuid()).pw_name != 'routepilot': raise Halt('must_run_as_routepilot')
    with team.lock():
        team.preflight_locked()
        team.anchor_launch()
    from launch import detach_supervisor
    return detach_supervisor(team,[sys.executable,'-B',str(ROOT/'automation/phase2.py'),'run'])


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command',choices=('prepare','preflight','launch','run','status','stop','recover'))
    args=parser.parse_args(); team=Phase2Team()
    def stopped(_signum,_frame): team.stop_signal=True
    signal.signal(signal.SIGTERM,stopped);signal.signal(signal.SIGINT,stopped)
    try:
        if args.command=='prepare': result=prepare(team)
        elif args.command=='preflight':
            with team.lock(): result=team.preflight_locked()
        elif args.command=='launch': result=launch(team)
        elif args.command=='run': return team.run_parallel()
        elif args.command=='recover':
            # Inspection/reconciliation only. Never rearm, reset budgets or restart.
            Runner.recover(team); result={'status':'review_required','automatic_resume':False,'session':team.status()}
        else: result=getattr(team,args.command)()
        print(json.dumps(result,indent=2));return 0
    except (Halt,OSError,ValueError,KeyError) as exc:
        print(json.dumps({'status':'blocked','reason':exc.reason if isinstance(exc,Halt) else type(exc).__name__,'team_running':False}));return 2

if __name__=='__main__': raise SystemExit(main())
