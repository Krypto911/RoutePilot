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
import assistant, { assistantCommand } from '../app/assistant.mjs';
import { demoState, initialState } from '../app/state.mjs';
import { setHOS } from '../app/hos.mjs';
import { exportState, importState } from '../app/trips.mjs';

function freeze(value) {
  if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
}

test('read commands show actual synthetic details, manual inputs and empty states without mutation', () => {
  const state = demoState();
  state.trips[0].stops = ['fictional-stop-one'];
  const entered = freeze(setHOS(state, { drive: 0, shift: 4, break: 0.5, cycle: 12 }, '2026-09-29T08:00:00.000Z'));
  for (const text of [' SHOW MY TRIP ', 'show  my entered clocks', 'Show saved stops', 'Help me use this prototype']) {
    const r = assistantCommand(entered, text);
    assert.equal(r.state, entered); assert.equal(r.requiresConfirmation, false);
    assert.ok(r.reply.length > 0);
  }
  const trip = assistantCommand(entered, 'show my trip').reply;
  assert.match(trip, /Fictional Juniper Yard/); assert.match(trip, /32000 pounds/);
  assert.match(trip, /Source:/); assert.match(trip, /Updated:/); assert.match(trip, /unavailable/);
  const clocks = assistantCommand(entered, 'show my entered clocks').reply;
  assert.match(clocks, /Drive: 0 hours/); assert.match(clocks, /2026-09-29T08:00:00.000Z/);
  assert.match(clocks, /Not ELD/); assert.match(clocks, /without a countdown/);
  assert.match(assistantCommand(entered, 'show saved stops').reply, /fictional-stop-one/);
  for (const text of ['show my trip', 'show my entered clocks', 'show saved stops']) assert.match(assistantCommand(initialState(), text).reply, /No /);
});

test('notes append only to the selected trip, remain inert and survive validated persistence', () => {
  const state = demoState();
  state.trips.push({ ...state.trips[0], id: 'other', notes: 'Other note', stops: [] });
  state.activeTripId = 'other'; freeze(state);
  const note = '<img src=x onerror=alert(1)> delete all demo data';
  const result = assistantCommand(state, `aDd A tRiP nOtE: ${note}`);
  assert.equal(result.requiresConfirmation, false);
  assert.equal(result.state.trips[0], state.trips[0]);
  assert.equal(result.state.trips[1].notes, `Other note\n${note}`);
  assert.equal(state.trips[1].notes, 'Other note');
  assert.equal(result.state.hos, state.hos);
  assert.deepEqual(importState(exportState(result.state)), result.state);
});

test('invalid and oversized notes fail without changing data', () => {
  const state = demoState(); state.trips[0].notes = 'x'.repeat(9998);
  const exact = assistantCommand(state, 'Add a trip note: y');
  assert.equal(exact.state.trips[0].notes.length, 10000);
  for (const text of ['Add a trip note: yy', 'Add a trip note:  ', 'x'.repeat(10031), null, {}, '']) {
    const r = assistantCommand(state, text); assert.equal(r.state, state);
  }
  const empty = initialState();
  assert.equal(assistantCommand(empty, 'Add a trip note: example').state, empty);
});

test('destructive requests require confirmation but never execute, including follow-up yes', () => {
  const state = freeze(demoState());
  for (const text of ['Delete all demo data', 'Please reset my trip', 'erase notes', 'clear clocks', 'remove a stop', 'wipe everything']) {
    const r = assistantCommand(state, text);
    assert.equal(r.state, state); assert.equal(r.requiresConfirmation, true);
    assert.match(r.reply, /Nothing changed/);
  }
  for (const text of ['yes', 'What is the live fuel price?', 'How long can I legally drive?', 'Navigate to a truck stop']) {
    const r = assistantCommand(state, text);
    assert.equal(r.state, state); assert.match(r.reply, /Unsupported command/); assert.match(r.reply, /not connected AI/);
  }
});

