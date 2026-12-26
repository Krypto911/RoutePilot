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
import { readFileSync } from 'node:fs';
import { STORAGE_KEY, importState, loadState } from '../app/trips.mjs';

// Small event/DOM fixture for the actual shared shell and all feature adapters.
// It does not implement browser layout, native validation, permissions or audio.
class Node {
  constructor(tag, doc) {
    this.tag = tag; this.ownerDocument = doc; this.children = []; this.events = {};
    this.attributes = {}; this.style = {}; this.dataset = {}; this.value = '';
    this.checked = false; this._text = ''; this.className = '';
    this.classList = { add: (...names) => { this.className += ' ' + names.join(' '); } };
  }
  set textContent(value) { this._text = String(value); this.replaceChildren(); }
  get textContent() { return this._text + this.children.map(n => n.textContent).join(' '); }
  set innerHTML(_) { throw Error('Unsafe HTML rendering'); }
  get hash() { return this.href || ''; }
  append(...nodes) { this.children.push(...nodes); }
  all() { return [this, ...this.children.flatMap(n => n.all())]; }
  replaceChildren(...nodes) {
    if (this.children.some(n => n.all().includes(this.ownerDocument.activeElement))) this.ownerDocument.activeElement = null;
    this.children = nodes;
  }
  setAttribute(key, value) { this.attributes[key] = String(value); }
  removeAttribute(key) { delete this.attributes[key]; }
  addEventListener(key, handler) { this.events[key] = handler; }
  removeEventListener(key) { delete this.events[key]; }
  focus() { this.ownerDocument.activeElement = this; }
  select() {}
}
let sequence = 0;
async function shell({ stored = new Map(), denied = false } = {}) {
  const keys = ['document', 'window', 'navigator', 'isSecureContext', 'setInterval', 'clearInterval'];
  const previous = Object.fromEntries(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const doc = { events: {}, activeElement: null, hidden: false };
  doc.createElement = tag => new Node(tag, doc);
  doc.addEventListener = (key, fn) => { doc.events[key] = fn; };
  doc.removeEventListener = key => { delete doc.events[key]; };
  const ids = Object.fromEntries(['main', 'view', 'action-status', 'connection-status', 'app-error'].map(id => [id, doc.createElement('div')]));
  const nav = ['dashboard', 'trip', 'nearby-stops', 'hos', 'assistant', 'documents', 'settings'].map(id => {
    const node = doc.createElement('a'); node.href = `#${id}`; return node;
  });
  doc.head = doc.createElement('head'); doc.documentElement = doc.createElement('html');
  doc.getElementById = id => ids[id] || [...ids.view.all(), ...doc.head.all()].find(n => n.id === id);
  doc.querySelector = selector => doc.getElementById(selector.slice(1));
  doc.querySelectorAll = () => nav;
  let failSave = false, confirmation = true, locationCalls = 0, locationSuccess;
  let microphoneStarts = 0, microphoneAborts = 0;
  const intervals = new Map();
  const storage = {
    get length() { return stored.size; }, key: i => [...stored.keys()][i] ?? null,
    getItem: key => stored.get(key) ?? null,
    setItem(key, value) { if (failSave) throw Error('Synthetic quota failure'); stored.set(key, String(value)); },
    removeItem: key => stored.delete(key),
  };
  class Recognition {
    start() { microphoneStarts++; }
    stop() {}
    abort() { microphoneAborts++; }
  }
  const win = {
    events: {}, location: { hash: '', reload() {} }, document: doc,
    confirm: () => confirmation, SpeechRecognition: Recognition,
    addEventListener(key, fn) { this.events[key] = fn; }, removeEventListener(key) { delete this.events[key]; },
  };
  Object.defineProperty(win, 'localStorage', { get() { if (denied) throw Error('Synthetic denied getter'); return storage; } });
  doc.defaultView = win;
  const values = {
    window: win, document: doc, isSecureContext: true,
    navigator: { onLine: true, geolocation: { getCurrentPosition(success) { locationCalls++; locationSuccess = success; } } },
    setInterval: fn => { const id = intervals.size + 1; intervals.set(id, fn); return id; },
    clearInterval: id => intervals.delete(id),
  };
  for (const [key, value] of Object.entries(values)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  const navigate = section => { win.location.hash = `#${section}`; win.events.hashchange(); };
  const restore = () => {
    for (const [key, descriptor] of Object.entries(previous)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
    }
  };
  try { await import(`../app/app.mjs?rp11=${++sequence}`); } catch (error) { restore(); throw error; }
  return {
    doc, ids, stored, storage, win, intervals, navigate,
    node: id => doc.getElementById(id), text: () => ids.view.textContent,
    click(label) { const n = ids.view.all().find(n => n.tag === 'button' && n.textContent === label); assert.ok(n, label); assert.ok(!n.disabled, label); n.focus(); return n.events.click(); },
    submit(fieldId) { const form = ids.view.all().find(n => n.tag === 'form' && n.all().some(n => n.id === fieldId)); assert.ok(form); form.events.submit({ preventDefault() {} }); },
    state: () => importState(stored.get(STORAGE_KEY)), failSave: value => { failSave = value; },
    confirm: value => { confirmation = value; },
    permissions: () => ({ locationCalls, microphoneStarts, microphoneAborts }),
    deliverLocation: sample => locationSuccess(sample),
    close() { navigate('dashboard'); restore(); },
  };
}

test('Load Demo moves keyboard focus to the refreshed workspace', async () => {
  const ui = await shell();
  try {
    ui.click('Load Demo');
    assert.equal(ui.doc.activeElement, ui.ids.main);
    assert.match(ui.text(), /Fictional Juniper Yard/);
  } finally { ui.close(); }
});

test('actual shell composes trip, stops, assistant, clocks and settings through persistence', async () => {
  const ui = await shell();
  try {
    ui.click('Load Demo'); ui.navigate('trip');
    ui.node('rp03-destination').value = 'Fictional RP11 Depot';
    ui.submit('rp03-origin');
    assert.equal(ui.state().trips[0].destination, 'Fictional RP11 Depot');
    assert.equal(ui.doc.activeElement.id, 'rp03-origin');
    ui.navigate('nearby-stops');
    ui.click('Favorite'); ui.click('Review adding to trip');
    assert.equal(ui.state().favorites.length, 1); assert.equal(ui.state().trips[0].stops.length, 1);
    ui.navigate('assistant');
    const payload = '<img src=x onerror=alert(1)> Synthetic QA note';
    ui.node('assistant-command').value = `Add a trip note: ${payload}`;
    ui.submit('assistant-command');
    assert.ok(!ui.state().trips[0].notes.includes(payload));
    ui.node('assistant-reviewed').checked = true; ui.submit('assistant-command');
    assert.ok(ui.state().trips[0].notes.includes(payload));
    assert.equal(ui.doc.activeElement.id, 'assistant-reply');
    ui.navigate('hos');
    for (const [key, value] of Object.entries({ drive: '4.5', shift: '6', break: '0', cycle: '30' })) ui.node(`hos-${key}`).value = value;
    ui.node('hos-reviewed').checked = true; ui.submit('hos-drive');
    ui.navigate('settings');
    ui.node('settings-units').value = 'metric'; ui.node('settings-largeText').checked = true;
    ui.submit('settings-units');
    assert.equal(ui.state().settings.units, 'metric'); assert.equal(ui.state().hos.drive, 4.5);
    ui.navigate('dashboard');
    assert.match(ui.text(), /Fictional RP11 Depot/); assert.ok(ui.text().includes(payload));
    assert.match(ui.text(), /4.5 h/); assert.match(ui.text(), /No vehicle routing profile/);
    assert.deepEqual(loadState(ui.storage).state, ui.state());
    assert.deepEqual(ui.permissions(), { locationCalls: 0, microphoneStarts: 0, microphoneAborts: 0 });
  } finally { ui.close(); }
});

test('quota failures leave visible in-memory changes without claiming durable save', async () => {
  const ui = await shell();
  try {
    ui.click('Load Demo'); const persisted = ui.stored.get(STORAGE_KEY);
    ui.navigate('assistant'); ui.failSave(true);
    ui.node('assistant-command').value = 'Add a trip note: Synthetic unsaved note';
    ui.node('assistant-reviewed').checked = true; ui.submit('assistant-command');
    assert.match(ui.ids['action-status'].textContent, /memory only/);
    assert.match(ui.node('assistant-reply').textContent, /memory only/);
    assert.equal(ui.stored.get(STORAGE_KEY), persisted);
    ui.navigate('dashboard'); assert.match(ui.text(), /Synthetic unsaved note/);
  } finally { ui.close(); }
});

test('confirmed delete clears shared state and only demo keys; fresh shell stays empty', async () => {
  const stored = new Map([['unrelated.fixture', 'keep'], ['routepilot.demo.old', 'remove']]);
  const ui = await shell({ stored });
  try {
    ui.click('Load Demo'); ui.navigate('settings');
    ui.confirm(false); ui.click('Delete All Demo Data'); assert.ok(stored.has(STORAGE_KEY));
    ui.confirm(true); ui.click('Delete All Demo Data');
    assert.deepEqual([...stored], [['unrelated.fixture', 'keep']]);
    ui.navigate('dashboard'); assert.match(ui.text(), /No trip selected/); assert.match(ui.text(), /No clocks entered/);
  } finally { ui.close(); }
  const reloaded = await shell({ stored });
  try { assert.match(reloaded.text(), /No trip selected/); assert.deepEqual([...stored], [['unrelated.fixture', 'keep']]); }
  finally { reloaded.close(); }
});

test('invalid imports and denied/corrupt startup storage preserve existing data', async () => {
  for (const denied of [false, true]) {
    const stored = new Map([[STORAGE_KEY, '{invalid synthetic JSON']]);
    const ui = await shell({ stored, denied });
    try {
      assert.match(ui.text(), /No trip selected/);
      assert.match(ui.ids['action-status'].textContent, /unavailable|invalid/);
      assert.equal(stored.get(STORAGE_KEY), '{invalid synthetic JSON');
    } finally { ui.close(); }
  }
  const ui = await shell();
  try {
    ui.click('Load Demo'); const original = ui.stored.get(STORAGE_KEY); ui.navigate('settings');
    ui.node('rp03-transfer').value = '{"schema":"routepilot-demo","version":1,"data":{"__proto__":{}}}';
    ui.click('Review and import synthetic JSON');
    assert.match(ui.ids['action-status'].textContent, /Unsafe/); assert.equal(ui.stored.get(STORAGE_KEY), original);
  } finally { ui.close(); }
});

test('navigation cancels browser work and stale location callbacks never persist coordinates', async () => {
  const ui = await shell();
  try {
    ui.click('Load Demo'); const original = ui.stored.get(STORAGE_KEY);
    ui.navigate('trip'); ui.click('Use my device location once');
    ui.navigate('settings');
    ui.deliverLocation({ coords: { latitude: 40, longitude: -90, accuracy: 50 }, timestamp: Date.now() });
    assert.equal(ui.intervals.size, 0); assert.equal(ui.stored.get(STORAGE_KEY), original);
    ui.navigate('trip'); ui.click('Use my device location once');
    ui.deliverLocation({ coords: { latitude: 40, longitude: -90, accuracy: 50 }, timestamp: Date.now() });
    assert.equal(ui.intervals.size, 1); assert.match(ui.text(), /Coordinates are not displayed or saved/);
    ui.navigate('assistant'); assert.equal(ui.intervals.size, 0);
    ui.node('voice-consent').checked = true; ui.node('voice-consent').events.change(); ui.click('Start talking');
    assert.equal(ui.permissions().microphoneStarts, 1);
    ui.navigate('dashboard'); assert.equal(ui.permissions().microphoneAborts, 1);
    assert.equal(ui.stored.get(STORAGE_KEY), original);
  } finally { ui.close(); }
});

function luminance(hex) {
  const c = hex.match(/[\da-f]{2}/gi).map(x => parseInt(x, 16) / 255).map(x => x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4);
  return c[0] * .2126 + c[1] * .7152 + c[2] * .0722;
}
function contrast(a, b) { const x = luminance(a), y = luminance(b); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); }
test('text-field boundaries have 3:1 contrast against their white surface', () => {
  const css = readFileSync(new URL('../app/styles.css', import.meta.url), 'utf8');
  const rule = css.match(/input:not\(\[type="checkbox"\]\)[^{]+\{([^}]+)\}/)[1];
  const border = rule.match(/border:\s*1px solid (#[\da-f]{6})/i)[1];
  assert.ok(contrast(border, '#ffffff') >= 3, `Field border contrast: ${contrast(border, '#ffffff').toFixed(2)}:1`);
});

test('document review saves inert fields through the shell without retaining the raw file', async () => {
  const ui = await shell();
  try {
    ui.click('Load Demo'); const existing = ui.state().trips[0]; ui.navigate('documents');
    const consent = ui.node('rp09-synthetic'); consent.checked = true; consent.events.change();
    const payload = '<svg onload=alert(1)>Synthetic note</svg>';
    const file = ui.node('rp09-file');
    file.files = [{ name: 'qa-synthetic.json', size: 250, text: async () => JSON.stringify({
      type: 'routepilot-load', version: 1, synthetic: true,
      fields: { origin: 'Fictional Document Yard', destination: 'Fictional Document Depot', equipment: 'Dry van', notes: payload },
    }) }];
    await file.events.change();
    assert.equal(ui.state().trips.length, 1); assert.equal(ui.node('rp09-notes').value, payload);
    ui.node('rp09-destination').value = 'Fictional Reviewed Depot'; ui.submit('rp09-origin');
    const saved = ui.state(); assert.equal(saved.trips.length, 2); assert.deepEqual(saved.trips[0], existing);
    assert.equal(saved.trips[1].destination, 'Fictional Reviewed Depot'); assert.equal(saved.trips[1].notes, payload);
    assert.ok(!ui.stored.get(STORAGE_KEY).includes('qa-synthetic.json'));
    assert.ok(!ui.stored.get(STORAGE_KEY).includes('routepilot-load'));
    assert.equal(ui.node('rp09-notes').value, '');
    ui.navigate('dashboard'); assert.ok(ui.text().includes(payload));
    assert.equal(ui.ids.view.all().filter(n => ['svg', 'script', 'img'].includes(n.tag)).length, 0);
    ui.navigate('assistant'); ui.click('Show my trip');
    assert.match(ui.node('assistant-reply').textContent, /Fictional Reviewed Depot/);
  } finally { ui.close(); }
});

test('all rendered sections have unique IDs and labeled controls', async () => {
  const ui = await shell();
  try {
    ui.click('Load Demo');
    for (const section of ['dashboard', 'trip', 'nearby-stops', 'hos', 'assistant', 'documents', 'settings']) {
      ui.navigate(section);
      const nodes = ui.ids.view.all(), ids = nodes.filter(n => n.id).map(n => n.id);
      assert.equal(new Set(ids).size, ids.length, `${section}: duplicate IDs`);
      for (const control of nodes.filter(n => ['input', 'textarea', 'select'].includes(n.tag))) {
        const label = nodes.find(n => n.tag === 'label' && ((control.id && n.htmlFor === control.id) || n.all().includes(control)));
        assert.ok(label?.textContent.trim() || control.attributes['aria-label'], `${section}: unlabeled ${control.id || control.type}`);
        for (const id of (control.attributes['aria-describedby'] || '').split(/\s+/).filter(Boolean)) assert.ok(ui.node(id), `${section}: missing description ${id}`);
      }
      assert.equal(ui.doc.activeElement, ui.ids.main);
    }
  } finally { ui.close(); }
});
