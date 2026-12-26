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
import { dashboard, initialState, demoState } from '../app/core.mjs';

test('empty or missing selection never leaks another trip into the dashboard', () => {
  assert.deepEqual(dashboard(initialState()), { trip: null, clocks: null, stops: [], notes: '' });
  const state = demoState();
  state.activeTripId = 'missing';
  assert.deepEqual(dashboard(state), { trip: null, clocks: null, stops: [], notes: '' });
});

test('selection and updated shared inputs drive every dashboard value', () => {
  const state = demoState();
  const second = { ...state.trips[0], id: 'synthetic-second', destination: 'Fictional Second Depot', notes: 'Second synthetic note', stops: ['fictional-stop'] };
  const clocks = { drive: 0, shift: 3.5, break: 0.5, cycle: 12, updatedAt: '2026-09-28T05:18:00.000Z' };
  const selected = { ...state, trips: [...state.trips, second], activeTripId: second.id, hos: clocks };
  const before = JSON.stringify(selected);
  assert.deepEqual(dashboard(selected), { trip: second, clocks, stops: second.stops, notes: second.notes });
  assert.equal(JSON.stringify(selected), before);
  assert.equal(dashboard(state).trip.id, state.activeTripId);
  const edited = { ...second, notes: '<b>Inert synthetic note</b>\nSecond line', stops: [] };
  const changed = { ...selected, trips: [state.trips[0], edited] };
  assert.deepEqual(dashboard(changed), { trip: edited, clocks, stops: [], notes: edited.notes });
});
