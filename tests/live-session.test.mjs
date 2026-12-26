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
import { createLiveLocation, createWakeSession, liveReply, wakePhrase, LIVE_SESSION_MS, COMMAND_WINDOW_MS, DISTANCE_PAUSE_MS } from '../app/live-session.mjs';
import { createSpeechController } from '../app/voice.mjs';
import liveFeature from '../app/live.mjs';
import { demoState } from '../app/state.mjs';
import { exportState } from '../app/trips.mjs';
import { resolveLiveCommand, routeQuestion, mapRouteURL, mapLocationURL } from '../app/live-commands.mjs';
import { formatMiles } from '../app/distance.mjs';

function target(object = {}) {
  const listeners = new Map();
  return Object.assign(object, {
    addEventListener(k, fn) { if (!listeners.has(k)) listeners.set(k, new Set()); listeners.get(k).add(fn); },
    removeEventListener(k, fn) { listeners.get(k)?.delete(fn); },
    fire(k) { for (const fn of [...(listeners.get(k) || [])]) fn({ preventDefault() {} }); },
  });
}
function browser() {
  let clock = 1000000, nextId = 0, cancels = 0;
  const timers = new Map(), recognitions = [], spoken = [], watches = [], cleared = [], opened = [];
  const voices = [{ voiceURI: 'synthetic-voice', name: 'Synthetic English voice', lang: 'en-US', localService: true }];
  const schedule = (fn, delay, interval = false) => { const id = ++nextId; timers.set(id, { fn, at: clock + delay, interval, delay }); return id; };
  class Recognition {
    constructor() { recognitions.push(this); this.results = []; this.aborts = 0; }
    start() { this.onstart?.(); }
    abort() { this.aborts++; }
    stop() {}
    result(text, final = true) {
      const index = this.results.length;
      this.results.push(Object.assign([{ transcript: text }], { isFinal: final }));
      this.onresult?.({ resultIndex: index, results: this.results });
    }
  }
  const doc = target({ hidden: false });
  const env = target({ isSecureContext: true, document: doc, Date: { now: () => clock }, AbortController,
    setTimeout: (fn, delay) => schedule(fn, delay), clearTimeout: id => timers.delete(id),
    setInterval: (fn, delay) => schedule(fn, delay, true), clearInterval: id => timers.delete(id),
    SpeechRecognition: Recognition, SpeechSynthesisUtterance: class { constructor(text) { this.text = text; } },
    speechSynthesis: target({ getVoices: () => voices, speak(item) { spoken.push(item); }, cancel() { cancels++; } }),
    open(...args) { opened.push(args); },
    navigator: { geolocation: { watchPosition(success, failure, options) { watches.push({ success, failure, options }); return watches.length - 1; }, clearWatch(id) { cleared.push(id); } } },
  });
  doc.defaultView = env;
  function advance(ms) {
    const end = clock + ms;
    for (;;) {
      const entry = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!entry) break;
      const [id, timer] = entry; clock = timer.at;
      if (timer.interval) timer.at += timer.delay; else timers.delete(id);
      timer.fn();
    }
    clock = end;
  }
  return { env, doc, timers, recognitions, spoken, watches, cleared, opened, voices, advance, get cancels() { return cancels; },
    sample: (age = 0) => ({ coords: { latitude: 40, longitude: -90, accuracy: 35 }, timestamp: clock - age }),
  };
}

test('live GPS is opt-in, validates and copies samples, ages to stale, and clears watch ID zero', () => {
  const b = browser(), states = [], c = createLiveLocation(b.env, s => states.push(s));
  assert.equal(b.watches.length, 0); assert.equal(b.timers.size, 0);
  assert.equal(c.start(), false); assert.equal(b.watches.length, 0);
  assert.equal(c.start({ consent: true }), true); assert.equal(c.start({ consent: true }), false);
  assert.deepEqual(b.watches[0].options, { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 });
  const sample = b.sample(); b.watches[0].success(sample); sample.coords.latitude = 80;
  assert.equal(c.snapshot().sample.latitude, 40);
  b.advance(120001); assert.equal(c.snapshot().sample.status, 'stale');
  b.watches[0].success(b.sample()); assert.equal(c.snapshot().sample.status, 'available');
  c.stop(); assert.deepEqual(b.cleared, [0]); assert.equal(c.snapshot().sample, null); assert.equal(b.timers.size, 0);
  b.watches[0].success(b.sample()); b.watches[0].failure({ code: 1 }); assert.equal(c.snapshot().sample, null);
  assert.equal(states.at(-1).running, false);
});

