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
import { formatMiles } from './distance.mjs';
/** No provider calls or browser work occurs when this module is imported. */
export function routeSummary(trip) {
  return {
    status: 'unavailable', provider: null, vehicleProfile: null,
    routeType: 'unavailable', miles: null, eta: null,
    restrictionsVerified: false,
    destination: typeof trip?.destination === 'string' ? trip.destination : '',
    description: 'No truck-routing provider or vehicle profile is connected. Mileage, ETA, clearances, restrictions and directions are unavailable. No car route is substituted.',
  };
}

export function locationState(position, nowMs) {
  const { latitude, longitude, accuracy } = position?.coords ?? {};
  const timestamp = position?.timestamp;
  const validTime = value => Number.isFinite(value) && value >= 0 && value <= 8640000000000000;
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
      !Number.isFinite(longitude) || longitude < -180 || longitude > 180 ||
      !Number.isFinite(accuracy) || accuracy < 0 || !validTime(timestamp) ||
      !validTime(nowMs) || timestamp > nowMs) {
    throw new Error('Invalid location coordinates, accuracy or timestamp.');
  }
  const ageMs = nowMs - timestamp;
  return { status: ageMs > 120000 ? 'stale' : 'available', latitude, longitude, accuracy, timestamp, ageMs };
}

export default {
  sections: ['trip'],
  render({ grid, card, element, getState }) {
    const currentTrip = () => {
      const state = getState();
      return state.trips.find(trip => trip.id === state.activeTripId) ?? null;
    };
    const routing = card('Truck routing is unavailable', routeSummary(currentTrip()).description);
    routing.append(element('p', 'Provider: none · Vehicle profile: none · Route type: unavailable. Fictional dry-van equipment does not verify truck suitability.', 'muted'));
    const form = element('form');
    const label = element('label', 'Fictional destination for route review');
    const input = element('input');
    input.id = 'route-destination';
    input.type = 'text';
    input.maxLength = 200;
    input.required = true;
    input.autocomplete = 'off';
    input.value = currentTrip()?.destination ?? '';
    input.style.width = '100%';
    input.style.minHeight = '48px';
    label.htmlFor = input.id;
    const hint = element('p', 'Use synthetic text only. This temporary review does not save or change your trip. Review while safely stopped.', 'muted');
    hint.id = 'route-destination-hint';
    input.setAttribute('aria-describedby', hint.id);
    const review = element('button', 'Review routing availability');
    review.type = 'submit';
    const result = element('p');
    result.setAttribute('role', 'status');
    result.setAttribute('aria-live', 'polite');
    form.addEventListener('submit', event => {
      event.preventDefault();
      const destination = input.value.trim();
      result.textContent = !destination || destination.length > 200
        ? 'Enter a fictional destination of 1–200 characters.'
        : `Destination: ${destination}. Truck routing unavailable. No mileage, ETA or directions can be calculated. Your fictional trip origin is unchanged; device location is not used for routing.`;
    });
    form.append(label, input, hint, review, result);
    routing.append(form);
    grid.append(routing);

    const panel = card('Optional device location', 'Only request while safely stopped. Your browser may use its location service. RoutePilot keeps the result only in this view’s memory, never in trip data, storage or exports, and sends it to no routing provider. It is discarded when you leave this view.', 'Opt-in only');
    panel.append(element('p', 'Device location is separate from the fictional demo origin and cannot enable truck routing. A secure context (HTTPS or trusted localhost) and browser permission are required.', 'muted'));
    const status = element('p');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    const details = element('p');
    const request = element('button', 'Use my device location once');
    request.type = 'button';
    const clear = element('button', 'Clear / cancel location');
    clear.type = 'button';
    const actions = element('div', undefined, 'actions');
    actions.append(request, clear);
    panel.append(status, details, actions);
    grid.append(panel);

    let active = true;
    let generation = 0;
    let position = null;
    let timer = null;
    const capability = () => {
      if (globalThis.isSecureContext !== true) return 'Secure context required: open the private preview using HTTPS or trusted localhost.';
      if (typeof globalThis.navigator?.geolocation?.getCurrentPosition !== 'function') return 'Location unsupported: this browser does not offer geolocation. Fictional trip entry remains available.';
      return '';
    };
    status.textContent = capability() || 'Location supported; not requested. Select the button to opt in.';
    const discard = () => {
      generation++;
      position = null;
      if (timer !== null) clearInterval(timer);
      timer = null;
      details.textContent = '';
      request.disabled = false;
    };
    const displayPosition = () => {
      const value = locationState(position, Date.now());
      const message = value.status === 'stale'
        ? 'Location stale: the sample is over 2 minutes old. Request a new sample if needed.'
        : 'Location available: a single device sample, not continuous tracking.';
      if (status.textContent !== message) status.textContent = message;
      // Do not announce a changing age every second to screen readers.
      details.textContent = `Reported accuracy: ${formatMiles(value.accuracy)} (not a guarantee). Sample time: ${new Date(value.timestamp).toISOString()}. Age: ${Math.floor(value.ageMs / 1000)} seconds. Coordinates are not displayed or saved.`;
    };
    request.addEventListener('click', () => {
      if (!active) return;
      discard();
      const unavailable = capability();
      if (unavailable) { status.textContent = unavailable; return; }
      const token = generation;
      request.disabled = true;
      status.textContent = 'Requesting one location sample. Respond to your browser’s permission prompt; you can cancel here.';
      const failure = error => {
        if (!active || token !== generation) return;
        discard();
        status.textContent = error?.code === 1
          ? 'Location permission denied. You can review browser permissions and retry explicitly; fictional trip entry still works.'
          : error?.code === 3
            ? 'Location request timed out. Retry explicitly when ready; no demo location was substituted.'
            : 'Location unavailable. The browser could not provide a valid sample; no demo location was substituted.';
      };
      try {
        globalThis.navigator.geolocation.getCurrentPosition(sample => {
          if (!active || token !== generation) return;
          try {
            const value = locationState(sample, Date.now());
            // Copy only validated primitives; never retain the browser Position object.
            position = { coords: { latitude: value.latitude, longitude: value.longitude, accuracy: value.accuracy }, timestamp: value.timestamp };
            request.disabled = false;
            displayPosition();
            timer = setInterval(() => {
              if (!active || token !== generation) return;
              try { displayPosition(); } catch { failure(); }
            }, 1000);
          } catch { failure(); }
        }, failure, { enableHighAccuracy: false, timeout: 10000, maximumAge: 0 });
      } catch { failure(); }
    });
    clear.addEventListener('click', () => {
      if (!active) return;
      discard();
      status.textContent = 'Location cleared. Pending results will be ignored. This does not revoke browser permission; manage that in browser settings.';
    });
    return () => {
      active = false;
      discard();
      input.value = '';
      result.textContent = '';
    };
  },
};
