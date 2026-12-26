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
import { LIVE_SESSION_MS } from './live-location.mjs';
export { createLiveLocation, LIVE_SESSION_MS } from './live-location.mjs';
import { resolveLiveCommand, isDistanceQuestion, routeQuestion } from './live-commands.mjs';
import { selectVoice } from './speech-voices.mjs';
import { claimAudio, releaseAudio } from './audio-focus.mjs';
import { playConnectedAudio } from './connected.mjs';

export const COMMAND_WINDOW_MS = 15000;
export const DISTANCE_PAUSE_MS = 1200;
const now = env => env.Date?.now?.() ?? Date.now();
const recognitionType = env => typeof env.SpeechRecognition === 'function' ? env.SpeechRecognition : env.webkitSpeechRecognition;

export function wakePhrase(text) {
  if (typeof text !== 'string' || text.length > 1000) return null;
  const match = /^\s*hey[\s,]+malik\b[\s,:.!?—-]*(.*)$/i.exec(text);
  return match ? match[1].trim() : null;
}
const normalize = text => text.trim().toLowerCase().replace(/[.!?]+$/, '').replace(/\s+/g, ' ');
export function liveReply(state, text, location) {
  return resolveLiveCommand(state, text, location).reply;
}

/** Foreground phrase matching over browser speech, not an offline wake-word engine.
 * Natural service endings/errors require a new click. Only our deliberate TTS
 * pause resumes recognition, within the original ten-minute consent window.
 */