test('GPS handles unavailable/denied/timed-out/invalid data without substituting demo data', () => {
  for (const error of [{ code: 1 }, { code: 2 }, { code: 3 }]) {
    const b = browser(), c = createLiveLocation(b.env); c.start({ consent: true });
    b.watches[0].failure(error); assert.equal(c.snapshot().running, false); assert.equal(c.snapshot().sample, null); assert.deepEqual(b.cleared, [0]);
  }
  for (const sample of [{ coords: { latitude: 91 }, timestamp: 1 }, { coords: { latitude: 0, longitude: 0, accuracy: 1 }, timestamp: 2000000 }]) {
    const b = browser(), c = createLiveLocation(b.env); c.start({ consent: true }); b.watches[0].success(sample);
    assert.equal(c.snapshot().running, false); assert.equal(c.snapshot().sample, null);
  }
  for (const setting of ['insecure', 'hidden', 'unsupported']) {
    const b = browser(); if (setting === 'insecure') b.env.isSecureContext = false;
    if (setting === 'hidden') b.doc.hidden = true;
    if (setting === 'unsupported') delete b.env.navigator.geolocation;
    assert.equal(createLiveLocation(b.env).start({ consent: true }), false); assert.equal(b.watches.length, 0);
  }
});

test('GPS ignores older samples, preserves last valid fix, ends after ten minutes, and handles synchronous denial', () => {
  const b = browser(), c = createLiveLocation(b.env); c.start({ consent: true });
  b.watches[0].success(b.sample()); b.watches[0].success({ ...b.sample(100), coords: { latitude: 41, longitude: -90, accuracy: 2 } });
  assert.equal(c.snapshot().sample.latitude, 40);
  b.advance(LIVE_SESSION_MS); assert.equal(c.snapshot().running, false); assert.equal(c.snapshot().sample, null);
  b.env.navigator.geolocation.watchPosition = (_, fail) => { fail({ code: 1 }); return 42; };
  assert.equal(c.start({ consent: true }), false); assert.ok(b.cleared.includes(42)); assert.equal(b.timers.size, 0);
});

test('phrase matching is anchored; read-only commands never mutate state or disclose coordinates to speech', () => {
  assert.equal(wakePhrase('Hey Malik, show my trip.'), 'show my trip.');
  assert.equal(wakePhrase('hey, malik!'), '');
  for (const text of ['someone said hey Malik show my trip', 'hey malika', 'show my trip', null, 'x'.repeat(1001)]) assert.equal(wakePhrase(text), null);
  const state = demoState(), before = exportState(state);
  for (const command of ['add a trip note: surprise', 'delete all demo data', 'yes', '<img src=x>', 'show my trip', 'show saved stops', 'show my entered clocks', 'where am i']) assert.ok(liveReply(state, command, null));
  assert.equal(exportState(state), before);
  const b = browser(), c = createLiveLocation(b.env); c.start({ consent: true }); b.watches[0].success(b.sample());
  const reply = liveReply(state, 'where am i', c.snapshot()); assert.match(reply, /accuracy is 0.022 miles/); assert.doesNotMatch(reply, /latitude|longitude|-90/);
  b.advance(120001); assert.match(liveReply(state, 'where am i', c.snapshot()), /over two minutes/); c.stop();
});

test('wake voice never starts without consent or capability, including hidden and insecure pages', () => {
  const b = browser(), c = createWakeSession(b.env);
  assert.equal(b.recognitions.length, 0); assert.equal(b.timers.size, 0);
  for (const consent of [false, undefined, 'true', 1]) assert.equal(c.start({ consent }), false);
  assert.equal(b.recognitions.length, 0);
  b.doc.hidden = true; assert.equal(c.start({ consent: true }), false);
  b.doc.hidden = false; b.env.isSecureContext = false; assert.equal(c.start({ consent: true }), false);
  b.env.isSecureContext = true; delete b.env.SpeechRecognition; assert.equal(c.start({ consent: true }), false);
});

