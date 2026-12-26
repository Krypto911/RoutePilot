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
import { locationState } from './location.mjs';

export const LIVE_SESSION_MS = 10 * 60 * 1000;
const now = env => env.Date?.now?.() ?? Date.now();

/** Coordinates never enter app state. start requires a deliberate user action. */
export function createLiveLocation(env, onChange = () => {}) {
  let session = null;
  let position = null;
  let message = 'Live location is off.';
  function snapshot() {
    let sample = null;
    if (position) {
      try { sample = locationState(position, now(env)); } catch { /* Clock changed; sample is unusable. */ }
    }
    return { running: session !== null, message, sample };
  }
  const emit = () => onChange(snapshot());
  function stop(reason = 'Live location stopped. Coordinates cleared.') {
    const old = session;
    session = null;
    position = null;
    message = reason;
    if (old) {
      env.clearInterval(old.timer);
      if (old.watch !== null) {
        try { env.navigator.geolocation.clearWatch(old.watch); }
        catch { message = 'Location cancellation failed. Close this page and check browser location permissions.'; }
      }
    }
    emit();
  }
  function start({ consent = false } = {}) {
    if (session) return false;
    if (consent !== true) { message = 'Select Start live location to consent to device location access.'; emit(); return false; }
    const geo = env.navigator?.geolocation;
    if (env.isSecureContext !== true || env.document?.hidden || typeof geo?.watchPosition !== 'function' || typeof geo?.clearWatch !== 'function') {
      message = 'Live location needs a visible page, HTTPS or trusted localhost, and browser geolocation support.';
      emit(); return false;
    }
    const current = { watch: null, timer: null, deadline: now(env) + LIVE_SESSION_MS };
    session = current;
    message = 'Requesting live location. Respond to the browser permission prompt.';
    emit();
    const fail = error => {
      if (session !== current) return;
      stop(error?.code === 1 ? 'Location permission denied. Review permissions before starting again.'
        : error?.code === 3 ? 'Location request timed out. Start again when ready.'
          : 'Location unavailable. No demo position was substituted. Start again when ready.');
    };
    try {
      const id = geo.watchPosition(sample => {
        if (session !== current) return;
        if (now(env) >= current.deadline || env.document?.hidden) { stop('Live location session ended. Coordinates cleared.'); return; }
        try {
          const value = locationState(sample, now(env));
          if (position && value.timestamp < position.timestamp) return;
          position = { coords: { latitude: value.latitude, longitude: value.longitude, accuracy: value.accuracy }, timestamp: value.timestamp };
          message = 'Receiving device location updates.';
          emit();
        } catch { fail(); }
      }, fail, { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 });
      // A synchronous failure in an adapter must not leak the returned watch.
      if (session !== current) { geo.clearWatch(id); return false; }
      current.watch = id;
      current.timer = env.setInterval(() => {
        if (session !== current) return;
        if (now(env) >= current.deadline || env.document?.hidden) stop('Live location session ended. Start again to continue.');
        else emit();
      }, 1000);
      return true;
    } catch { fail(); return false; }
  }
  return { start, stop, snapshot };
}

