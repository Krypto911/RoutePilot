/*
The contents of this file are subject to the Common Public Attribution License Version
1.0 (the “License”); you may not use this file except in compliance with the License.
You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The
License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have
been added to cover use of software over a computer network and provide for limited
attribution for the Original Developer. In addition, Exhibit A has been modified to be
consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT
WARRANTY OF ANY KIND, either express or implied. See the License for the specific
language governing rights and limitations under the License.
The Original Code is RoutePilot.
The Initial Developer of the Original Code is Krypto911. All portions of the code
written by Krypto911 are Copyright (c) 2026 Krypto911. All Rights Reserved.
*/
import test from 'node:test';
import assert from 'node:assert/strict';
import { connectedRequest, createConnectedClient, playConnectedAudio } from '../app/connected.mjs';
import { demoState } from '../app/state.mjs';

test('connected routes preserve intent, pass GPS only when needed and do not mutate trip state', () => {
  const state = demoState(), before = JSON.stringify(state);
  const sample = { status: 'available', latitude: 40, longitude: -90, accuracy: 35, timestamp: 1000000, privateExtra: 'not sent' };
  const location = { running: true, sample };
  const options = { consent: true, speak: true, voice: 'cedar', mode: 'car', carConfirmed: true };
  const request = connectedRequest(state, 'How far am I from Duluth Georgia?', location, options);
  assert.equal(request.kind, 'route'); assert.equal(request.origin, 'here'); assert.equal(request.destination, 'Duluth Georgia');
  assert.deepEqual(request.location, { latitude: 40, longitude: -90, accuracy: 35, timestamp: 1000000 });
  const cities = connectedRequest(state, 'How far is Duluth Georgia to Los Angeles California?', location, options);
  assert.equal(cities.origin, 'Duluth Georgia'); assert.equal(cities.destination, 'Los Angeles California'); assert.equal(cities.location, null);
  const stopped = connectedRequest(state, 'How far am I from Duluth Georgia?', null, options);
  assert.equal(stopped.kind, 'say'); assert.match(stopped.text, /Start live location/);
  const demo = connectedRequest(state, 'How far is my pickup to my drop-off?', location, options);
  assert.equal(demo.kind, 'route'); assert.equal(demo.synthetic, true);
  assert.equal(JSON.stringify(state), before);
});

test('connected client makes no requests without consent and sends token only to the same-origin API', async () => {
  const calls = [];
  const client = createConnectedClient({ fetch: async (url, options) => { calls.push({ url, options }); return { ok: true, json: async () => url === '/api/status' ? { ready: true, csrf: 'synthetic-token' } : { reply: 'Provider result' } }; } });
  assert.equal(calls.length, 0); await assert.rejects(client.turn({ consent: false }), /Consent/); assert.equal(calls.length, 0);
  const answer = await client.turn({ consent: true, kind: 'preview', voice: 'cedar', speak: true });
  assert.equal(answer.reply, 'Provider result'); assert.deepEqual(calls.map(c => c.url), ['/api/status', '/api/turn']);
  assert.equal(calls[1].options.credentials, 'same-origin'); assert.equal(calls[1].options.headers['X-RoutePilot-Token'], 'synthetic-token');
  assert.equal(JSON.parse(calls[1].options.body).voice, 'cedar');
});

test('static preview, expired setup and provider rejection are visible failures without retries', async () => {
  for (const response of [{ ok: false }, { ok: true, json: async () => { throw Error('HTML'); } }, { ok: true, json: async () => ({ ready: false }) }]) {
    let calls = 0;
    const client = createConnectedClient({ fetch: async () => { calls++; return response; } });
    await assert.rejects(client.turn({ consent: true })); assert.equal(calls, 1);
  }
  let calls = 0;
  const client = createConnectedClient({ fetch: async () => ++calls === 1 ? { ok: true, json: async () => ({ ready: true, csrf: 'test' }) } : { ok: false, json: async () => ({ error: 'Ambiguous location. Include the state.' }) } });
  await assert.rejects(client.turn({ consent: true }), /Ambiguous location/); assert.equal(calls, 2);
});

test('generated audio is stopped and its memory URL revoked on cancellation; invalid audio never plays', async () => {
  const players = [], revoked = [], timers = new Map();
  const env = { atob, Blob, URL: { createObjectURL: () => 'blob:synthetic', revokeObjectURL: value => revoked.push(value) },
    setTimeout: fn => { timers.set(1, fn); return 1; }, clearTimeout: id => timers.delete(id),
    Audio: class { constructor(url) { this.url = url; players.push(this); } play() { this.played = true; return Promise.resolve(); } pause() { this.paused = true; } removeAttribute(name) { this.removed = name; } } };
  const controller = new AbortController();
  const pending = playConnectedAudio(env, { audio: btoa('RIFF test fixture'), mime: 'audio/wav' }, controller.signal);
  assert.equal(players[0].played, true); controller.abort(); await assert.rejects(pending, /cancelled/);
  assert.equal(players[0].paused, true); assert.equal(players[0].removed, 'src'); assert.deepEqual(revoked, ['blob:synthetic']); assert.equal(timers.size, 0);
  await assert.rejects(playConnectedAudio(env, { audio: 'not audio', mime: 'text/html' }), /Invalid/); assert.equal(players.length, 1);
});
