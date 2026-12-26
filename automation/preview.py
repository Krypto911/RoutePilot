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
"""Loopback-only RoutePilot app and allowlisted, sanitized development status."""
import argparse
from datetime import datetime, timezone
import fcntl
import hashlib
from http.server import HTTPServer, BaseHTTPRequestHandler
import json
import math
import os
from pathlib import Path
import signal
import socket
import time
from urllib.parse import unquote, urlsplit
from urllib.request import urlopen, Request
from urllib.error import HTTPError
import uuid

ROOT = Path(__file__).resolve().parents[1]
SESSION = ROOT / '.automation/recovery-session'
RUNTIME = ROOT / '.automation/preview'
from session_policy import deadline as configured_deadline
DEADLINE = configured_deadline()
NAMES = ['Application foundation', 'Dashboard', 'Trip management and persistence',
         'Location and routing', 'Facility discovery', 'Manual HOS clocks',
         'Local assistant', 'Optional browser voice', 'Synthetic document import',
         'Settings and privacy', 'Quality and security review', 'Delivery and handoff']
OWNERS = ['Interface', 'Interface', 'Data', 'Assistant and voice', 'Interface', 'Interface',
          'Assistant and voice', 'Assistant and voice', 'Data', 'Interface', 'Quality', 'Coordinator']
ROLE_LABELS = {'interface': 'Interface', 'data': 'Data', 'assistant_voice': 'Assistant and voice',
               'quality': 'Quality', 'coordinator': 'Coordinator'}
BLOCKERS = {'approval_required': 'An approval stop was recorded; its original operation is unknown.',
            'sandbox': 'A sandbox restriction stopped the operation.',
            'authentication': 'Account authentication stopped the operation.',
            'usage_limit': 'The existing service usage limit stopped the operation.',
            'resources': 'The resource safety limit stopped the operation.',
            'retry_limit': 'The existing attempt budget is exhausted.',
            'session_timeout': 'The fixed session deadline expired.',
            'task_timeout': 'The task time budget expired.',
            'attempt_timeout': 'The attempt time budget expired.',
            'stopped': 'A stop was requested.', 'interrupted': 'Execution was interrupted; review is required.',
            'agent_exit': 'The worker exited unexpectedly; partial changes need review.',
            'role_report_blocked': 'The assigned role reported a blocker.',
            'file_ownership_violation': 'An edit exceeded the assigned file ownership.',
            'integration_checks_failed': 'Integration checks failed; preserved changes need review.'}


def stamp(value):
    return datetime.fromtimestamp(value, timezone.utc).isoformat().replace('+00:00', 'Z')


def read(path):
    try:
        if not path.resolve().is_relative_to(ROOT) or any(p.is_symlink() for p in (path,*path.parents)) or path.stat().st_size > 262144:
            return None
        value = json.loads(path.read_text())
        return value if isinstance(value, dict) else None
    except (OSError, ValueError):
        return None


def mapping(value):
    return value if isinstance(value,dict) else {}


def timestamp(value, fallback=None):
    return value if type(value) in (int,float) and math.isfinite(value) and 0<value<4102444800 else fallback


def lock_held(path):
    try:
        with path.open('a+') as stream:
            try:
                fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
                return False
            except BlockingIOError:
                return True
    except OSError:
        return None


def verification(key):
    evidence = []
    for folder in (SESSION/'verification', ROOT/'.automation/verification'):
        if not folder.exists():
            continue
        paths = sorted(folder.glob(key+'-*.json'), key=lambda p:p.stat().st_mtime, reverse=True)[:32]
        for path in paths:
            item = read(path)
            if item and item.get('task') == key and item.get('passed') is True:
                assertions = 0
                for check in item.get('evidence', []) if isinstance(item.get('evidence'),list) else []:
                    if isinstance(check, dict):
                        count = mapping(check.get('summary')).get('assertions', 0)
                        if type(count) is int and 0<=count<=100000:
                            assertions += count
                evidence.append({'at': timestamp(item.get('finished_at')), 'assertions': assertions,
                                 'source': 'manual independent check' if item.get('session_id') == 'manual' else 'supervisor independent check'})
    return max(evidence, key=lambda e:e['at'] or 0) if evidence else None


