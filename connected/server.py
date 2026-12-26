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
"""Private foreground test server. Bind loopback only; no daemon or paid startup call."""
import argparse
import fcntl
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import mimetypes
import os
from pathlib import Path
import secrets
import tempfile
import threading
import time
from urllib.parse import urlsplit, unquote
from providers import Maps, ProviderError, VOICES, MODEL, voice_audio

ROOT = Path(__file__).resolve().parents[1]
DIRECTORY = ROOT / '.automation/connected-service'
LIMIT = 10_000_000  # micro-USD; absolute combined authorized test budget
RESERVATION = 1_000_000
MAP_LIMIT = 150


def atomic_json(path, value):
    fd, temporary = tempfile.mkstemp(dir=path.parent, prefix='connected-')
    try:
        with os.fdopen(fd, 'w') as stream:
            json.dump(value, stream); stream.flush(); os.fsync(stream.fileno())
        os.chmod(temporary, 0o600); os.replace(temporary, path)
    finally:
        if os.path.exists(temporary): os.unlink(temporary)


def private_json(path):
    if path.is_symlink() or not path.is_file() or path.stat().st_mode & 0o077:
        raise ProviderError('Private configuration or usage file is missing or has unsafe permissions.')
    value = json.loads(path.read_text())
    if not isinstance(value, dict): raise ProviderError('Invalid private configuration.')
    return value


class Ledger:
    def __init__(self, path):
        self.path = path
        self.read()

    def read(self):
        data = private_json(self.path)
        if data.get('limit') != LIMIT or data.get('version') != 1:
            raise ProviderError('The original $10 test ledger is invalid. Do not reset it.')
        if type(data.get('charged')) is not int or not 0 <= data['charged'] <= LIMIT:
            raise ProviderError('Invalid spending counter.')
        if type(data.get('maps')) is not int or not 0 <= data['maps'] <= MAP_LIMIT:
            raise ProviderError('Invalid mapping counter.')
        if type(data.get('blocked')) is not bool:
            raise ProviderError('Invalid usage-review marker.')
        return data

    def reserve(self):
        data = self.read()
        if data['blocked']: raise ProviderError('A previous voice request needs usage review before more paid requests.')
        if data['charged'] + RESERVATION > LIMIT:
            raise ProviderError('The $10 test allowance cannot cover another reserved voice request.')
        # Mark unknown in-flight usage before any request. A crash cannot replenish it.
        data['charged'] += RESERVATION; data['blocked'] = True
        atomic_json(self.path, data)

    def settle(self, upper_cost):
        data = self.read()
        if not data['blocked'] or type(upper_cost) is not int or not 0 <= upper_cost <= RESERVATION:
            raise ProviderError('Voice usage needs review; paid requests remain stopped.')
        data['charged'] -= RESERVATION - upper_cost; data['blocked'] = False
        atomic_json(self.path, data)

    def map_call(self):
        data = self.read()
        if data['maps'] >= MAP_LIMIT: raise ProviderError('The 150-request mapping test allowance has been reached.')
        data['maps'] += 1; atomic_json(self.path, data)

    def status(self):
        data = self.read()
        return {'test_limit_usd': 10, 'accounted_upper_usd': data['charged'] / 1_000_000, 'remaining_usd': (LIMIT - data['charged']) / 1_000_000, 'voice_review_required': data['blocked'], 'mapping_requests': data['maps'], 'mapping_request_limit': MAP_LIMIT}


class Service:
    def __init__(self, config, ledger, maps=None, speaker=voice_audio):
        self.config, self.ledger = config, ledger
        self.maps = maps or Maps(config['tomtom_key'], ledger.map_call)
        self.speaker = speaker
        self.lock = threading.Lock()

    def ready(self):
        return self.config.get('tomtom_free_dedicated') is True and time.time() <= self.config.get('expires_at', 0)

    def execute(self, data):
        if not self.lock.acquire(blocking=False): raise ProviderError('A lookup is already running. Wait for its result.')
        try:
            if self.config.get('tomtom_free_dedicated') is not True:
                raise ProviderError('A dedicated, no-card TomTom free account must be configured first.')
            if time.time() > self.config.get('expires_at', 0):
                raise ProviderError('The seven-day provider test window has ended. Review usage before continuing.')
            if data.get('consent') is not True: raise ProviderError('Consent to connected processing is required.')
            if data.get('voice', 'cedar') not in VOICES or type(data.get('speak', False)) is not bool:
                raise ProviderError('Choose a supported voice and speech preference.')
            kind = data.get('kind')
            if kind == 'route':
                result = self.maps.route(data)
            elif kind == 'location':
                result = self.maps.locate(data.get('location'))
            elif kind == 'preview':
                result = {'reply': 'Hello. I can read your location and driving-distance results in miles. This is an AI-generated voice.'}
            elif kind == 'say':
                reply = data.get('text')
                if not isinstance(reply, str) or not reply.strip() or len(reply.encode()) > 3500:
                    raise ProviderError('The requested spoken reply is too long or empty.')
                result = {'reply': reply}
            else:
                raise ProviderError('Unsupported connected action.')
            if data.get('speak'):
                try:
                    self.ledger.reserve()
                    encoded, upper_cost = self.speaker(self.config['openai_key'], result['reply'], data.get('voice', 'cedar'))
                    self.ledger.settle(upper_cost)
                    result.update(audio=encoded, mime='audio/wav', voice=data.get('voice', 'cedar'))
                except ProviderError as error:
                    # Preserve the actual route/text even if audio fails. Never retry paid calls.
                    result['voice_error'] = str(error)
            result['budget'] = self.ledger.status()
            return result
        finally:
            self.lock.release()