test('continuous recognition requires wake phrase, deduplicates finals and supports bounded two-part commands', () => {
  const b = browser(), commands = [], c = createWakeSession(b.env, { onCommand: text => { commands.push(text); return 'Synthetic reply'; } });
  c.start({ consent: true }); const r = b.recognitions[0]; assert.equal(r.continuous, true);
  r.result('show my trip'); r.result('Hey Malik, ignored interim', false); assert.deepEqual(commands, []);
  r.result('Hey Malik, show my trip'); r.onresult({ resultIndex: 2, results: r.results }); assert.deepEqual(commands, ['show my trip']);
  r.result('Hey Malik'); b.advance(COMMAND_WINDOW_MS - 1); r.result('show saved stops'); assert.equal(commands.at(-1), 'show saved stops');
  r.result('Hey Malik'); b.advance(COMMAND_WINDOW_MS + 1); r.result('expired command'); assert.equal(commands.length, 2);
  r.result('Hey Malik, stop listening'); assert.equal(r.aborts, 1); assert.equal(b.timers.size, 0);
});

test('speech errors and natural endings require explicit restart and ignore saved callbacks', () => {
  for (const error of ['not-allowed', 'service-not-allowed', 'network', 'no-speech', 'audio-capture', 'aborted']) {
    const b = browser(), commands = [], states = [], c = createWakeSession(b.env, { onCommand: t => commands.push(t), onState: s => states.push(s) });
    c.start({ consent: true }); const r = b.recognitions[0], late = r.onresult, lateEnd = r.onend;
    r.onerror({ error }); late({ resultIndex: 0, results: [Object.assign([{ transcript: 'Hey Malik show my trip' }], { isFinal: true })] }); lateEnd();
    b.advance(10000); assert.deepEqual(commands, []); assert.equal(b.recognitions.length, 1); assert.equal(states.at(-1).running, false); assert.equal(b.timers.size, 0);
  }
  const b = browser(), c = createWakeSession(b.env); c.start({ consent: true }); b.recognitions[0].onend(); b.advance(10000);
  assert.equal(b.recognitions.length, 1); assert.equal(b.timers.size, 0);
  c.start({ consent: true }); assert.equal(b.recognitions.length, 2); c.stop();
});

test('read-aloud waits for microphone end, rejects queued results and resumes only after reply completes', () => {
  const b = browser(), commands = [], c = createWakeSession(b.env, { onCommand: t => { commands.push(t); return 'Synthetic reply'; } });
  c.start({ consent: true, readAloud: true }); const r = b.recognitions[0], lateResult = r.onresult;
  r.result('Hey Malik, show my trip'); assert.equal(r.aborts, 1); assert.equal(b.spoken.length, 0);
  lateResult({ resultIndex: 1, results: [r.results[0], Object.assign([{ transcript: 'Hey Malik show saved stops' }], { isFinal: true })] });
  assert.equal(commands.length, 1);
  r.onend(); assert.equal(b.spoken.length, 1); assert.equal(b.recognitions.length, 1);
  const utterance = b.spoken[0], lateError = utterance.onerror;
  utterance.onend(); b.advance(349); assert.equal(b.recognitions.length, 1); b.advance(1); assert.equal(b.recognitions.length, 2);
  lateError(); b.recognitions[1].result('Hey Malik, show saved stops'); assert.equal(commands.length, 2);
  c.stop(); assert.equal(b.timers.size, 0);
});

test('missing microphone-end or speaker-end times out instead of leaving a restart loop', () => {
  for (const microphoneEnded of [false, true]) {
    const b = browser(), states = [], c = createWakeSession(b.env, { onCommand: () => 'Synthetic reply', onState: s => states.push(s) });
    c.start({ consent: true, readAloud: true }); b.recognitions[0].result('Hey Malik show my trip');
    if (microphoneEnded) b.recognitions[0].onend();
    b.advance(90001); assert.equal(states.at(-1).running, false); assert.equal(b.recognitions.length, 1); assert.equal(b.timers.size, 0);
  }
});

