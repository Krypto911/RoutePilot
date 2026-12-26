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
import feature, { updateSettings, integrationStatus } from '../app/settings.mjs';
import { initialState, demoState } from '../app/state.mjs';
import { exportState, importState } from '../app/trips.mjs';

test('partial preferences compose immutably with the current workspace and survive validated export/import', () => {
  const state = demoState();
  const next = updateSettings(state, { units: 'metric', largeText: true });
  assert.equal(state.settings.units, 'imperial');
  assert.equal(state.settings.largeText, false);
  assert.notEqual(next.settings, state.settings);
  assert.equal(next.trips, state.trips);
  assert.deepEqual(next.settings, { ...state.settings, units: 'metric', largeText: true });
  assert.deepEqual(importState(exportState(next)), next);
  assert.equal(initialState().settings.voiceEnabled, false);
  assert.equal(initialState().settings.readAloud, false);
});

test('malformed patches reject atomically, including prototype keys and accessors', () => {
  const state = initialState();
  const original = structuredClone(state);
  for (const patch of [null, undefined, [], 'metric', 1, new Date(), { units: 'METRIC' }, { unknown: true },
    JSON.parse('{"__proto__":{}}'), { constructor: true }, { prototype: false }, { [Symbol('units')]: true },
    Object.create({ largeText: true })]) assert.throws(() => updateSettings(state, patch));
  for (const key of ['largeText', 'reducedMotion', 'voiceEnabled', 'readAloud']) {
    for (const value of ['yes', 0, 1, null, undefined, {}, []]) assert.throws(() => updateSettings(state, { units: 'metric', [key]: value }));
    assert.equal(updateSettings(state, { [key]: true }).settings[key], true);
    assert.equal(updateSettings(state, { [key]: false }).settings[key], false);
  }
  let called = false;
  assert.throws(() => updateSettings(state, { get units() { called = true; return 'metric'; } }));
  assert.equal(called, false);
  assert.deepEqual(state, original);
  assert.throws(() => updateSettings(null, {}));
  assert.throws(() => updateSettings({ settings: {} }, {}));
});

test('status descriptions distinguish prototype capability and deployment prerequisites', () => {
  const items = integrationStatus();
  assert.deepEqual(new Set(items.map(item => item.status)), new Set(['local', 'demo', 'unavailable', 'future']));
  assert.ok(items.some(item => /routing/i.test(item.name) && item.status === 'unavailable'));
  const text = items.map(item => item.description).join(' ');
  for (const pattern of [/authentication/, /access controls/, /server storage/, /backups/, /retention/, /vehicle-profile/, /Real documents/, /not a connected model/, /external/]) assert.match(text, pattern);
  items[0].status = 'changed';
  assert.equal(integrationStatus()[0].status, 'local');
});

// Minimal event DOM. This checks behavior, not browser layout or assistive technology.
class Node {
  constructor(tag, doc) {
    this.tag = tag; this.ownerDocument = doc; this.children = []; this.attributes = {}; this.events = {};
    this.value = ''; this.checked = false; this.style = {}; this.classList = { add() {} }; this._text = '';
  }
  append(...nodes) { this.children.push(...nodes); }
  set textContent(value) { this._text = String(value); this.children = []; }
  get textContent() { return this._text + this.children.map(node => node.textContent).join(' '); }
  setAttribute(name, value) { this.attributes[name] = value; }
  addEventListener(name, handler) { this.events[name] = handler; }
  focus() { this.ownerDocument.focused = this; }
  all() { return [this, ...this.children.flatMap(node => node.all())]; }
}
function fixture() {
  let state = demoState(); let cleanup; let commits = 0; let lastMessage = '';
  const doc = { createElement(tag) { return new Node(tag, doc); } };
  doc.head = doc.createElement('head'); doc.documentElement = doc.createElement('html');
  const grid = doc.createElement('div'); const view = doc.createElement('div'); view.id = 'view'; view.append(grid);
  doc.getElementById = id => [...doc.head.all(), ...view.all()].find(node => node.id === id);
  doc.defaultView = { MutationObserver: class {
    constructor(callback) { doc.observerCallback = callback; }
    observe(target, options) { doc.observed = { target, options }; }
  } };
  const ctx = {
    grid, element(tag, text, className) { const node = doc.createElement(tag); if (text !== undefined) node.textContent = text; node.className = className; return node; },
    card(title, description, badge) { const node = doc.createElement('section'); node.textContent = `${title} ${description} ${badge}`; return node; },
    getState: () => state,
    commit(next, options) { state = next; commits++; lastMessage = options.message; render(); return { ok: true, error: '' }; },
  };
  function render() { cleanup?.(); grid.children = []; cleanup = feature.render(ctx); }
  render();
  return { doc, ctx, render, get commits() { return commits; }, get message() { return lastMessage; },
    replaceState(next) { state = next; }, cleanup: () => cleanup(), byId: id => doc.getElementById(id),
    submit() { grid.all().find(node => node.tag === 'form').events.submit({ preventDefault() {} }); } };
}

