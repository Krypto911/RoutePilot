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
import voice, { speechSupport, createSpeechController } from '../app/voice.mjs';
import { demoState } from '../app/state.mjs';

function browser(prefix = false) {
  const instances = [], spoken = [];
  let cancels = 0;
  class Recognition {
    constructor() { instances.push(this); this.starts = this.stops = this.aborts = 0; }
    start() { this.starts++; }
    stop() { this.stops++; }
    abort() { this.aborts++; }
    result(text, isFinal = true) { this.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript: text }], { isFinal })] }); }
  }
  const env = {
    [prefix ? 'webkitSpeechRecognition' : 'SpeechRecognition']: Recognition,
    SpeechSynthesisUtterance: class { constructor(text) { this.text = text; } },
    speechSynthesis: { speak(item) { spoken.push(item); }, cancel() { cancels++; } },
    listeners: {}, addEventListener(key, fn) { this.listeners[key] = fn; }, removeEventListener(key) { delete this.listeners[key]; },
  };
  return { env, instances, spoken, get cancels() { return cancels; } };
}

test('explicit boolean consent only; construction and unsupported environments never start audio', () => {
  assert.deepEqual(speechSupport({}), { recognition: false, synthesis: false });
  assert.deepEqual(speechSupport({ SpeechRecognition: {}, speechSynthesis: {} }), { recognition: false, synthesis: false });
  for (const prefix of [false, true]) {
    const b = browser(prefix), errors = [];
    const c = createSpeechController(b.env, { onError: e => errors.push(e) });
    assert.equal(b.instances.length, 0); assert.equal(b.cancels, 0);
    for (const options of [undefined, null, {}, { consent: false }, { consent: 'true' }, { consent: 1 }]) assert.equal(c.start(options), false);
    assert.equal(b.instances.length, 0); assert.match(errors[0], /external/);
    assert.equal(c.start({ consent: true }), true); assert.equal(b.instances.length, 1);
    assert.equal(b.instances[0].continuous, false); assert.equal(b.instances[0].interimResults, false);
    assert.equal(c.start({ consent: true }), false); assert.equal(b.instances.length, 1);
    c.cancel(); assert.equal(b.instances[0].aborts, 1);
  }
  const errors = [];
  const c = createSpeechController({}, { onError: e => errors.push(e) });
  assert.equal(c.start({ consent: true }), false); assert.equal(c.speak('Synthetic reply'), false);
  assert.equal(errors.length, 2); c.stop(); c.cancel(); c.stopSpeaking();
});

test('stop permits final result; final results deduplicate; cancellation suppresses queued callbacks and never restarts', () => {
  const b = browser(), texts = [], states = [];
  const c = createSpeechController(b.env, { onText: t => texts.push(t), onState: s => states.push(s) });
  c.start({ consent: true }); const r = b.instances[0]; r.onstart();
  r.result('interim', false); assert.deepEqual(texts, []);
  c.stop(); assert.equal(r.stops, 1); c.stop(); assert.equal(r.stops, 1);
  r.result('Show my trip'); r.result('Show my trip'); assert.deepEqual(texts, ['Show my trip']);
  const lateResult = r.onresult, lateStart = r.onstart, lateEnd = r.onend;
  c.cancel(); const snapshot = [...states];
  lateResult({ results: [Object.assign([{ transcript: 'late' }], { isFinal: true })] }); lateStart(); lateEnd();
  assert.deepEqual(texts, ['Show my trip']); assert.deepEqual(states, snapshot); assert.equal(r.onresult, null);
  c.start({ consent: true }); b.instances[1].onend();
  assert.equal(states.at(-1), 'idle'); assert.equal(b.instances.length, 2);
});

test('permission, service and startup failures report text fallback and allow only explicit retry', () => {
  for (const reason of ['not-allowed', 'service-not-allowed', 'audio-capture', 'no-speech', 'network', 'aborted', 'unknown']) {
    const b = browser(), errors = [], states = [];
    const c = createSpeechController(b.env, { onError: e => errors.push(e), onState: s => states.push(s) });
    c.start({ consent: true }); const r = b.instances[0]; const end = r.onend;
    r.onerror({ error: reason }); end();
    assert.equal(states.at(-1), 'error'); assert.match(errors[0], /text/i); assert.equal(b.instances.length, 1);
    assert.equal(r.aborts, 1); assert.equal(r.onresult, null);
    c.start({ consent: true }); assert.equal(b.instances.length, 2);
  }
  const b = browser(), errors = [];
  b.env.SpeechRecognition.prototype.start = () => { throw new Error('synthetic failure'); };
  const c = createSpeechController(b.env, { onError: e => errors.push(e) });
  assert.equal(c.start({ consent: true }), false); assert.match(errors[0], /Could not start/);
  assert.equal(b.instances[0].onresult, null); assert.equal(b.instances[0].aborts, 1);
});

test('read-aloud is explicit, replaces queued audio, cancels microphone and ignores late utterance events', () => {
  const b = browser(), states = [], errors = [];
  const c = createSpeechController(b.env, { onState: s => states.push(s), onError: e => errors.push(e) });
  assert.equal(b.spoken.length, 0); assert.equal(c.speak(''), false);
  c.start({ consent: true }); c.speak('Synthetic reply'); assert.equal(b.instances[0].aborts, 1);
  assert.equal(b.spoken[0].text, 'Synthetic reply'); const late = b.spoken[0].onerror;
  c.speak('New reply'); const snapshot = [...states]; late(); assert.deepEqual(states, snapshot);
  assert.equal(errors.length, 1); c.stopSpeaking(); assert.equal(b.spoken[1].onend, null); assert.ok(b.cancels >= 3);
});