test('stop and original ten-minute expiry cancel pending TTS resumes; hidden callbacks cannot run', () => {
  for (const finish of ['stop', 'hidden', 'deadline']) {
    const b = browser(), commands = [], c = createWakeSession(b.env, { onCommand: t => { commands.push(t); return 'Reply'; } });
    c.start({ consent: true, readAloud: true }); const r = b.recognitions[0];
    r.result('Hey Malik, show my trip'); r.onend(); const late = b.spoken[0].onend;
    if (finish === 'stop') c.stop(); if (finish === 'hidden') b.doc.hidden = true; if (finish === 'deadline') b.advance(LIVE_SESSION_MS);
    late(); b.advance(1000); assert.equal(b.recognitions.length, 1); assert.equal(b.timers.size, 0); assert.equal(commands.length, 1);
  }
});

test('push-to-talk and Hey Malik exchange audio ownership; inactive cleanup cannot cancel the other reply', () => {
  const b = browser(), old = createSpeechController(b.env), wake = createWakeSession(b.env, { onCommand: () => 'Reply' });
  old.start({ consent: true }); const first = b.recognitions[0]; wake.start({ consent: true }); assert.equal(first.aborts, 1);
  const second = b.recognitions[1]; old.start({ consent: true }); assert.equal(second.aborts, 1);
  wake.start({ consent: true, readAloud: true }); assert.equal(b.recognitions[2].aborts, 1);
  b.recognitions[3].result('Hey Malik, show my trip'); b.recognitions[3].onend();
  const cancels = b.cancels; old.cancel(); old.stopSpeaking(); assert.equal(b.cancels, cancels);
  wake.stop(); assert.equal(b.cancels, cancels + 1);
});

class Node {
  constructor(tag, doc, text = '') { target(this); this.tag = tag; this.ownerDocument = doc; this.textContent = text; this.children = []; this.style = {}; this.attrs = {}; this.checked = false; this.classList = { add() {} }; }
  append(...nodes) { this.children.push(...nodes); }
  setAttribute(k, v) { this.attrs[k] = v; }
  all() { return [this, ...this.children.flatMap(n => n.all())]; }
}
function mount() {
  const b = browser(), state = demoState(), before = exportState(state), grid = new Node('div', b.doc);
  const element = (tag, text) => new Node(tag, b.doc, text);
  const cleanup = liveFeature.render({ grid, element, card: (title, text) => element('section', `${title} ${text}`), getState: () => state, commit() { throw Error('Live device data must never be committed'); } });
  const get = id => grid.all().find(n => n.id === id), click = id => get(id).fire('click');
  function enable() { get('live-voice-consent').checked = true; get('live-voice-consent').fire('change'); click('live-voice-start'); }
  return { ...b, get, click, enable, cleanup, unchanged() { assert.equal(exportState(state), before); } };
}

test('UI provides live coordinates, text fallback, explicit consent and stop/clear without persistence', () => {
  const h = mount(); assert.equal(h.recognitions.length, 0); assert.equal(h.watches.length, 0);
  assert.equal(h.get('live-voice-start').disabled, true); assert.match(h.get('live-voice-disclosure').textContent, /ALL captured audio/);
  h.click('live-shortcut-0'); assert.match(h.get('live-reply').textContent, /No live location/);
  h.click('live-location-start'); h.watches[0].success(h.sample()); assert.match(h.get('live-location-details').textContent, /Latitude 40.00000/);
  h.enable(); h.recognitions[0].result('Hey Malik, where am I'); assert.match(h.get('live-reply').textContent, /accuracy is 0.022 miles/);
  h.click('live-stop-all'); assert.equal(h.get('live-location-details').textContent, ''); assert.equal(h.get('live-voice-consent').checked, false);
  assert.equal(h.recognitions[0].aborts, 1); assert.deepEqual(h.cleared, [0]); h.unchanged(); h.cleanup();
});

