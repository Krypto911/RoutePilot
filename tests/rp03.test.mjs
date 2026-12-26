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
import feature, { STORAGE_KEY, validateTrip, saveTrip, selectTrip, deleteTrip, loadState, saveState, deleteDemoData, exportState, importState } from '../app/trips.mjs';
import { initialState, demoState } from '../app/state.mjs';

function memory() {
  const data = new Map();
  return {
    get length() { return data.size; },
    key(i) { return [...data.keys()][i] ?? null; },
    getItem(key) { return data.get(key) ?? null; },
    setItem(key, value) { data.set(key, String(value)); },
    removeItem(key) { data.delete(key); },
  };
}
const fields = () => ({ origin: 'Fictional Yard', destination: 'Fictional Depot', equipment: 'Dry van' });
const wrap = data => JSON.stringify({ schema: 'routepilot-demo', version: 1, data });
const freeze = value => {
  if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
};

test('multiple immutable trips preserve fields, provenance, selection and deletion', () => {
  const empty = freeze(initialState());
  const input = freeze({ ...fields(), pickupAt: '2026-10-01T09:00', pickupTimezone: 'America/Chicago', deliveryAt: '2026-10-02T14:00', deliveryTimezone: 'America/New_York', weight: 0, loadReference: 'DEMO-77', notes: '<img src=x onerror=alert(1)>', stops: ['fictional-parking'] });
  const first = freeze(saveTrip(empty, input));
  const trip = first.trips[0];
  assert.equal(trip.synthetic, true);
  assert.match(trip.source, /synthetic/);
  assert.ok(Number.isFinite(Date.parse(trip.createdAt)));
  assert.equal(trip.pickupTimezone, input.pickupTimezone);
  assert.equal(trip.weight, 0);
  assert.notEqual(trip.stops, input.stops);
  assert.deepEqual(empty.trips, []);
  const second = freeze(saveTrip(first, { ...fields(), destination: 'Fictional Second Depot' }));
  assert.notEqual(second.activeTripId, first.activeTripId);
  assert.equal(second.trips.length, 2);
  const edited = saveTrip(second, { ...trip, notes: 'Edited synthetic note' });
  assert.equal(edited.trips.length, 2);
  assert.equal(edited.activeTripId, trip.id);
  assert.equal(edited.trips[0].createdAt, trip.createdAt);
  assert.equal(first.trips[0].notes, input.notes);
  assert.equal(selectTrip(second, trip.id).activeTripId, trip.id);
  assert.equal(deleteTrip(second, trip.id).activeTripId, second.activeTripId);
  assert.equal(deleteTrip(second, second.activeTripId).activeTripId, trip.id);
  assert.equal(deleteTrip(first, trip.id).activeTripId, null);
  for (const operation of [selectTrip, deleteTrip]) assert.throws(() => operation(first, 'missing'));
  assert.throws(() => saveTrip(first, { ...fields(), id: 'missing' }));
});

test('trip validation rejects malformed input and invalid appointment/timezone pairs', () => {
  assert.deepEqual(validateTrip(fields()), []);
  const invalid = [null, [], 'trip', { ...fields(), origin: ' ' }, { ...fields(), equipment: false },
    ...[-1, Infinity, NaN, '', '42', false, {}, []].map(weight => ({ ...fields(), weight })),
    { ...fields(), notes: 'x'.repeat(10001) }, { ...fields(), destination: 'x'.repeat(501) },
    { ...fields(), stops: ['same', 'same'] }, { ...fields(), stops: ['<tag>'] }, { ...fields(), stops: 'stop' },
    { ...fields(), synthetic: false }, { ...fields(), latitude: 40 }, { ...fields(), rawFile: 'synthetic text' },
    { ...fields(), pickupAt: '2026-02-30T09:00', pickupTimezone: 'UTC' },
    { ...fields(), deliveryAt: '2026-10-01T25:00', deliveryTimezone: 'UTC' },
    { ...fields(), pickupAt: '2026-10-01T09:00' },
    { ...fields(), pickupAt: '2026-10-01T09:00', pickupTimezone: 'Not/AZone' },
    { ...fields(), deliveryTimezone: {} }, { ...fields(), updatedAt: 'yesterday' }];
  for (const value of invalid) {
    assert.ok(validateTrip(value).length > 0);
    assert.throws(() => saveTrip(initialState(), value));
  }
  assert.deepEqual(validateTrip({ ...fields(), weight: null, pickupAt: '2028-02-29T09:00', pickupTimezone: 'UTC' }), []);
});