def summary(now=None):
    now = now or time.time()
    historical = read(SESSION/'state.json') or {}
    current = read(SESSION/'team/state.json')
    is_team = current is not None
    state = current or historical
    held = lock_held(ROOT/'.automation/runner.lock')
    heartbeat = timestamp(state.get('updated_at'))
    age = max(0, now-heartbeat) if type(heartbeat) in (int,float) else None
    recent = age is not None and age < 15
    recorded = state.get('status')
    if held is False:
        activity = 'not_running'; active = 0
    elif held is True and recorded == 'running' and recent:
        activity = 'active'; active = len(state.get('active_executions', [])) or (1 if state.get('child_pid') and (not is_team or state.get('active_role')) else 0)
    else:
        activity = 'unknown'; active = None
    board = state.get('board', {})
    completed = state.get('completed', []) if isinstance(state.get('completed'),list) else []
    tasks = []
    for index, name in enumerate(NAMES):
        key = f'RP-{index+1:02d}'
        row = mapping(board.get(key)) if isinstance(board, dict) else {}
        status = row.get('status')
        accepted = key in completed and mapping(state.get('verification')).get(key) == 'passed'
        proof = verification(key)
        latest = 'No execution result recorded.'
        blocker = None
        if accepted:
            visible = 'verified_complete'
            latest = 'Accepted after independent verification.'
            if proof:
                latest += f" Latest recorded check: {proof['assertions']} assertions passed."
        elif status == 'review':
            visible = 'awaiting_review'; latest = 'Candidate submitted; not accepted.'
        elif status in ('assigned','running'):
            visible = 'in_progress'; latest = 'Assignment recorded; live activity is shown separately.'
        elif status in ('blocked','expired') or (not is_team and key == historical.get('active_task') and str(recorded).startswith('blocked')):
            visible = 'blocked'; latest = 'Stopped without acceptance.'
            reason = row.get('blocker') or state.get('reason')
            blocker = BLOCKERS.get(reason, 'A recorded stop needs review. No raw diagnostic is exposed here.') if isinstance(reason,str) else 'A recorded stop needs review.'
        else:
            visible = 'not_started'
        if visible not in ('verified_complete','blocked') and now >= DEADLINE:
            visible = 'blocked'; blocker = BLOCKERS['session_timeout']
        result = row.get('review_outcome')
        if result == 'rejected':
            latest = 'Peer review rejected the candidate; not accepted.'
        elif result == 'approved' and not accepted:
            latest = 'Peer review approved; integration acceptance is still pending.'
        attempts = mapping(state.get('attempts')).get(key,0)
        owner = row.get('owner')
        tasks.append({'id':key,'name':name,'state':visible,
                      'assigned_agent':ROLE_LABELS.get(owner,OWNERS[index]) if isinstance(owner,str) else OWNERS[index],
                      'assignment_basis':'durable team board' if is_team else 'planned role; no team assignment yet',
                      'attempts':attempts if type(attempts) is int and 0<=attempts<=2 else None,
                      'latest_result':latest,'blocker':blocker,
                      'historical_note':'Attempt 1 stopped on an unrecoverable approval event; cause remains unknown.' if key=='RP-03' else None,
                      'verification':proof,
                      'task_deadline':stamp(min(DEADLINE,timestamp(row.get('deadline'),DEADLINE)))})
    accepted_ids = {t['id'] for t in tasks if t['state']=='verified_complete'}
    feature_map = [('RP-01','Navigation and responsive shell','#dashboard','Open seven screens; layout remains a design proposal.'),
                   ('RP-02','Dashboard and fictional trip','#dashboard','Choose Load Demo; inspect the fictional trip and notes. Reload starts empty until persistence is accepted.'),
                   ('RP-03','Trip editing and storage','#trip','Create, select and edit fictional trips after acceptance.'),
                   ('RP-04','Opt-in location and routing boundary','#trip','Browser location only; verified truck routing remains unavailable.'),
                   ('RP-05','Fictional facilities','#nearby-stops','Demo facilities only; no current prices or live parking.'),
                   ('RP-06','Manual HOS inputs','#hos','Planning inputs only, never ELD/compliance records.'),
                   ('RP-07','Local text assistant','#assistant','Limited local commands, not connected AI.'),
                   ('RP-08','Optional browser speech','#assistant','Consent-based browser capability; native background/wake-word support remains unavailable.'),
                   ('RP-09','Synthetic document review','#documents','Synthetic text/JSON only; PDF/image OCR unavailable.'),
                   ('RP-10','Settings and scoped deletion','#settings','Synthetic localStorage is not authentication or a backup.')]
    return {'generated_at':stamp(now),'server_time':now,'deadline':stamp(DEADLINE),'deadline_epoch':DEADLINE,
            'remaining_seconds':max(0,int(DEADLINE-now)), 'source':'team continuation records' if is_team else 'historical recovery-session records',
            'records_available':bool(state),'recorded_at':stamp(heartbeat) if age is not None else None,
            'recorded_status':recorded if recorded in ('prepared','running','complete','blocked_approval','blocked_failure','blocked_limit','interrupted') else 'unknown',
            'activity':{'supervisor':activity,'active_model_calls':active,
                        'active_role':ROLE_LABELS.get(state.get('active_role')) if activity=='active' and isinstance(state.get('active_role'),str) else None,
                        'last_heartbeat':stamp(heartbeat) if age is not None else None,
                        'heartbeat_age_seconds':int(age) if age is not None else None,
                        'heartbeat_stale':recorded=='running' and not recent,
                        'configured_concurrency':state.get('configured_concurrency',1),
                        'workers':[{'task':w.get('task'),'role':ROLE_LABELS.get(w.get('role'),'Unknown'),
                                    'phase':w.get('phase'),'last_heartbeat':stamp(w.get('updated_at',now))}
                                   for w in state.get('active_executions',[]) if activity=='active']},
            'tasks':tasks,
            'features':[{'name':name,'url':'/'+url,'verified':key in accepted_ids,'detail':detail} for key,name,url,detail in feature_map],
            'limitations':['Synthetic private prototype and design proposal.',
                          'No verified truck routing, live fuel/parking, connected AI, native background voice or wake-word support.',
                          'Browser/device and visual accessibility behavior has not been manually verified.',
                          'Historical acceptance does not prove a worker is currently running.'],
            'refresh_seconds':5}