test('visibility, pagehide, navigation and consent withdrawal stop device sessions without automatic resume', () => {
  for (const event of ['visibilitychange', 'pagehide', 'cleanup', 'consent']) {
    const h = mount(); h.click('live-location-start'); h.enable(); const late = h.recognitions[0].onresult;
    if (event === 'visibilitychange') { h.doc.hidden = true; h.doc.fire(event); }
    if (event === 'pagehide') h.env.fire(event);
    if (event === 'cleanup') h.cleanup();
    if (event === 'consent') { h.get('live-voice-consent').checked = false; h.get('live-voice-consent').fire('change'); }
    assert.equal(h.recognitions[0].aborts, 1);
    const previous = h.get('live-reply').textContent;
    late({ resultIndex: 0, results: [Object.assign([{ transcript: 'Hey Malik show my trip' }], { isFinal: true })] });
    h.doc.hidden = false; h.doc.fire('visibilitychange'); assert.equal(h.recognitions.length, 1); assert.equal(h.get('live-reply').textContent, previous);
    if (event !== 'consent') assert.deepEqual(h.cleared, [0]);
    h.unchanged(); h.cleanup(); assert.equal(h.timers.size, 0);
  }
});

test('distance question recognizes the reported Duluth-to-Los-Angeles example without an activation prompt', () => {
  const question = 'Tell me how far is Duluth, Georgia to Los Angeles, California?';
  const expected = { origin: 'Duluth, Georgia', destination: 'Los Angeles, California' };
  assert.deepEqual(routeQuestion(question), expected);
  for (const text of [question, 'How far is it from Duluth, Georgia to Los Angeles, California?', 'What is the distance between Duluth, Georgia and Los Angeles, California?']) {
    const answer = resolveLiveCommand(demoState(), text, null);
    assert.deepEqual(answer.route, expected);
    assert.match(answer.reply, /Driving mileage is unavailable/);
    assert.doesNotMatch(answer.reply, /Hey Malik|Say |\d+ miles/);
  }
  assert.doesNotMatch(liveReply(demoState(), 'What is the weather?', null), /Hey Malik|Say /);
});

test('pickup and drop-off questions use the selected trip and disclose demo provenance', () => {
  const state = demoState(), before = exportState(state), trip = state.trips.find(t => t.id === state.activeTripId);
  for (const text of ['Where is my pickup?', 'Tell me my pickup location', 'What is my pickup address?']) {
    const answer = liveReply(state, text, null); assert.ok(answer.includes(trip.origin)); assert.match(answer, /fictional/);
  }
  for (const text of ['Where is my drop-off?', 'What is my delivery location?', 'Where am I delivering?']) assert.ok(liveReply(state, text, null).includes(trip.destination));
  const both = liveReply(state, 'What are my pickup and drop off locations?', null);
  assert.ok(both.includes(trip.origin)); assert.ok(both.includes(trip.destination));
  assert.match(liveReply({ trips: [], activeTripId: null }, 'Where is my pickup?', null), /No trip is selected/);
  assert.equal(exportState(state), before);
});

test('location and selected-trip route endpoints resolve explicitly without speaking coordinates', () => {
  const state = demoState(), b = browser(), gps = createLiveLocation(b.env);
  assert.match(resolveLiveCommand(state, 'How far is here to Los Angeles?', gps.snapshot()).reply, /Start live location/);
  gps.start({ consent: true }); b.watches[0].success(b.sample());
  const answer = resolveLiveCommand(state, 'How far is here to my dropoff?', gps.snapshot());
  assert.equal(answer.route.origin, '40,-90'); assert.equal(answer.route.destination, state.trips[0].destination);
  assert.match(answer.reply, /fictional/); assert.doesNotMatch(answer.reply, /40|-90/);
  gps.stop();
});

test('miles conversion covers small and large accuracy values without displaying rounded zero for a nonzero sample', () => {
  assert.equal(formatMiles(180), '0.112 miles'); assert.equal(formatMiles(35), '0.022 miles');
  assert.equal(formatMiles(1609.344), '1 miles'); assert.equal(formatMiles(1609344), '1000 miles');
  assert.equal(formatMiles(0.5), 'less than 0.001 miles'); assert.equal(formatMiles(0), '0 miles');
  for (const input of [-1, Infinity, NaN, '180']) assert.throws(() => formatMiles(input));
});