test('versioned storage roundtrip, failed saves and corrupt reads preserve existing data', () => {
  const storage = memory();
  assert.deepEqual(loadState(storage), { state: initialState(), error: '' });
  const state = saveTrip(initialState(), fields());
  assert.equal(saveState(storage, state).ok, true);
  assert.deepEqual(loadState(storage).state, state);
  const old = storage.getItem(STORAGE_KEY);
  assert.equal(saveState(storage, { ...state, location: { latitude: 40 } }).ok, false);
  assert.equal(storage.getItem(STORAGE_KEY), old);
  for (const corrupt of ['{broken', '{}', JSON.stringify(state)]) {
    storage.setItem(STORAGE_KEY, corrupt);
    const result = loadState(storage);
    assert.ok(result.error);
    assert.deepEqual(result.state, initialState());
    assert.equal(storage.getItem(STORAGE_KEY), corrupt);
  }
  assert.ok(loadState({ getItem() { throw new Error('denied'); } }).error);
  assert.equal(saveState({ setItem() { throw new Error('quota'); } }, state).ok, false);
});

test('scoped deletion does not skip adjacent demo keys and reload never reseeds', () => {
  const storage = memory();
  saveState(storage, demoState());
  for (const key of ['routepilot.demo.extra', 'routepilot.demo.settings']) storage.setItem(key, 'demo');
  for (const key of ['other-app', 'routepilot.demo', 'routepilot.other', 'prefix.routepilot.demo.key']) storage.setItem(key, 'keep');
  assert.deepEqual(deleteDemoData(storage), { ok: true, error: '' });
  assert.equal(storage.length, 4);
  assert.equal(storage.getItem('other-app'), 'keep');
  assert.deepEqual(loadState(storage).state, initialState());
  assert.deepEqual(deleteDemoData(storage), { ok: true, error: '' });
  assert.equal(deleteDemoData({ get length() { throw new Error('denied'); } }).ok, false);
  storage.setItem('routepilot.demo.one', 'demo');
  assert.equal(deleteDemoData({ get length() { return storage.length; }, key: storage.key, removeItem() { throw new Error('denied'); } }).ok, false);
  assert.equal(storage.getItem('other-app'), 'keep');
});

test('import validates whole state, all trips, settings and clocks without mutating input', () => {
  const state = demoState();
  state.hos = { drive: 0, shift: 8, break: 0.5, cycle: 40, updatedAt: '2026-09-29T12:00:00.000Z', synthetic: true, source: 'Synthetic manual planning input' };
  assert.deepEqual(importState(exportState(freeze(state))), state);
  const invalid = [
    { ...state, version: 2 }, { ...state, activeTripId: 'missing' },
    { ...state, trips: [...state.trips, ...state.trips] },
    { ...state, trips: [{ ...state.trips[0], synthetic: false }] },
    { ...state, favorites: 'stop' }, { ...state, favorites: ['stop', 'stop'] },
    { ...state, settings: { ...state.settings, largeText: 'yes' } },
    { ...state, settings: { ...state.settings, units: 'unknown' } },
    { ...state, settings: { ...state.settings, rawFile: 'synthetic' } },
    { ...state, hos: { ...state.hos, drive: -1 } }, { ...state, hos: { ...state.hos, cycle: 1000 } },
    { ...state, hos: { ...state.hos, drive: '2' } }, { ...state, hos: { ...state.hos, updatedAt: '' } },
    { ...state, location: { latitude: 40, longitude: -90 } },
    { ...state, trips: [{ ...state.trips[0], rawDocument: 'synthetic' }] },
  ];
  for (const value of invalid) assert.throws(() => importState(wrap(value)));
  for (const key of Object.keys(initialState())) {
    const missing = { ...state }; delete missing[key];
    assert.throws(() => importState(wrap(missing)));
  }
  for (const key of Object.keys(state.trips[0])) {
    const missing = { ...state.trips[0] }; delete missing[key];
    assert.throws(() => importState(wrap({ ...state, trips: [missing] })));
  }
});