class Server(HTTPServer):
    allow_reuse_address = True
    def get_request(self):
        sock, address = super().get_request()
        sock.settimeout(5)
        return sock,address


class Handler(BaseHTTPRequestHandler):
    server_version = 'RoutePilotPrivatePreview'
    def log_message(self, *_):
        pass  # Never log requested URLs, document data, or browser headers.

    def send(self, code, data, kind):
        self.send_response(code)
        self.send_header('Content-Type',kind)
        self.send_header('Content-Length',str(len(data)))
        self.send_header('Cache-Control','no-store')
        self.send_header('X-Content-Type-Options','nosniff')
        self.send_header('Referrer-Policy','no-referrer')
        self.send_header('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'")
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(data)

    def do_HEAD(self):self.do_GET()
    def do_GET(self):
        port = self.server.server_address[1]
        if self.headers.get('Host') not in (f'127.0.0.1:{port}',f'localhost:{port}'):
            return self.send(403,b'Loopback host required.','text/plain; charset=utf-8')
        path = unquote(urlsplit(self.path).path)
        if any(part in ('.','..') for part in path.split('/')) or '\\' in path or '\x00' in path:
            return self.send(404,b'Not found.','text/plain; charset=utf-8')
        if path == '/_dev/status.json':
            return self.send(200,json.dumps(summary()).encode(),'application/json; charset=utf-8')
        if path == '/healthz':
            health={'service':'routepilot-private-preview','bind':'127.0.0.1','port':port,
                    'instance':self.server.instance,'deadline':stamp(DEADLINE)}
            return self.send(200,json.dumps(health).encode(),'application/json; charset=utf-8')
        dev = {'/_dev/status':('index.html','text/html'), '/_dev/status.mjs':('status.mjs','text/javascript'),
               '/_dev/status.css':('status.css','text/css')}
        if path in dev:
            name,kind=dev[path];target=ROOT/'automation/dev-status'/name;base=ROOT/'automation/dev-status'
        else:
            base=ROOT/'app';target=base/('index.html' if path=='/' else path.lstrip('/'))
            types={'.html':'text/html','.css':'text/css','.mjs':'text/javascript','.js':'text/javascript',
                   '.json':'application/json','.txt':'text/plain','.png':'image/png'}
            kind=types.get(target.suffix)
            if not kind:
                return self.send(404,b'Not found.','text/plain; charset=utf-8')
        try:
            if not target.resolve().is_relative_to(base.resolve()) or any(p.is_symlink() for p in (target,*target.parents)) or not target.is_file() or target.stat().st_size>1048576:
                raise OSError()
            return self.send(200,target.read_bytes(),kind+('' if kind=='image/png' else '; charset=utf-8'))
        except OSError:
            return self.send(404,b'Not found.','text/plain; charset=utf-8')


def save_runtime(value):
    path=RUNTIME/'state.json';temporary=RUNTIME/'state.json.tmp'
    temporary.write_text(json.dumps(value,indent=2)+'\n');os.replace(temporary,path)


def serve(port, restart=False):
    if not 1024<=port<=65535:
        raise ValueError('Use a nonprivileged port.')
    RUNTIME.mkdir(mode=0o700,parents=True,exist_ok=True)
    with (RUNTIME/'preview.lock').open('a+') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        if time.time()>=DEADLINE:
            raise ValueError('Session deadline expired; no preview started.')
        if (RUNTIME/'STOP').exists():
            if not restart:
                raise ValueError('Preview stop latch exists; review it before restarting.')
            # Explicit preview restart only, after proving no old server holds
            # its lock. Team stop latches and the deadline are never changed.
            os.replace(RUNTIME/'STOP',RUNTIME/('STOP-archived-'+uuid.uuid4().hex))
        server=Server(('127.0.0.1',port),Handler)
        server.timeout=.5;server.instance=uuid.uuid4().hex
        stopping=False
        def stop(*_):
            nonlocal stopping
            stopping=True
        signal.signal(signal.SIGTERM,stop);signal.signal(signal.SIGINT,stop)
        state={'status':'running','pid':os.getpid(),'bind':'127.0.0.1','port':port,
               'instance':server.instance,'started_at':time.time(),'deadline':DEADLINE}
        print(json.dumps({'status':'listening','url':f'http://127.0.0.1:{port}/','instance':server.instance}),flush=True)
        try:
            while not stopping and time.time()<DEADLINE and not (RUNTIME/'STOP').exists():
                state['heartbeat']=time.time();save_runtime(state)
                server.handle_request()
        finally:
            server.server_close();state.update(status='stopped',stopped_at=time.time());save_runtime(state)


def verify_http(port):
    rows=[];health=None;status=None
    for path,expected in (('/',200),('/app.mjs',200),('/_dev/status',200),
                          ('/_dev/status.mjs',200),('/_dev/status.css',200),
                          ('/_dev/status.json',200),('/healthz',200),
                          ('/.automation/recovery-session/state.json',404),('/automation/runner.py',404),
                          ('/%2e%2e/AGENTS.md',404)):
        try:
            with urlopen(f'http://127.0.0.1:{port}{path}',timeout=3) as response:
                code=response.status;body=response.read(1048577)
        except HTTPError as error:
            code=error.code;body=b''
        if code!=expected:
            raise ValueError('Unexpected HTTP response.')
        rows.append({'path':path,'status':code})
        if path=='/healthz':health=json.loads(body)
        if path=='/_dev/status.json':status=json.loads(body)
    if health.get('service')!='routepilot-private-preview' or health.get('bind')!='127.0.0.1' or len(status.get('tasks',[]))!=12:
        raise ValueError('Unexpected preview identity or status data.')
    result={'verified_at':stamp(time.time()),'bind':'127.0.0.1','port':port,
            'instance':health['instance'],'responses':rows,'task_count':12,
            'active_model_calls':status['activity']['active_model_calls']}
    RUNTIME.mkdir(parents=True,exist_ok=True)
    (RUNTIME/'http-verification.json').write_text(json.dumps(result,indent=2)+'\n')
    return result


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command',choices=('serve','status','stop','summary','verify'))
    parser.add_argument('--port',type=int,default=8765)
    parser.add_argument('--restart',action='store_true',help='Rearm only a stopped preview, preserving its old stop record')
    args=parser.parse_args()
    if args.command=='serve':
        serve(args.port,args.restart)
    elif args.command=='verify':
        print(json.dumps(verify_http(args.port),indent=2))
    elif args.command=='summary':
        print(json.dumps(summary(),indent=2))
    elif args.command=='stop':
        RUNTIME.mkdir(parents=True,exist_ok=True);(RUNTIME/'STOP').write_text('User requested preview stop.\n')
        print(json.dumps({'status':'stop_requested'}))
    else:
        state=read(RUNTIME/'state.json') or {'status':'not_started'}
        held=lock_held(RUNTIME/'preview.lock') if RUNTIME.exists() else False
        state.update(lock_held=held,liveness='lock_held' if held else 'not_running')
        print(json.dumps(state,indent=2))


if __name__=='__main__':
    try:main()
    except (OSError,ValueError) as error:
        print(json.dumps({'status':'not_started','category':type(error).__name__,
                          'detail':'Loopback bind or runtime access failed; existing listeners were not changed.'}),flush=True)
        raise SystemExit(2)