class Handler(BaseHTTPRequestHandler):
    server_version = 'RoutePilotPrivate/1'
    def log_message(self, *args): pass  # no query/address/credential access logs
    def setup(self):
        super().setup(); self.connection.settimeout(10)

    def allowed(self):
        host = self.headers.get('Host', '')
        if host not in ('127.0.0.1:8080', 'localhost:8080', '127.0.0.1:8081', 'localhost:8081'):
            return False
        origin = self.headers.get('Origin')
        return origin is None or origin == 'http://' + host

    def respond(self, code, payload, mime='application/json'):
        content = json.dumps(payload).encode() if mime == 'application/json' else payload
        self.send_response(code)
        self.send_header('Content-Type', mime)
        self.send_header('Content-Length', str(len(content)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Referrer-Policy', 'no-referrer')
        self.send_header('Cross-Origin-Resource-Policy', 'same-origin')
        self.send_header('X-Frame-Options', 'DENY')
        self.end_headers()
        try: self.wfile.write(content)
        except (BrokenPipeError, ConnectionResetError): pass

    def do_GET(self):
        if not self.allowed(): return self.respond(403, {'error': 'Unrecognized private origin.'})
        if self.path == '/api/status':
            try:
                return self.respond(200, {'ready': self.server.service.ready(), 'csrf': self.server.csrf, 'model': MODEL, 'voices': list(VOICES), 'maps': 'TomTom', **self.server.service.ledger.status()})
            except (OSError, ValueError, ProviderError):
                return self.respond(503, {'error': 'The private usage ledger needs review.'})
        name = unquote(urlsplit(self.path).path).lstrip('/') or 'index.html'
        base = self.server.app_root
        candidate = base / name
        if '..' in Path(name).parts or candidate.is_symlink() or not candidate.resolve().is_relative_to(base.resolve()) or candidate.suffix not in ('.mjs', '.js', '.css', '.html', '.svg', '.png', '.ico', '.jpg') or not candidate.is_file():
            return self.respond(404, {'error': 'Not found.'})
        if candidate.stat().st_size > 2 * 1024 * 1024: return self.respond(413, {'error': 'File too large.'})
        mime = 'text/javascript' if candidate.suffix == '.mjs' else mimetypes.guess_type(candidate.name)[0] or 'application/octet-stream'
        self.respond(200, candidate.read_bytes(), mime)

    def do_POST(self):
        if not self.allowed() or not secrets.compare_digest(self.headers.get('X-RoutePilot-Token', ''), self.server.csrf):
            return self.respond(403, {'error': 'Refresh the private app before using connected features.'})
        if self.path != '/api/turn': return self.respond(404, {'error': 'Not found.'})
        if self.headers.get('Content-Type', '').split(';')[0] != 'application/json' or self.headers.get('Transfer-Encoding'):
            return self.respond(415, {'error': 'JSON required.'})
        try:
            length = int(self.headers.get('Content-Length', '0'))
            if not 0 < length <= 16000: return self.respond(413, {'error': 'Request too large or empty.'})
            data = json.loads(self.rfile.read(length))
            if not isinstance(data, dict): raise ValueError()
            result = self.server.service.execute(data)
            self.respond(200, result)
        except ProviderError as error:
            self.respond(422, {'error': str(error)})
        except (OSError, ValueError, TypeError, KeyError):
            self.respond(503, {'error': 'The connected request failed. No automatic retry was made.'})


def main():
    parser = argparse.ArgumentParser(); parser.add_argument('--status', action='store_true'); args = parser.parse_args()
    config = private_json(DIRECTORY / 'config.json')
    ledger = Ledger(DIRECTORY / 'usage.json')
    if args.status:
        print(json.dumps({'configured': True, 'model': MODEL, 'mapping_provider': 'TomTom', **ledger.status()}, indent=2)); return
    with (DIRECTORY / 'service.lock').open('a+') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        server = ThreadingHTTPServer(('127.0.0.1', 8081), Handler)
        server.daemon_threads = False
        server.service = Service(config, ledger); server.csrf = secrets.token_urlsafe(32); server.app_root = ROOT / 'app'
        print('RoutePilot connected preview: 127.0.0.1:8081. No paid calls until an explicit app request. Ctrl+C stops the preview.', flush=True)
        try: server.serve_forever()
        except KeyboardInterrupt: pass
        finally: server.server_close()


if __name__ == '__main__':
    try: main()
    except (OSError, ValueError, ProviderError):
        raise SystemExit('Connected preview could not start. Check setup, private file permissions, existing process and port 8081. Keys were not printed.')