test('map links encode endpoints and refuse stale, invalid or excessively long locations', () => {
  const url = new URL(mapRouteURL('Duluth, Georgia', 'Los Angeles, California'));
  assert.equal(url.origin, 'https://www.google.com'); assert.equal(url.searchParams.get('origin'), 'Duluth, Georgia');
  assert.equal(url.searchParams.get('destination'), 'Los Angeles, California');
  assert.equal(mapRouteURL('', 'Destination'), null); assert.equal(mapRouteURL('x'.repeat(201), 'Destination'), null);
  assert.equal(mapRouteURL('漢'.repeat(200), '漢'.repeat(200)), null);
  assert.equal(mapRouteURL('\ud800', 'Destination'), null);
  const encoded = new URL(mapRouteURL('javascript:alert(1)', 'A&B #stop'));
  assert.equal(encoded.origin, 'https://www.google.com'); assert.equal(encoded.searchParams.get('destination'), 'A&B #stop');
  assert.equal(mapLocationURL({ status: 'stale', latitude: 40, longitude: -90 }), null);
  assert.equal(mapLocationURL({ status: 'available', latitude: 91, longitude: 0 }), null);
});

test('wake phrase followed by the distance question updates route fields but never opens a map automatically', () => {
  const h = mount(); h.enable(); const rec = h.recognitions[0]; rec.result('Hey Malik'); h.advance(10000);
  rec.result('Tell me how far is Duluth, Georgia to Los Angeles, California');
  h.advance(DISTANCE_PAUSE_MS);
  assert.equal(h.get('live-route-origin').value, 'Duluth, Georgia');
  assert.equal(h.get('live-route-destination').value, 'Los Angeles, California');
  assert.match(h.get('live-heard').textContent, /Tell me how far/); assert.equal(h.opened.length, 0);
  assert.doesNotMatch(h.get('live-reply').textContent, /Hey Malik/);
  h.click('live-route-map'); assert.equal(h.opened.length, 1);
  assert.equal(new URL(h.opened[0][0]).searchParams.get('destination'), 'Los Angeles, California');
  assert.equal(h.opened[0][2], 'noopener,noreferrer'); assert.equal(rec.aborts, 1);
  h.unchanged(); h.cleanup(); assert.equal(h.get('live-heard').textContent, '');
});

test('position map uses current fresh coordinates only after click and becomes unavailable on stop', () => {
  const h = mount(); h.click('live-location-map'); assert.equal(h.opened.length, 0);
  h.click('live-location-start'); h.watches[0].success(h.sample());
  assert.match(h.get('live-location-details').textContent, /0.022 miles/); assert.doesNotMatch(h.get('live-location-details').textContent, /meters/);
  h.click('live-location-map'); assert.equal(h.opened.length, 1);
  assert.equal(new URL(h.opened[0][0]).searchParams.get('query'), '40,-90');
  h.click('live-location-stop'); h.click('live-location-map'); assert.equal(h.opened.length, 1); h.cleanup();
});

test('selected browser voice is applied to preview and wake replies, with consent and no silent voice fallback', () => {
  const h = mount(); h.get('live-browser-voice').value = 'synthetic-voice';
  h.click('live-voice-preview'); assert.equal(h.spoken.length, 0);
  h.get('live-voice-consent').checked = true; h.get('live-voice-consent').fire('change');
  h.click('live-voice-preview'); assert.equal(h.spoken[0].voice, h.voices[0]);
  h.get('live-read-aloud').checked = true; h.enable(); const rec = h.recognitions[0]; rec.result('Hey Malik show my trip'); rec.onend();
  assert.equal(h.spoken[1].voice, h.voices[0]); assert.equal(h.spoken[1].lang, 'en-US');
  h.spoken[1].onend(); h.advance(350);
  h.recognitions[1].result('Where is my pickup?'); assert.match(h.get('live-reply').textContent, /Pickup:/);
  h.cleanup();
  const b = browser(), states = [], c = createWakeSession(b.env, { onState: s => states.push(s) });
  assert.equal(c.start({ consent: true, readAloud: true, voiceURI: 'missing' }), false);
  assert.equal(b.recognitions.length, 0); assert.match(states.at(-1).message, /unavailable/);
});