export function createWakeSession(env, { onCommand = () => '', onReply = () => {}, onState = () => {}, onHeard = () => {} } = {}) {
  let session = null;
  const focusOwner = () => stop('Voice stopped because another speech control was started.');
  const detach = rec => { rec.onstart = rec.onresult = rec.onerror = rec.onend = null; };
  const state = message => onState({ running: session !== null, message });
  function stop(message = 'Hey Malik listening is off.') {
    const old = session;
    session = null;
    if (old) {
      old.remoteController?.abort();
      for (const id of old.timers) env.clearTimeout(id);
      if (old.rec) { detach(old.rec); try { old.rec.abort(); } catch { message = 'Microphone cancellation failed. Close this page and check browser microphone permissions.'; } }
      if (old.utterance) {
        old.utterance.onend = old.utterance.onerror = null;
        try { env.speechSynthesis.cancel(); } catch { message = 'Audio cancellation failed. Close this page and check browser audio controls.'; }
      }
    }
    releaseAudio(env, focusOwner);
    state(message);
  }
  function valid(current) {
    if (session !== current) return false;
    if (env.document?.hidden || now(env) >= current.deadline) { stop('Voice session ended. Enable Hey Malik again when ready.'); return false; }
    return true;
  }
  function later(current, fn, delay) {
    const id = env.setTimeout(() => { current.timers.delete(id); if (valid(current)) fn(); }, delay);
    current.timers.add(id);
    return id;
  }
  function clearDistance(current) {
    if (current.distance?.timer != null) {
      env.clearTimeout(current.distance.timer);
      current.timers.delete(current.distance.timer);
    }
    current.distance = null;
  }
  function queueDistance(current, text, interim = false) {
    if (!valid(current)) return;
    const previous = current.distance;
    const question = previous ? `${previous.text.replace(/[.!?]+$/, '')} ${text.trim()}`.trim() : text.trim();
    if (question.length > 1000) { clearDistance(current); stop('Distance question too long. Please use the text controls.'); return; }
    const deadline = previous?.deadline ?? Math.min(current.deadline, now(env) + COMMAND_WINDOW_MS);
    clearDistance(current);
    const pending = { text: question, deadline, timer: null };
    current.distance = pending;
    current.armedUntil = 0;
    onHeard(question);
    state('Listening to the rest of your distance question…');
    // A final browser result ends one fragment, not necessarily the whole question.
    // Keep incomplete questions open; briefly settle complete routes for a state/city suffix.
    const remaining = Math.max(0, deadline - now(env));
    const delay = !interim && routeQuestion(question) ? Math.min(DISTANCE_PAUSE_MS, remaining) : remaining;
    pending.timer = later(current, () => {
      if (current.distance !== pending) return;
      clearDistance(current);
      answer(current, question);
    }, delay);
  }
  function answer(current, text) {
    if (!valid(current)) return;
    if (normalize(text) === 'stop listening') { stop(); return; }
    onHeard(text);
    if (current.remote) { answerRemote(current, text); return; }
    let reply;
    try { reply = onCommand(text); }
    catch { stop('The command could not run. Use the text controls.'); return; }
    if (!valid(current)) return;
    onReply(typeof reply === 'string' ? reply : 'No reply is available.');
    if (!current.readAloud || typeof reply !== 'string' || !reply) { current.armedUntil = now(env) + COMMAND_WINDOW_MS; state('Listening for a follow-up question for 15 seconds…'); return; }
    const rec = current.rec;
    current.replying = true;
    // Wait for microphone onend before emitting any speaker audio.
    detach(rec);
    const endTimeout = later(current, () => stop('Microphone did not stop in time. Read the text reply and start again.'), 2500);
    rec.onend = () => {
      if (!valid(current) || current.rec !== rec) return;
      detach(rec); current.rec = null;
      env.clearTimeout(endTimeout); current.timers.delete(endTimeout);
      try {
        const spoken = reply.length > 1200 ? reply.slice(0, 1200) + '. Full reply is on screen.' : reply;
        const utterance = new env.SpeechSynthesisUtterance(spoken);
        if (current.voiceURI) {
          const selected = selectVoice(env, current.voiceURI);
          if (!selected) { stop('The selected browser voice is no longer available. Choose another voice.'); return; }
          utterance.voice = selected; utterance.lang = selected.lang;
        }
        current.utterance = utterance;
        const speechTimeout = later(current, () => stop('Read-aloud timed out. Voice is off; the text reply remains available.'), 90000);
        utterance.onend = () => {
          if (!valid(current) || current.utterance !== utterance) return;
          utterance.onend = utterance.onerror = null; current.utterance = null;
          env.clearTimeout(speechTimeout); current.timers.delete(speechTimeout);
          current.armedUntil = now(env) + COMMAND_WINDOW_MS;
          later(current, () => listen(current), 350);
        };
        utterance.onerror = () => { if (valid(current) && current.utterance === utterance) stop('Read-aloud failed. Use text or explicitly enable voice again.'); };
        state('Reading reply aloud. Microphone paused.');
        env.speechSynthesis.speak(utterance);
      } catch { stop('Read-aloud unavailable. Read the text reply.'); }
    };
    state('Pausing microphone for the reply…');
    try { rec.abort(); } catch { stop('Could not pause the microphone. Read the text reply.'); }
  }
  function answerRemote(current, text) {
    current.replying = true;
    const rec = current.rec;
    detach(rec);
    const stopTimer = later(current, () => stop('Microphone did not stop. Connected processing cancelled.'), 2500);
    rec.onend = async () => {
      if (!valid(current) || current.rec !== rec) return;
      detach(rec); current.rec = null;
      env.clearTimeout(stopTimer); current.timers.delete(stopTimer);
      const controller = new env.AbortController(); current.remoteController = controller;
      const timeout = later(current, () => stop('Connected request timed out. No automatic retry.'), 110000);
      try {
        state('Getting your connected answer. Microphone paused.');
        const result = await current.remote(text, controller.signal);
        if (!valid(current) || controller.signal.aborted) return;
        onReply(result.reply);
        if (result.voice_error) { stop(result.voice_error); return; }
        if (result.audio) {
          state('Speaking with OpenAI. Microphone paused.');
          await playConnectedAudio(env, result, controller.signal);
        }
        if (!valid(current) || controller.signal.aborted) return;
        env.clearTimeout(timeout); current.timers.delete(timeout); current.remoteController = null;
        current.armedUntil = now(env) + COMMAND_WINDOW_MS;
        later(current, () => listen(current), 350);
      } catch (error) {
        if (session === current) { onReply(error.message || 'Connected lookup failed.'); stop('Connected voice stopped. Review the reply before starting again.'); }
      }
    };
    state('Pausing microphone for connected processing…');
    try { rec.abort(); } catch { stop('Could not pause the microphone.'); }
  }
  function listen(current) {
    if (!valid(current)) return false;
    try {
      const rec = new (recognitionType(env))();
      current.rec = rec;
      current.replying = false;
      const delivered = new Set();
      rec.continuous = true; rec.interimResults = true; rec.lang = 'en-US'; rec.maxAlternatives = 1;
      rec.onstart = () => { if (valid(current) && current.rec === rec && !current.replying) state(current.armedUntil > now(env) ? 'Listening for a follow-up question for 15 seconds…' : 'Listening for “Hey Malik”…'); };
      rec.onresult = event => {
        if (!valid(current) || current.rec !== rec || current.replying) return;
        for (let i = event?.resultIndex ?? 0; i < (event?.results?.length ?? 0); i++) {
          const result = event.results[i];
          if (result?.isFinal !== true) {
            // Do not reply over an unfinished continuation; never execute interim text.
            if (current.distance) queueDistance(current, '', true);
            continue;
          }
          if (delivered.has(i)) continue;
          delivered.add(i);
          const text = result[0]?.transcript;
          if (typeof text !== 'string' || text.length > 1000) { current.armedUntil = 0; clearDistance(current); continue; }
          const command = wakePhrase(text);
          if (command !== null) clearDistance(current);
          if (command === '') { current.armedUntil = now(env) + COMMAND_WINDOW_MS; state('I’m listening. Ask your question within 15 seconds.'); continue; }
          if (command !== null || current.armedUntil > now(env) || current.distance) {
            current.armedUntil = 0;
            const spoken = command ?? text;
            if (normalize(spoken) === 'stop listening') { clearDistance(current); stop(); return; }
            if (current.distance || isDistanceQuestion(spoken)) {
              queueDistance(current, spoken);
              continue;
            }
            answer(current, spoken);
            return; // One command per event; never execute bundled alternatives.
          }
        }
      };
      rec.onerror = event => {
        if (!valid(current) || current.rec !== rec) return;
        const denied = ['not-allowed', 'service-not-allowed'].includes(event?.error);
        stop(denied ? 'Speech permission denied. Review browser permissions, then enable explicitly.' : 'Browser speech failed or stopped receiving speech. Use text or enable again; no automatic retry.');
      };
      rec.onend = () => {
        if (!valid(current) || current.rec !== rec) return;
        detach(rec); current.rec = null;
        stop('The browser ended listening. Enable Hey Malik again to continue.');
      };
      state('Starting microphone for Hey Malik…');
      rec.start();
      return true;
    } catch { stop('Could not start browser speech. Use text commands.'); return false; }
  }
  function start({ consent = false, readAloud = false, voiceURI = '', remote = null } = {}) {
    if (session) return false;
    if (consent !== true) { state('Consent to possible external speech processing before enabling.'); return false; }
    if (env.isSecureContext !== true || env.document?.hidden || typeof recognitionType(env) !== 'function') {
      state('Voice activation needs a visible page, HTTPS or trusted localhost, and a supported browser. Text remains available.'); return false;
    }
    if (remote && (typeof remote !== 'function' || typeof env.AbortController !== 'function')) { state('Connected voice is unsupported in this browser.'); return false; }
    if (!remote && readAloud && (typeof env.SpeechSynthesisUtterance !== 'function' || typeof env.speechSynthesis?.speak !== 'function' || typeof env.speechSynthesis?.cancel !== 'function')) {
      state('Read-aloud unavailable. Turn off spoken replies and enable again.'); return false;
    }
    if (!remote && readAloud && voiceURI && !selectVoice(env, voiceURI)) { state('Selected browser voice unavailable. Choose another voice.'); return false; }
    claimAudio(env, focusOwner);
    const current = { deadline: now(env) + LIVE_SESSION_MS, armedUntil: 0, timers: new Set(), rec: null, utterance: null, readAloud: readAloud === true, voiceURI, remote, remoteController: null };
    session = current;
    later(current, () => stop('Ten-minute voice session ended. Enable again to continue.'), LIVE_SESSION_MS);
    return listen(current);
  }
  return { start, stop };
}
