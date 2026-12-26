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
import { resolveLiveCommand, routeQuestion } from './live-commands.mjs';

export function connectedRequest(state, text, location, options = {}) {
  const answer = resolveLiveCommand(state, text, location);
  const common = { consent: options.consent === true, speak: options.speak === true, voice: options.voice || 'cedar' };
  const sample = location?.running && location.sample?.status === 'available' ? location.sample : null;
  const current = sample ? { latitude: sample.latitude, longitude: sample.longitude, accuracy: sample.accuracy, timestamp: sample.timestamp } : null;
  if (answer.kind === 'location' && current) return { ...common, kind: 'location', location: current };
  if (answer.kind === 'route' && answer.route) {
    const parsed = routeQuestion(text);
    const here = value => /^(?:here|my (?:current )?location)$/i.test(value || '');
    const trip = state?.trips?.find(t => t.id === state.activeTripId);
    const usesTrip = /\b(?:my |the )?(?:pick[ -]?up|drop[ -]?off|delivery|destination)\b/i.test(text);
    return { ...common, kind: 'route', origin: here(parsed?.origin) ? 'here' : answer.route.origin, destination: here(parsed?.destination) ? 'here' : answer.route.destination,
      location: here(parsed?.origin) || here(parsed?.destination) ? current : null,
      mode: options.mode, truck: options.truck, carConfirmed: options.carConfirmed === true, synthetic: usesTrip && trip?.synthetic === true };
  }
  return { ...common, kind: 'say', text: answer.reply };
}

export function createConnectedClient(env) {
  let token = null;
  async function check(signal) {
    const response = await env.fetch('/api/status', { cache: 'no-store', credentials: 'same-origin', signal });
    if (!response.ok) throw Error('Open the connected preview after completing server setup. The static preview cannot call providers.');
    let data;
    try { data = await response.json(); } catch { throw Error('This is the static preview. Open the connected server through the SSH tunnel.'); }
    if (!data.ready || typeof data.csrf !== 'string') throw Error('Connected services are not ready. Check server setup and the test window.');
    token = data.csrf;
    return data;
  }
  async function turn(payload, signal) {
    if (payload.consent !== true) throw Error('Consent to connected processing before asking.');
    if (!token) await check(signal);
    if (signal?.aborted) throw Error('Request cancelled.');
    const response = await env.fetch('/api/turn', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-RoutePilot-Token': token }, credentials: 'same-origin', body: JSON.stringify(payload), signal });
    const result = await response.json();
    if (!response.ok) throw Error(result.error || 'Connected lookup failed. No automatic retry was made.');
    if (typeof result.reply !== 'string') throw Error('The provider response was incomplete.');
    return result;
  }
  return { check, turn };
}

export function playConnectedAudio(env, result, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(Error('Playback cancelled.')); return; }
    if (!result.audio) { resolve(); return; }
    if (result.mime !== 'audio/wav' || typeof result.audio !== 'string' || result.audio.length > 4300000) { reject(Error('Invalid voice audio.')); return; }
    let player, url, timeout;
    let done = false;
    function finish(error) {
      if (done) return; done = true;
      if (timeout) env.clearTimeout(timeout);
      signal?.removeEventListener('abort', cancel);
      if (player) { player.onended = player.onerror = null; player.pause(); player.removeAttribute('src'); }
      if (url) env.URL.revokeObjectURL(url);
      error ? reject(error) : resolve();
    }
    const cancel = () => finish(Error('Playback cancelled.'));
    try {
      const bytes = Uint8Array.from(env.atob(result.audio), c => c.charCodeAt(0));
      url = env.URL.createObjectURL(new env.Blob([bytes], { type: 'audio/wav' }));
      player = new env.Audio(url);
      player.onended = () => finish();
      player.onerror = () => finish(Error('Audio playback failed. The text answer remains available.'));
      signal?.addEventListener('abort', cancel, { once: true });
      timeout = env.setTimeout(() => finish(Error('Audio playback timed out.')), 70000);
      Promise.resolve(player.play()).catch(() => finish(Error('Browser blocked audio. Click Preview OpenAI voice, then try again.')));
    } catch { finish(Error('This browser could not play the OpenAI audio.')); }
  });
}