test('current-position distance phrasing resolves fresh GPS and requests location when it is stopped', () => {
  for (const question of ['How far am I from Los Angeles, California?', 'How far am I to Los Angeles, California?', 'How far is Los Angeles, California from me?']) {
    assert.deepEqual(routeQuestion(question), { origin: 'here', destination: 'Los Angeles, California' });
    assert.match(resolveLiveCommand(demoState(), question, null).reply, /Start live location/);
    const answer = resolveLiveCommand(demoState(), question, { running: true, sample: { status: 'available', latitude: 40, longitude: -90 } });
    assert.deepEqual(answer.route, { origin: '40,-90', destination: 'Los Angeles, California' });
    assert.doesNotMatch(answer.reply, /40|-90/);
  }
});

test('split distance speech keeps listening through the destination instead of aborting after how far am I', () => {
  const b = browser(), commands = [], heard = [], c = createWakeSession(b.env, { onCommand: t => { commands.push(t); return 'Reply'; }, onHeard: t => heard.push(t) });
  c.start({ consent: true, readAloud: true }); const rec = b.recognitions[0];
  rec.result('Hey Malik'); rec.result('how far am I'); b.advance(3000);
  assert.equal(rec.aborts, 0); assert.equal(b.spoken.length, 0); assert.deepEqual(commands, []);
  rec.result('from Los Angeles'); b.advance(500); rec.result('California');
  b.advance(DISTANCE_PAUSE_MS - 1); assert.deepEqual(commands, []); b.advance(1);
  assert.deepEqual(commands, ['how far am I from Los Angeles California']);
  assert.equal(rec.aborts, 1); assert.equal(heard.at(-1), commands[0]);
  rec.onend(); assert.equal(b.spoken.length, 1); c.stop(); assert.equal(b.timers.size, 0);
});

test('interim continuations delay distance replies and duplicate finals do not repeat endpoints', () => {
  const b = browser(), commands = [], c = createWakeSession(b.env, { onCommand: t => commands.push(t) });
  c.start({ consent: true }); const rec = b.recognitions[0];
  rec.result('Hey Malik how far is Duluth Georgia'); rec.result('to Los Angeles');
  rec.onresult({ resultIndex: 1, results: rec.results });
  rec.result('California', false); b.advance(2000); assert.deepEqual(commands, []);
  const i = rec.results.length - 1; rec.results[i].isFinal = true;
  rec.onresult({ resultIndex: i, results: rec.results }); b.advance(DISTANCE_PAUSE_MS);
  assert.deepEqual(commands, ['how far is Duluth Georgia to Los Angeles California']); c.stop();
});

test('incomplete distance times out with a clarification and stop/error/deadline cancel queued replies', () => {
  const b = browser(), replies = [], c = createWakeSession(b.env, { onCommand: t => liveReply(demoState(), t, null), onReply: t => replies.push(t) });
  c.start({ consent: true }); b.recognitions[0].result('Hey Malik how far am I'); b.advance(COMMAND_WINDOW_MS);
  assert.equal(replies.length, 1); assert.match(replies[0], /complete distance question/); assert.doesNotMatch(replies[0], /Hey Malik/); c.stop();
  for (const finish of ['stop', 'spoken-stop', 'error', 'end', 'hidden', 'deadline']) {
    const b = browser(), commands = [], c = createWakeSession(b.env, { onCommand: t => commands.push(t) });
    c.start({ consent: true }); if (finish === 'deadline') b.advance(LIVE_SESSION_MS - 500);
    const rec = b.recognitions[0]; rec.result('Hey Malik how far am I');
    if (finish === 'stop') c.stop();
    if (finish === 'spoken-stop') rec.result('stop listening');
    if (finish === 'error') rec.onerror({ error: 'network' });
    if (finish === 'end') rec.onend();
    if (finish === 'hidden') b.doc.hidden = true;
    b.advance(COMMAND_WINDOW_MS + 1); assert.deepEqual(commands, []); assert.equal(b.timers.size, 0);
  }
});

