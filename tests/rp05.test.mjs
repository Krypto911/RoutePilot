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
import feature, { facilities, filterFacilities, toggleFavorite, addStop } from '../app/facilities.mjs';
import { demoState, initialState } from '../app/state.mjs';
import { exportState, importState } from '../app/trips.mjs';

const id = facilities[0].id;
test('catalog distinguishes fictional amenities, unknown live data and scale categories', () => {
  assert.equal(new Set(facilities.map(item => item.id)).size, facilities.length);
  for (const type of ['truck_stop', 'fuel', 'parking', 'rest_area', 'scale']) {
    assert.ok(filterFacilities(facilities, { type }).length);
    assert.ok(filterFacilities(facilities, { type }).every(item => item.type === type));
  }
  for (const item of facilities) {
    assert.equal(item.synthetic, true);
    assert.match(item.name, /Fictional/);
    assert.match(item.source, /synthetic/);
    assert.ok(Number.isFinite(Date.parse(item.updatedAt)));
    for (const key of ['price', 'parkingAvailability', 'fuelCards', 'hours', 'observedAt']) assert.equal(item[key], null);
    for (const key of ['showers', 'food', 'truckParking']) assert.ok([true, false, null].includes(item[key]));
  }
  assert.deepEqual(new Set(filterFacilities(facilities, { type: 'scale' }).map(item => item.scaleType)), new Set(['commercial', 'dot']));
  for (const type of ['', 'all']) assert.deepEqual(filterFacilities(facilities, { type }), facilities);
  assert.deepEqual(filterFacilities(facilities), facilities);
  assert.throws(() => filterFacilities(facilities, { type: 'constructor' }));
  assert.throws(() => filterFacilities(facilities, { type: 12 }));
});

test('favorites and stops are immutable, deduplicated and compatible with persistence', () => {
  const original = demoState();
  original.trips.push({ ...original.trips[0], id: 'other', stops: [] });
  const snapshot = JSON.stringify(original);
  const favorite = toggleFavorite(original, id);
  assert.deepEqual(favorite.favorites, [id]);
  assert.deepEqual(toggleFavorite(favorite, id).favorites, []);
  const next = addStop(favorite, id);
  assert.equal(JSON.stringify(original), snapshot);
  assert.deepEqual(next.trips[0].stops, [id]);
  assert.equal(next.trips[1], original.trips[1]);
  assert.equal(next.settings, original.settings);
  assert.equal(addStop(next, id), next);
  assert.deepEqual(importState(exportState(next)), next);
  assert.throws(() => addStop(initialState(), id), /Select/);
  assert.throws(() => addStop({ ...original, activeTripId: 'missing' }, id), /Select/);
  for (const bad of [undefined, '', 'real-stop', {}, '__proto__']) {
    assert.throws(() => toggleFavorite(original, bad));
    assert.throws(() => addStop(original, bad));
  }
});

test('facility operations enforce the storage limit without discarding existing records', () => {
  const ids = Array.from({ length: 100 }, (_, i) => `saved-${i}`);
  const state = demoState(); state.favorites = [...ids]; state.trips[0].stops = [...ids];
  const snapshot = JSON.stringify(state);
  assert.throws(() => toggleFavorite(state, id), /100/);
  assert.throws(() => addStop(state, id), /100/);
  assert.equal(JSON.stringify(state), snapshot);
  for (const invalid of [null, ['duplicate', 'duplicate'], [4], ['bad id']]) {
    assert.throws(() => toggleFavorite({ ...state, favorites: invalid }, id));
    assert.throws(() => addStop({ ...state, trips: [{ ...state.trips[0], stops: invalid }] }, id));
  }
});

// Exercises real adapter handlers. This does not simulate layout or browser dialogs.
class Node {
  constructor(tag, text = '', className = '') {
    this.tag = tag; this.textContent = text; this.className = className;
    this.children = []; this.attributes = {}; this.events = {}; this.style = {};
    this.classList = { add: value => { this.className += ` ${value}`; } };
  }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  setAttribute(key, value) { this.attributes[key] = value; }
  addEventListener(key, handler) { this.events[key] = handler; }
  focus() { this.focused = true; }
}
const descendants = node => [node, ...node.children.flatMap(descendants)];
const content = node => descendants(node).map(item => item.textContent).join(' ');

test('UI filters, confirmation, fresh state, persistence errors, focus and cleanup', () => {
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  let state = initialState(); let cleanup; let commits = 0; let notice = ''; let consent = false; let confirmation = '';
  let failSave = false;
  const ctx = {
    grid: new Node('div'), element: (tag, text, className) => new Node(tag, text, className),
    card: (title, description, badge) => new Node('section', `${title} ${description} ${badge}`),
    link: text => new Node('a', text), getState: () => state, notify: value => { notice = value; },
    commit(next, options) {
      state = next; commits++; render();
      notice = failSave ? 'Changes are in memory only. Storage denied.' : options.message;
      return { ok: !failSave, error: failSave ? 'Storage denied.' : '' };
    },
  };
  const find = id => descendants(ctx.grid).find(node => node.id === id);
  function render() { cleanup?.(); ctx.grid.replaceChildren(); cleanup = feature.render(ctx); }
  globalThis.document = { getElementById: find };
  globalThis.window = { confirm(message) { confirmation = message; return consent; } };
  try {
    render();
    assert.equal(find(`add-${id}`).disabled, true);
    assert.match(content(ctx.grid), /not nearby results/);
    const select = find('facilities-type'); select.value = 'scale'; select.events.change();
    assert.match(content(ctx.grid), /No CAT affiliation/);
    assert.match(content(ctx.grid), /DOT weigh station/);
    assert.doesNotMatch(content(ctx.grid), /Fictional Juniper Lantern Stop/);
    const favorites = descendants(ctx.grid).find(node => node.type === 'checkbox');
    favorites.checked = true; favorites.events.change();
    assert.match(content(ctx.grid), /No matching fictional stops/);
    favorites.checked = false; favorites.events.change(); select.value = 'all'; select.events.change();
    state = demoState(); render();
    const oldFavorite = find(`favorite-${id}`);
    oldFavorite.events.click();
    assert.equal(find(`favorite-${id}`).attributes['aria-pressed'], 'true');
    assert.equal(find(`favorite-${id}`).focused, true);
    oldFavorite.events.click(); // Detached view cannot mutate state after shell cleanup.
    assert.equal(commits, 1);
    find(`add-${id}`).events.click();
    assert.equal(commits, 1); assert.deepEqual(state.trips[0].stops, []);
    assert.match(confirmation, /safely stopped/);
    // Read current state at click, even if selection changed since the last render.
    state = { ...state, trips: [...state.trips, { ...state.trips[0], id: 'second', destination: 'Fictional Second Depot', stops: [] }], activeTripId: 'second' };
    consent = true; failSave = true;
    find(`add-${id}`).events.click();
    assert.match(confirmation, /Fictional Second Depot/);
    assert.deepEqual(state.trips[0].stops, []);
    assert.deepEqual(state.trips[1].stops, [id]);
    assert.match(notice, /memory only/);
    assert.equal(find(`add-${id}`).disabled, true);
    assert.equal(find(`favorite-${id}`).focused, true);
    // An unavailable selection is reported without a commit.
    state = initialState(); find(`favorite-${id}`).events.click();
    assert.deepEqual(state.favorites, [id]);
    assert.equal(state.trips.length, 0);
  } finally {
    cleanup?.();
    if (previousWindow === undefined) delete globalThis.window; else globalThis.window = previousWindow;
    if (previousDocument === undefined) delete globalThis.document; else globalThis.document = previousDocument;
  }
});