test('dangerous keys, oversized UTF-8, unexpected envelopes and deeply nested input are rejected', () => {
  for (const key of ['__proto__', 'constructor', 'prototype']) {
    assert.throws(() => importState(`{"schema":"routepilot-demo","version":1,"data":{"${key}":{}}}`));
    assert.throws(() => importState(`{"schema":"routepilot-demo","version":1,"data":{"settings":{"${key}":{}}}}`));
  }
  assert.equal({}.polluted, undefined);
  assert.throws(() => importState('x'.repeat(1048577)));
  assert.throws(() => importState('"' + 'é'.repeat(524288) + '"'));
  assert.throws(() => importState('['.repeat(30) + '0' + ']'.repeat(30)));
  assert.throws(() => importState(JSON.stringify({ schema: 'routepilot-demo', version: 1, data: initialState(), rawFile: 'synthetic' })));
  assert.throws(() => importState('null'));
  assert.throws(() => importState({}));
  assert.throws(() => exportState({ ...initialState(), favorites: [undefined] }));
});

// Small DOM double: exercises real adapter handlers without installing a browser.
class Node {
  constructor(tag, text) { this.tag = tag; this.textContent = text ?? ''; this.children = []; this.handlers = {}; this.style = {}; this.attributes = {}; this.classList = { add() {} }; this.value = ''; }
  append(...nodes) { this.children.push(...nodes); }
  addEventListener(type, fn) { this.handlers[type] = fn; }
  setAttribute(key, value) { this.attributes[key] = value; }
  focus() { this.focused = true; }
  select() { this.selected = true; }
  all() { return [this, ...this.children.flatMap(node => node.all())]; }
}
function ui(storage = memory(), start = demoState()) {
  let state = start, cleanup, lastResult;
  const commits = [], notices = [];
  const ctx = {
    grid: new Node('div'), element: (tag, text) => new Node(tag, text),
    card: (title, description, badge) => new Node('section', `${title} ${description} ${badge}`),
    getState: () => state, notify: value => notices.push(value),
    commit(next, options = {}) {
      commits.push(options); state = next;
      lastResult = options.persist === false ? { ok: true } : feature.persist(next);
      ctx.render();
      return lastResult;
    },
    render() { cleanup?.(); ctx.grid = new Node('div'); cleanup = feature.render(ctx); },
  };
  globalThis.window = { localStorage: storage, location: { hash: '#trip' }, confirm: () => false };
  ctx.render();
  return { ctx, storage, commits, notices, state: () => state, result: () => lastResult,
    node: name => ctx.grid.all().find(node => node.id === `rp03-${name}`),
    click: label => ctx.grid.all().find(node => node.tag === 'button' && node.textContent === label).handlers.click(),
    cleanup: () => { cleanup?.(); delete globalThis.window; },
  };
}

test('adapter initializes without writing and catches a denied localStorage getter', () => {
  const fake = ui();
  try {
    fake.storage.setItem(STORAGE_KEY, '{broken');
    feature.initialize(fake.ctx);
    assert.equal(fake.commits[0].persist, false);
    assert.ok(fake.commits[0].message);
    assert.equal(fake.storage.getItem(STORAGE_KEY), '{broken');
    Object.defineProperty(window, 'localStorage', { get() { throw new Error('denied'); } });
    assert.equal(feature.persist(demoState()).ok, false);
    feature.initialize(fake.ctx);
    assert.deepEqual(fake.state(), initialState());
    assert.ok(fake.commits.at(-1).message);
  } finally { fake.cleanup(); }
});

test('UI delete requires confirmation, clears drafts without recreating keys and reloads empty', () => {
  const fake = ui();
  try {
    saveState(fake.storage, fake.state());
    fake.storage.setItem('unrelated', 'keep');
    const draft = fake.node('notes'); draft.value = 'Unsaved synthetic text';
    const transfer = fake.node('transfer'); transfer.value = 'Unsaved import';
    fake.click('Delete All Demo Data');
    assert.equal(fake.state().trips.length, 1);
    assert.equal(fake.commits.length, 0);
    window.confirm = () => true;
    fake.click('Delete All Demo Data');
    assert.deepEqual(fake.state(), initialState());
    assert.equal(fake.node('notes').value, '');
    assert.equal(transfer.value, '');
    assert.equal(fake.commits.at(-1).persist, false);
    assert.equal(fake.storage.getItem(STORAGE_KEY), null);
    assert.equal(fake.storage.getItem('unrelated'), 'keep');
    feature.initialize(fake.ctx);
    assert.deepEqual(fake.state(), initialState());
  } finally { fake.cleanup(); }
});

