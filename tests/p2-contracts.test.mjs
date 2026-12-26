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
import * as location from '../app/live-location.mjs';
import * as session from '../app/live-session.mjs';
import { routeSummary } from '../app/location.mjs';
import { resolveLiveCommand } from '../app/live-commands.mjs';

test('legacy session exports preserve the standalone GPS API and shared limit', () => {
  assert.equal(session.createLiveLocation, location.createLiveLocation);
  assert.equal(session.LIVE_SESSION_MS, location.LIVE_SESSION_MS);
  assert.equal(location.LIVE_SESSION_MS, 600000);
  for (const name of ['createWakeSession', 'wakePhrase', 'liveReply']) {
    assert.equal(typeof session[name], 'function');
  }
  assert.equal(session.COMMAND_WINDOW_MS, 15000);
  assert.equal(session.DISTANCE_PAUSE_MS, 1200);
});

test('standalone GPS snapshots remain compatible with route consumers and discard late fixes', () => {
  let clock = 1000000, success, tick;
  const cleared = [], updates = [];
  const env = {
    isSecureContext: true, document: { hidden: false }, Date: { now: () => clock },
    navigator: { geolocation: {
      watchPosition(callback) { success = callback; return 0; },
      clearWatch(id) { cleared.push(id); },
    } },
    setInterval(callback) { tick = callback; return 1; },
    clearInterval(id) { assert.equal(id, 1); tick = null; },
  };
  const gps = location.createLiveLocation(env, value => updates.push(value));
  assert.deepEqual(gps.snapshot(), { running: false, message: 'Live location is off.', sample: null });
  assert.equal(gps.start(), false);
  assert.equal(success, undefined);
  assert.equal(gps.start({ consent: true }), true);
  assert.equal(gps.snapshot().sample, null);
  const sample = { coords: { latitude: 40, longitude: -90, accuracy: 35 }, timestamp: clock };
  success(sample);
  sample.coords.latitude = 41;
  const state = { trips: [], activeTripId: null };
  const resolve = () => resolveLiveCommand(state, 'How far am I from Synthetic City?', gps.snapshot());
  assert.deepEqual(resolve().route, { origin: '40,-90', destination: 'Synthetic City' });
  const copy = gps.snapshot(); copy.sample.latitude = 42;
  assert.equal(gps.snapshot().sample.latitude, 40);
  clock += 120000; tick();
  assert.equal(updates.at(-1).sample.status, 'available');
  clock++; tick();
  assert.equal(updates.at(-1).sample.status, 'stale');
  assert.equal(resolve().route, null);
  gps.stop();
  assert.deepEqual(cleared, [0]);
  assert.equal(tick, null);
  success({ ...sample, timestamp: clock });
  assert.equal(gps.snapshot().running, false);
  assert.equal(gps.snapshot().sample, null);
  assert.equal(resolve().route, null);
});

test('routing availability contract never upgrades GPS or a destination into a truck route', () => {
  const summary = routeSummary({ destination: 'Synthetic City' });
  assert.equal(summary.status, 'unavailable');
  assert.equal(summary.routeType, 'unavailable');
  assert.equal(summary.provider, null);
  assert.equal(summary.vehicleProfile, null);
  assert.equal(summary.restrictionsVerified, false);
  assert.equal(summary.miles, null);
  assert.equal(summary.eta, null);
  assert.equal(summary.destination, 'Synthetic City');
});