test('accessible form commits only on submit, merges latest state and does not request browser permissions', () => {
  const f = fixture();
  assert.equal(f.commits, 0);
  assert.equal(f.byId('settings-units').value, 'imperial');
  assert.equal(f.byId('settings-voiceEnabled').checked, false);
  for (const key of ['largeText', 'reducedMotion', 'voiceEnabled', 'readAloud']) {
    const node = f.byId(`settings-${key}`);
    assert.ok(f.ctx.grid.all().some(parent => parent.tag === 'label' && parent.children.includes(node)));
  }
  assert.ok(f.ctx.grid.all().some(node => node.tag === 'label' && node.htmlFor === 'settings-units'));
  f.byId('settings-units').value = 'metric';
  f.byId('settings-largeText').checked = true;
  f.byId('settings-voiceEnabled').checked = true;
  const changed = demoState(); changed.trips[0].notes = 'New synthetic note from another action';
  f.replaceState(changed);
  f.submit();
  assert.equal(f.commits, 1);
  assert.equal(f.ctx.getState().trips[0].notes, changed.trips[0].notes);
  assert.equal(f.ctx.getState().settings.units, 'metric');
  assert.equal(f.ctx.getState().settings.voiceEnabled, true);
  assert.equal(f.doc.focused, f.byId('settings-save'));
  assert.match(f.ctx.grid.textContent, /do not control.*separate speech buttons/);
  assert.match(f.message, /voice consent remains separate/);
  assert.match(f.byId('rp10-appearance').textContent, /font-size: 20px/);
});

test('invalid UI input stays on form and stale form callbacks cannot commit', () => {
  const f = fixture(); f.byId('settings-units').value = 'invalid'; f.submit();
  assert.equal(f.commits, 0);
  assert.ok(f.ctx.grid.all().some(node => node.attributes.role === 'alert' && /Invalid units/.test(node.textContent)));
  f.byId('settings-units').value = 'metric'; f.cleanup(); f.submit();
  assert.equal(f.commits, 0);
});

test('appearance follows imported settings and deletion across shell renders without storage writes', () => {
  const f = fixture(); const old = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { value: f.doc, configurable: true });
  try {
    feature.initialize(f.ctx);
    assert.equal(f.doc.observed.target.id, 'view');
    assert.deepEqual(f.doc.observed.options, { childList: true });
    f.replaceState(updateSettings(f.ctx.getState(), { largeText: true, reducedMotion: true }));
    f.doc.observerCallback();
    assert.match(f.byId('rp10-appearance').textContent, /animation: none/);
    assert.match(f.byId('rp10-appearance').textContent, /font-size: 20px/);
    f.replaceState(initialState()); f.doc.observerCallback();
    assert.equal(f.byId('rp10-appearance').textContent, '');
    assert.equal(f.commits, 0);
    assert.equal(f.doc.head.children.length, 1);
  } finally {
    if (old) Object.defineProperty(globalThis, 'document', old); else delete globalThis.document;
  }
});
