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
import { initialState } from '../app/state.mjs';
import { setHOS } from '../app/hos.mjs';

const enteredAt = '2026-09-29T08:00:00.000Z';
const inputs = { drive: 4.5, shift: 0, break: 0.25, cycle: 999 };

test('manual clocks preserve unrelated state and never subtract elapsed time', () => {
  const state = initialState();
  const before = JSON.stringify(state);
  const next = setHOS(state, inputs, enteredAt);
  assert.equal(JSON.stringify(state), before);
  assert.equal(next.trips, state.trips);
  assert.equal(next.settings, state.settings);
  for (const key of Object.keys(inputs)) assert.equal(next.hos[key], inputs[key]);
  assert.equal(next.hos.updatedAt, enteredAt);
  assert.equal(next.hos.synthetic, true);
  assert.match(next.hos.source, /not ELD/);
  const again = setHOS(next, { ...inputs, drive: 2 }, '2026-09-29T09:00:00.000Z');
  assert.equal(again.hos.drive, 2);
  assert.equal(next.hos.drive, 4.5);
});

test('every input rejects missing, coerced, nonfinite and out-of-range values', () => {
  for (const key of Object.keys(inputs)) {
    for (const bad of [undefined, null, '', '2', false, NaN, Infinity, -0.1, 1000, {}, []]) {
      assert.throws(() => setHOS(initialState(), { ...inputs, [key]: bad }, enteredAt), /number/);
    }
  }
  for (const bad of [null, undefined, [], 'clocks']) assert.throws(() => setHOS(initialState(), bad, enteredAt));
});

test('entry timestamp cannot be malformed or normalized from an invalid date', () => {
  for (const bad of ['', undefined, null, 123, 'not a date', '2026-02-30T08:00:00.000Z', '2026-09-29']) {
    assert.throws(() => setHOS(initialState(), inputs, bad), /timestamp/);
  }
});