// Minimal event harness: does not establish browser, mobile layout or assistive technology behavior.
class Node {
  constructor(tag, doc) { this.tag = tag; this.ownerDocument = doc; this.children = []; this.events = {}; this.attrs = {}; this.style = {}; this.value = ''; this.checked = false; this._text = ''; }
  set textContent(value) { this._text = String(value); this.children = []; }
  get textContent() { return this._text + this.children.map(n => n.textContent).join(' '); }
  append(...nodes) { this.children.push(...nodes); }
  setAttribute(key, value) { this.attrs[key] = value; }
  addEventListener(key, fn) { this.events[key] = fn; }
  focus() { this.ownerDocument.focused = this; }
}
const descendants = n => [n, ...n.children.flatMap(descendants)];
function ui(ok = true) {
  const b = browser(); let state = demoState(), cleanup, commits = 0;
  const doc = { defaultView: b.env, listeners: {}, addEventListener(k, fn) { this.listeners[k] = fn; }, removeEventListener(k) { delete this.listeners[k]; }, getElementById: id => descendants(ctx.grid).find(n => n.id === id) };
  const element = (tag, text) => { const node = new Node(tag, doc); if (text !== undefined) node.textContent = text; return node; };
  const ctx = { element, card: (title, detail) => element('section', `${title} ${detail}`), getState: () => state,
    commit(next) { state = next; commits++; render(); return { ok, error: ok ? '' : 'Storage denied.' }; },
  };
  function render() { cleanup?.(); ctx.grid = element('div'); cleanup = voice.render(ctx); }
  render();
  const find = id => doc.getElementById(id);
  const button = label => descendants(ctx.grid).find(n => n.tag === 'button' && n.textContent === label);
  return { b, ctx, doc, find, button, get commits() { return commits; }, get state() { return state; },
    click: label => button(label).events.click(), cleanup: () => cleanup(),
    review: () => descendants(ctx.grid).find(n => n.tag === 'label' && /I am safely stopped/.test(n.textContent)).children[0],
    consent() { find('voice-consent').checked = true; find('voice-consent').events.change(); },
  };
}

test('voice UI discloses processing, requires consent and review, and never runs recognized commands automatically', () => {
  for (const ok of [true, false]) {
    const h = ui(ok);
    assert.equal(h.b.instances.length, 0); assert.equal(h.button('Start talking').disabled, true);
    assert.match(h.find('voice-disclosure').textContent, /external service/);
    h.consent(); h.click('Start talking'); const r = h.b.instances[0];
    r.result('Add a trip note: <b>fictional</b>'); assert.equal(h.commits, 0);
    assert.equal(h.button('Run reviewed command').disabled, true);
    r.onend(); h.click('Run reviewed command'); assert.equal(h.commits, 0);
    h.review().checked = true; h.find('voice-draft').events.input(); assert.equal(h.review().checked, false);
    h.review().checked = true; h.click('Run reviewed command'); assert.equal(h.commits, 1);
    assert.match(h.state.trips[0].notes, /<b>fictional<\/b>/);
    assert.match(h.find('voice-reply').textContent, ok ? /note added/i : /memory only.*Storage denied/);
    assert.equal(h.find('voice-reply').children.length, 0);
    assert.equal(h.find('voice-consent').checked, false); assert.equal(h.find('voice-draft').value, '');
  }
});

test('text draft works without microphone, destructive requests do not commit, read-aloud supports mute/stop', () => {
  const h = ui();
  h.find('voice-draft').value = 'Delete all demo data'; h.review().checked = true; h.click('Run reviewed command');
  assert.equal(h.commits, 0); assert.match(h.find('voice-reply').textContent, /Confirmation required/);
  h.find('voice-draft').value = 'Show my trip'; h.click('Run reviewed command');
  assert.equal(h.b.instances.length, 0); assert.equal(h.b.spoken.length, 0);
  h.consent(); h.click('Read reply aloud'); assert.equal(h.b.spoken.length, 1);
  h.click('Stop read-aloud'); assert.ok(h.b.cancels > 0);
  const mute = descendants(h.ctx.grid).find(n => n.tag === 'label' && /Mute read-aloud/.test(n.textContent)).children[0];
  mute.checked = true; mute.events.change(); h.click('Read reply aloud'); assert.equal(h.b.spoken.length, 1);
});

test('revoking consent, hiding page and navigating cancel speech and clear drafts; dead handlers cannot save', () => {
  const h = ui(); h.consent(); h.click('Start talking'); const r = h.b.instances[0], late = r.onresult;
  h.find('voice-draft').value = 'synthetic'; h.find('voice-consent').checked = false; h.find('voice-consent').events.change();
  assert.equal(r.aborts, 1); assert.equal(h.find('voice-draft').value, '');
  h.consent(); h.click('Start talking'); h.doc.hidden = true; h.doc.listeners.visibilitychange();
  assert.equal(h.b.instances[1].aborts, 1); assert.equal(h.find('voice-consent').checked, false);
  h.consent(); h.click('Start talking'); const deadRun = h.button('Run reviewed command');
  h.cleanup(); assert.equal(h.b.instances[2].aborts, 1); assert.deepEqual(h.doc.listeners, {}); assert.deepEqual(h.b.env.listeners, {});
  late({ results: [Object.assign([{ transcript: 'late' }], { isFinal: true })] });
  h.find('voice-draft').value = 'Add a trip note: stale'; h.review().checked = true; deadRun.events.click(); assert.equal(h.commits, 0);
});
