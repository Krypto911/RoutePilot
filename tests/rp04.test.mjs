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
import feature, { locationState, routeSummary } from '../app/location.mjs';
import { demoState } from '../app/state.mjs';

const sample = (timestamp = 1000000) => ({ coords: { latitude: 40, longitude: -90, accuracy: 35 }, timestamp });

test('location validation enforces bounds, finite numeric values and sample time', () => {
  const input = sample();
  const before = JSON.stringify(input);
  assert.equal(locationState(input, 1120000).status, 'available');
  assert.equal(locationState(input, 1120001).status, 'stale');
  assert.equal(locationState(input, 1000000).accuracy, 35);
  assert.equal(JSON.stringify(input), before);
  for (const [field, values] of Object.entries({ latitude: [-91, 91, NaN, '40', null], longitude: [-181, 181, Infinity, '-90'], accuracy: [-1, Infinity, NaN, '1', null] })) {
    for (const value of values) assert.throws(() => locationState({ ...input, coords: { ...input.coords, [field]: value } }, 1000000));
  }
  for (const time of [-1, NaN, Infinity, '1000000', null, 8640000000000001]) {
    assert.throws(() => locationState({ ...input, timestamp: time }, 1000000));
    assert.throws(() => locationState(input, time));
  }
  assert.throws(() => locationState(input, 999999));
  assert.throws(() => locationState(null, 1000000));
  assert.equal(locationState({ coords: { latitude: -90, longitude: 180, accuracy: 0 }, timestamp: 0 }, 0).status, 'available');
});

test('routing stays unavailable with no invented metrics or provider for every input', () => {
  for (const trip of [null, {}, demoState().trips[0], { destination: '<img src=x>', miles: 55, provider: 'pretend' }]) {
    const before = JSON.stringify(trip);
    const result = routeSummary(trip);
    assert.equal(result.status, 'unavailable');
    for (const field of ['provider', 'vehicleProfile', 'miles', 'eta']) assert.equal(result[field], null);
    assert.equal(result.restrictionsVerified, false);
    assert.equal(JSON.stringify(trip), before);
  }
});

// Small DOM double exercises adapter event/lifecycle boundaries without dependencies.
class Node {
  constructor(tag, text = '') { this.tag = tag; this.textContent = text; this.children = []; this.events = {}; this.attributes = {}; this.style = {}; }
  append(...nodes) { this.children.push(...nodes); }
  setAttribute(key, value) { this.attributes[key] = value; }
  addEventListener(name, fn) { this.events[name] = fn; }
  fire(name) { this.events[name]?.({ preventDefault() {} }); }
}
function mount({ secure = true, geolocation } = {}) {
  const originals = ['navigator', 'isSecureContext'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { geolocation } });
  Object.defineProperty(globalThis, 'isSecureContext', { configurable: true, value: secure });
  const nodes = [];
  const element = (tag, text) => { const node = new Node(tag, text); nodes.push(node); return node; };
  const state = demoState();
  const before = JSON.stringify(state);
  const cleanup = feature.render({ grid: new Node('div'), element, card: (title, text) => element('section', `${title} ${text}`), getState: () => state });
  return {
    nodes, button: nodes.find(n => n.textContent === 'Use my device location once'),
    clear: nodes.find(n => n.textContent === 'Clear / cancel location'),
    status: nodes.filter(n => n.attributes.role === 'status')[1],
    cleanup,
    close() {
      cleanup();
      assert.equal(JSON.stringify(state), before, 'device data and route drafts never enter shared state');
      for (const [key, descriptor] of originals) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else delete globalThis[key];
      }
    },
  };
}

test('render never requests permission; only explicit click obtains a sample; clear ignores pending callbacks', () => {
  const calls = [];
  const view = mount({ geolocation: { getCurrentPosition(...args) { calls.push(args); } } });
  try {
    assert.equal(calls.length, 0);
    assert.match(view.status.textContent, /not requested/);
    view.button.fire('click');
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0][2], { enableHighAccuracy: false, timeout: 10000, maximumAge: 0 });
    calls[0][0](sample(Date.now()));
    assert.match(view.status.textContent, /available/);
    assert.ok(view.nodes.some(n => /Reported accuracy: 0.022 miles/.test(n.textContent)));
    view.button.fire('click');
    view.clear.fire('click');
    const cleared = view.status.textContent;
    calls[1][0](sample(Date.now()));
    calls[1][1]({ code: 1 });
    assert.equal(view.status.textContent, cleared);
    assert.ok(!view.nodes.some(n => /Reported accuracy:/.test(n.textContent)));
  } finally { view.close(); }
});

test('secure context and unsupported capability never call browser location', () => {
  let count = 0;
  for (const options of [{ secure: false, geolocation: { getCurrentPosition() { count++; } } }, {}]) {
    const view = mount(options);
    try {
      view.button.fire('click');
      assert.match(view.status.textContent, /Secure context required|unsupported/);
      assert.equal(count, 0);
    } finally { view.close(); }
  }
});

test('denial, timeout, unavailable, invalid sample and stale sample are explicit; navigation ignores results', () => {
  const calls = [];
  const view = mount({ geolocation: { getCurrentPosition(...args) { calls.push(args); } } });
  try {
    for (const [code, message] of [[1, /denied/], [2, /unavailable/], [3, /timed out/]]) {
      view.button.fire('click');
      calls.at(-1)[1]({ code });
      assert.match(view.status.textContent, message);
      assert.equal(view.button.disabled, false);
    }
    view.button.fire('click');
    calls.at(-1)[0]({ coords: {}, timestamp: Date.now() });
    assert.match(view.status.textContent, /unavailable/);
    view.button.fire('click');
    calls.at(-1)[0](sample(Date.now() - 120001));
    assert.match(view.status.textContent, /stale/);
    view.button.fire('click');
    view.cleanup();
    const previous = view.status.textContent;
    calls.at(-1)[0](sample(Date.now()));
    calls.at(-1)[1]({ code: 1 });
    assert.equal(view.status.textContent, previous);
  } finally { view.close(); }
});

test('destination review handles text inertly, validates whitespace and never changes a trip', () => {
  const view = mount();
  try {
    const input = view.nodes.find(n => n.tag === 'input');
    const form = view.nodes.find(n => n.tag === 'form');
    const result = view.nodes.find(n => n.attributes.role === 'status');
    assert.equal(input.attributes['aria-describedby'], 'route-destination-hint');
    input.value = '  ';
    form.fire('submit');
    assert.match(result.textContent, /Enter a fictional destination/);
    input.value = '<img src=x onerror=alert(1)>';
    form.fire('submit');
    assert.match(result.textContent, /Destination: <img src=x onerror=alert\(1\)>/);
    assert.match(result.textContent, /Truck routing unavailable/);
    assert.deepEqual(result.children, []);
  } finally { view.close(); }
});