test('connected replies wait for microphone end, keep follow-up listening and never use browser TTS', async () => {
  const b = browser(), calls = [], replies = [];
  const c = createWakeSession(b.env, { onReply: text => replies.push(text), onCommand: () => assert.fail('No local fallback') });
  c.start({ consent: true, readAloud: true, remote: async (text, signal) => { calls.push({ text, signal }); return { reply: 'A provider result in miles.' }; } });
  const rec = b.recognitions[0]; rec.result('Hey Malik'); rec.result('where am I');
  assert.equal(rec.aborts, 1); assert.equal(calls.length, 0);
  await rec.onend(); assert.equal(calls.length, 1); assert.deepEqual(replies, ['A provider result in miles.']);
  assert.equal(b.spoken.length, 0); b.advance(350);
  const followup = b.recognitions[1]; followup.result('show my trip'); await followup.onend();
  assert.equal(calls[1].text, 'show my trip'); c.stop(); assert.equal(b.timers.size, 0);
});

test('stopping or hiding during a remote answer discards late results and aborts the request', async () => {
  for (const action of ['stop', 'hidden']) {
    const b = browser(), replies = []; let resolve, signal;
    const c = createWakeSession(b.env, { onReply: value => replies.push(value) });
    c.start({ consent: true, remote: (_, incoming) => { signal = incoming; return new Promise(done => { resolve = done; }); } });
    const rec = b.recognitions[0]; rec.result('Hey Malik where am I'); const ended = rec.onend();
    if (action === 'stop') c.stop(); else b.doc.hidden = true;
    resolve({ reply: 'Late private result', audio: 'unused' }); await ended;
    assert.deepEqual(replies, []); assert.equal(signal.aborted, true); assert.equal(b.spoken.length, 0);
    b.advance(1000); assert.equal(b.recognitions.length, 1); assert.equal(b.timers.size, 0);
  }
});

test('remote voice failure preserves the grounded reply and stops without automatic retry', async () => {
  const b = browser(), replies = [], states = []; let calls = 0;
  const c = createWakeSession(b.env, { onReply: text => replies.push(text), onState: value => states.push(value) });
  c.start({ consent: true, readAloud: true, remote: async () => { calls++; return { reply: 'TomTom distance: 100 miles.', voice_error: 'Usage review required.' }; } });
  const rec = b.recognitions[0]; rec.result('Hey Malik show my trip'); await rec.onend(); b.advance(10000);
  assert.deepEqual(replies, ['TomTom distance: 100 miles.']); assert.equal(calls, 1); assert.equal(b.recognitions.length, 1);
  assert.equal(states.at(-1).running, false); assert.match(states.at(-1).message, /Usage review/); assert.equal(b.spoken.length, 0);
});

test('connected controls default off and unmount cancels a pending lookup without changing saved data', async () => {
  const h = mount(); let signal, resolve; const calls = [];
  h.env.fetch = async (url, options) => {
    calls.push(url);
    if (url === '/api/status') return { ok: true, json: async () => ({ ready: true, csrf: 'test' }) };
    signal = options.signal; return new Promise(done => { resolve = done; });
  };
  assert.notEqual(h.get('connected-consent').checked, true); assert.equal(calls.length, 0);
  h.click('connected-ask'); await Promise.resolve(); assert.equal(calls.length, 0);
  h.get('connected-consent').checked = true; h.get('connected-question').value = 'show my trip'; h.click('connected-ask');
  for (let i = 0; i < 8; i++) await Promise.resolve();
  assert.deepEqual(calls, ['/api/status', '/api/turn']); h.cleanup(); assert.equal(signal.aborted, true);
  resolve({ ok: true, json: async () => ({ reply: 'Discard this late answer' }) });
  for (let i = 0; i < 8; i++) await Promise.resolve();
  assert.equal(h.get('live-reply').textContent, 'Device session cleared.'); h.unchanged();
});