test('UI export is inert, import is reviewed and cancelled import preserves shared state', () => {
  const fake = ui();
  try {
    fake.click('Export synthetic JSON');
    assert.deepEqual(importState(fake.node('transfer').value), fake.state());
    const replacement = saveTrip(initialState(), { ...fields(), notes: '<script>inert text</script>' });
    fake.node('transfer').value = exportState(replacement);
    fake.click('Review and import synthetic JSON');
    assert.equal(fake.commits.length, 0);
    window.confirm = message => { assert.match(message, /Replace ALL/); return true; };
    fake.click('Review and import synthetic JSON');
    assert.deepEqual(fake.state(), replacement);
    assert.equal(fake.node('notes').value, '<script>inert text</script>');
    assert.deepEqual(loadState(fake.storage).state, replacement);
  } finally { fake.cleanup(); }
});

test('async file reads after navigation cannot update the discarded view', async () => {
  const fake = ui();
  try {
    let finish;
    const file = fake.node('file'), transfer = fake.node('transfer');
    file.files = [{ name: 'demo.json', size: 100, text: () => new Promise(resolve => { finish = resolve; }) }];
    const reading = file.handlers.change();
    fake.ctx.render();
    finish(exportState(demoState()));
    await reading;
    assert.equal(transfer.value, '');
    assert.equal(fake.node('transfer').value, '');
    assert.equal(fake.notices.length, 0);
  } finally { fake.cleanup(); }
});

test('bounded collection sizes and encoded export size cannot create unloadable storage', () => {
  const state = demoState();
  state.trips = Array.from({ length: 100 }, (_, i) => ({ ...state.trips[0], id: `demo-${i}`, notes: 'é'.repeat(10000) }));
  state.activeTripId = 'demo-0';
  assert.throws(() => saveTrip(state, fields()), /100/);
  assert.throws(() => exportState(state), /1 MiB/);
  assert.throws(() => exportState({ ...initialState(), favorites: Array(1) }));
  assert.throws(() => importState(wrap({ ...demoState(), trips: [{ ...demoState().trips[0], updatedAt: '2026-02-30T09:00:00.000Z' }] })));
  const storage = memory();
  saveState(storage, demoState());
  const old = storage.getItem(STORAGE_KEY);
  assert.equal(saveState(storage, state).ok, false);
  assert.equal(storage.getItem(STORAGE_KEY), old);
});

test('UI trip save is confirmed, preserves unrelated latest state and reports quota failure', () => {
  const fake = ui();
  try {
    const submit = () => fake.ctx.grid.all().find(node => node.tag === 'form').handlers.submit({ preventDefault() {} });
    fake.node('notes').value = 'Reviewed fictional edit';
    submit();
    assert.equal(fake.commits.length, 0);
    fake.state().favorites = ['fictional-stop'];
    window.confirm = () => true;
    submit();
    assert.equal(fake.state().trips[0].notes, 'Reviewed fictional edit');
    assert.deepEqual(fake.state().favorites, ['fictional-stop']);
    assert.deepEqual(loadState(fake.storage).state, fake.state());
    fake.storage.setItem = () => { throw new Error('quota'); };
    fake.node('notes').value = 'In memory only';
    submit();
    assert.equal(fake.state().trips[0].notes, 'In memory only');
    assert.equal(fake.result().ok, false);
    assert.ok(fake.result().error);
  } finally { fake.cleanup(); }
});

test('failed UI deletion preserves the in-memory workspace and exposes the failure', () => {
  const fake = ui();
  try {
    saveState(fake.storage, fake.state());
    fake.storage.removeItem = () => { throw new Error('denied'); };
    window.confirm = () => true;
    fake.click('Delete All Demo Data');
    assert.equal(fake.commits.length, 0);
    assert.equal(fake.state().trips.length, 1);
    assert.match(fake.notices.at(-1), /could not finish/);
  } finally { fake.cleanup(); }
});
