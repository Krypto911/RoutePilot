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

// Minimal DOM fixture exercises actual event handlers and shared state without
// a browser dependency. Layout, focus visibility and device behavior need a browser.
class Node {
  constructor(tag) {
    this.tagName = tag; this.children = []; this.attributes = {}; this.events = {};
    this.dataset = {}; this.value = ''; this.checked = false; this._text = '';
    this.classList = { add: (...values) => { this.className = [this.className || '', ...values].join(' '); } };
  }
  set textContent(value) { this._text = String(value); this.children = []; }
  get textContent() { return this._text + this.children.map(node => node.textContent).join(' '); }
  get hash() { return this.href || ''; }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this._text = ''; this.children = nodes; }
  setAttribute(key, value) { this.attributes[key] = value; }
  removeAttribute(key) { delete this.attributes[key]; }
  addEventListener(name, callback) { this.events[name] = callback; }
  focus() { this.focused = true; }
}
function descendants(root) { return [root, ...root.children.flatMap(descendants)]; }

test('shell navigation, demo selection and HOS submission share one state', async () => {
  const ids = Object.fromEntries(['view', 'main', 'action-status', 'connection-status', 'app-error'].map(id => [id, new Node('div')]));
  const navigation = ['dashboard','trip','nearby-stops','hos','assistant','documents','settings'].map(section => {
    const node = new Node('a'); node.href = `#${section}`; return node;
  });
  const events = {};
  const previous = Object.fromEntries(['window','document','navigator'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const document = {
    createElement: tag => new Node(tag),
    querySelector: selector => ids[selector.slice(1)] || descendants(ids.view).find(node => node.id === selector.slice(1)),
    querySelectorAll: () => navigation,
  };
  // Successful-save scenario: supply the browser storage that persistence uses.
  const stored = new Map();
  const localStorage = {
    getItem: key => stored.get(key) ?? null,
    setItem: (key, value) => { stored.set(key, String(value)); },
    removeItem: key => { stored.delete(key); },
  };
  const window = { localStorage, location: { hash: '', reload() {} }, addEventListener: (name, callback) => { events[name] = callback; } };
  Object.defineProperties(globalThis, {
    document: { value: document, configurable: true },
    window: { value: window, configurable: true },
    navigator: { value: { onLine: true }, configurable: true },
  });
  try {
    await import('../app/app.mjs');
    assert.match(ids.view.textContent, /No trip selected/);
    assert.equal(navigation[0].attributes['aria-current'], 'page');
    descendants(ids.view).find(node => node.tagName === 'button' && node.textContent === 'Load Demo').events.click();
    assert.match(ids.view.textContent, /Fictional Juniper Yard/);
    window.location.hash = '#hos'; events.hashchange();
    assert.equal(navigation[3].attributes['aria-current'], 'page');
    assert.equal(navigation[0].attributes['aria-current'], undefined);
    const field = name => document.querySelector(`#hos-${name}`);
    for (const [key,value] of Object.entries({ drive:'4.5', shift:'6', break:'0', cycle:'30' })) field(key).value = value;
    const form = descendants(ids.view).find(node => node.tagName === 'form');
    form.events.submit({ preventDefault() {} });
    assert.match(ids.view.textContent, /Review your inputs while safely stopped/);
    document.querySelector('#hos-reviewed').checked = true;
    form.events.submit({ preventDefault() {} });
    assert.match(ids.view.textContent, /4.5 h/);
    assert.equal(document.querySelector('#hos-entry-summary').focused, true);
    assert.match(ids['action-status'].textContent, /no driving allowance/);
    window.location.hash = '#dashboard'; events.hashchange();
    assert.match(ids.view.textContent, /Fictional Juniper Yard/);
    assert.match(ids.view.textContent, /4.5 h/);
    assert.match(ids.view.textContent, /Manual clocks Entered/);
    assert.match(ids.view.textContent, /Truck routing is not connected/);
    window.location.hash = '#unknown'; events.hashchange();
    assert.match(document.title, /^Dashboard/);
    assert.equal(ids.main.attributes['aria-busy'], 'false');
  } finally {
    for (const [key,descriptor] of Object.entries(previous)) {
      if (descriptor) Object.defineProperty(globalThis,key,descriptor); else delete globalThis[key];
    }
  }
});