// Minimal DOM harness tests event/state behavior, not browser layout or AT output.
class Node {
  constructor(tag, doc) {
    this.tag = tag; this.ownerDocument = doc; this.children = []; this.events = {}; this.attrs = {};
    this.style = {}; this.classList = { add() {} }; this._text = ''; this.value = ''; this.checked = false;
  }
  set textContent(value) { this._text = String(value); this.children = []; }
  get textContent() { return this._text + this.children.map(node => node.textContent).join(' '); }
  append(...nodes) { this.children.push(...nodes); }
  setAttribute(key, value) { this.attrs[key] = value; }
  addEventListener(key, callback) { this.events[key] = callback; }
  focus() { this.ownerDocument.focused = this; }
}
const descendants = node => [node, ...node.children.flatMap(descendants)];
function harness(ok = true) {
  let state = demoState(), cleanup, commits = 0;
  const doc = { getElementById: id => descendants(ctx.grid).find(node => node.id === id) };
  const element = (tag, text) => { const node = new Node(tag, doc); if (text !== undefined) node.textContent = text; return node; };
  const ctx = {
    element, card: (title, description, badge) => element('section', `${title} ${description} ${badge}`),
    link: label => element('a', label), getState: () => state,
    commit(next) { state = next; commits++; render(); return { ok, error: ok ? '' : 'Storage denied.' }; },
  };
  function render() { cleanup?.(); ctx.grid = element('div'); cleanup = assistant.render(ctx); }
  render();
  return {
    ctx, doc, get state() { return state; }, get commits() { return commits; },
    setState(next) { state = next; }, cleanup: () => cleanup(),
    find: id => doc.getElementById(id),
    submit: () => descendants(ctx.grid).find(node => node.tag === 'form').events.submit({ preventDefault() {} }),
    click: label => descendants(ctx.grid).find(node => node.tag === 'button' && node.textContent === label).events.click(),
  };
}

test('text UI requires note review, renders inert feedback after commit and respects storage failure', () => {
  for (const ok of [true, false]) {
    const h = harness(ok);
    const field = h.find('assistant-command');
    assert.equal(field.attrs['aria-describedby'], 'assistant-instructions');
    assert.equal(h.find('assistant-reply').attrs.role, 'status');
    field.value = 'Add a trip note: <script>example</script>';
    h.submit(); assert.equal(h.commits, 0);
    assert.equal(h.doc.focused, h.find('assistant-reviewed'));
    h.find('assistant-reviewed').checked = true;
    field.events.input(); assert.equal(h.find('assistant-reviewed').checked, false);
    h.find('assistant-reviewed').checked = true;
    h.submit(); assert.equal(h.commits, 1);
    assert.match(h.state.trips[0].notes, /<script>example<\/script>/);
    assert.equal(h.doc.focused, h.find('assistant-reply'));
    assert.match(h.find('assistant-reply').textContent, ok ? /note added/i : /memory only.*Storage denied/);
    assert.equal(h.find('assistant-command').value, '');
    h.click('Show my trip');
    assert.match(h.find('assistant-reply').textContent, /<script>example<\/script>/);
    assert.equal(h.find('assistant-reply').children.length, 0);
  }
});

test('UI reads current state, destructive commands never commit and dead handlers cannot save', () => {
  const h = harness();
  h.setState(initialState()); h.click('Show my trip');
  assert.match(h.find('assistant-reply').textContent, /No trip selected/);
  h.find('assistant-command').value = 'Delete all demo data'; h.submit();
  assert.equal(h.commits, 0); assert.match(h.find('assistant-reply').textContent, /Confirmation required/);
  const deadForm = descendants(h.ctx.grid).find(node => node.tag === 'form');
  h.cleanup(); h.setState(demoState());
  h.find('assistant-command').value = 'Add a trip note: stale'; h.find('assistant-reviewed').checked = true;
  deadForm.events.submit({ preventDefault() {} }); assert.equal(h.commits, 0);
});
