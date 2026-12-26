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
import { assistantCommand } from './assistant.mjs';
import { formatMiles } from './distance.mjs';

const clean = text => typeof text === 'string' && text.length <= 1000 ? text.trim().replace(/[.!?]+$/, '').replace(/\s+/g, ' ') : '';
const key = text => clean(text).toLowerCase().replace(/[’]/g, "'").replace(/drop[ -]?off/g, 'dropoff').replace(/pick[ -]?up/g, 'pickup');
const stripRequest = text => clean(text).replace(/^(?:(?:can|could|would) you\s+)?(?:please\s+)?(?:tell me\s+)?/i, '');
const locationQuestion = /^(?:where am i(?: right now)?|(?:show |tell me )?my (?:current )?location|(?:what is|what's) my (?:current )?(?:location|address)|location status|pinpoint my location)$/i;

export function routeQuestion(text) {
  const input = stripRequest(text);
  const fromHere = /^how far am i(?: away)? (?:from|to)\s+(.+)$/i.exec(input)
    || /^how far is\s+(.+?)\s+from (?:me|here|my (?:current )?location)$/i.exec(input);
  if (fromHere) {
    const destination = fromHere[1].trim();
    return destination && destination.length <= 200 ? { origin: 'here', destination } : null;
  }
  const match = /^(?:how far(?: is it| is)?|(?:what is|what's) the (?:driving )?distance|distance)(?: from)?\s+(.+?)\s+to\s+(.+)$/i.exec(input)
    || /^(?:what is |what's )?(?:the )?distance between\s+(.+?)\s+and\s+(.+)$/i.exec(input);
  if (!match) return null;
  const origin = match[1].trim(), destination = match[2].trim();
  if (!origin || !destination || origin.length > 200 || destination.length > 200) return null;
  return { origin, destination };
}

export function isDistanceQuestion(text) {
  return /^(?:how far\b|(?:what is|what's) the (?:driving )?distance\b|(?:the )?distance\b)/i.test(stripRequest(text));
}

export function mapLocationURL(sample) {
  if (!sample || sample.status !== 'available' || !Number.isFinite(sample.latitude) || Math.abs(sample.latitude) > 90 || !Number.isFinite(sample.longitude) || Math.abs(sample.longitude) > 180) return null;
  return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(`${sample.latitude},${sample.longitude}`);
}

export function mapRouteURL(origin, destination) {
  if (![origin, destination].every(value => typeof value === 'string' && value.trim() && value.length <= 200)) return null;
  try {
    const url = `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(origin.trim())}&destination=${encodeURIComponent(destination.trim())}&travelmode=driving`;
    return url.length <= 2048 ? url : null;
  } catch { return null; }
}

export function resolveLiveCommand(state, text, location) {
  const input = stripRequest(text), command = key(input);
  const trip = state?.trips?.find(item => item.id === state.activeTripId);
  const result = (reply, kind = 'answer', route = null) => ({ reply, kind, route });
  if (locationQuestion.test(command)) {
    const sample = location?.sample;
    if (!location?.running || !sample) return result('No live location sample. Select Start live location and allow access first.', 'location');
    if (sample.status === 'stale') return result('The location sample is over two minutes old. A current position is unavailable.', 'location');
    return result(`Your device has a location fix; reported accuracy is ${formatMiles(sample.accuracy)}. A street-address lookup is not connected. Use Show my position in Maps to view the pin.`, 'location');
  }
  const route = routeQuestion(input);
  if (route) {
    let fromTrip = false;
    for (const field of ['origin', 'destination']) {
      const name = key(route[field]);
      if (/^(?:my |the )?pickup(?: location| address)?$/.test(name)) { route[field] = trip?.origin; fromTrip = true; }
      if (/^(?:my |the )?(?:dropoff|destination|delivery)(?: location| address)?$/.test(name)) { route[field] = trip?.destination; fromTrip = true; }
      if (['here', 'my location', 'my current location'].includes(name)) {
        if (!location?.running || !mapLocationURL(location.sample)) return result('Start live location and wait for a current sample before looking up a distance from here.', 'route');
        route[field] = `${location.sample.latitude},${location.sample.longitude}`;
      }
    }
    if (!route.origin || !route.destination) return result('Select a trip with both pickup and drop-off locations first. GPS does not contain your load information.', 'route');
    // Do not speak coordinates back into a browser voice service.
    const description = /^(?:here|my (?:current )?location)$/i.test(routeQuestion(input).origin) ? 'your current position' : route.origin;
    const destination = /^(?:here|my (?:current )?location)$/i.test(routeQuestion(input).destination) ? 'your current position' : route.destination;
    const provenance = fromTrip && trip?.synthetic === true ? 'These selected-trip locations are fictional. ' : '';
    return result(`${provenance}You asked for ${description} to ${destination}. Driving mileage is unavailable inside RoutePilot until a routing provider is connected. Review the locations below, then open the distance in Google Maps. Its driving estimate is not a verified truck route.`, 'route', route);
  }
  if (/\b(distance|how far|mileage|miles|directions|route)\b/.test(command)) {
    if (isDistanceQuestion(input)) return result('I did not receive a complete distance question. Please repeat the question with the destination, for example: How far am I from Los Angeles, California?', 'route');
    return result('I cannot calculate driving mileage inside RoutePilot yet. Enter both locations in the route lookup below; Google Maps can show its driving estimate. Truck routing remains unavailable.', 'route');
  }
  const pickup = /\bpickup\b|picking up|\borigin\b/.test(command);
  const dropoff = /\bdropoff\b|\bdestination\b|\bdelivery\b|\bdelivering\b/.test(command);
  if ((pickup || dropoff) && /^(where|what|show|my|pickup|dropoff|origin|destination)/.test(command)) {
    if (!trip) return result('No trip is selected. Your pickup and drop-off are not available. GPS does not contain your load information.', 'trip');
    const prefix = trip.synthetic === true ? 'Selected demo trip — these are fictional locations.' : 'Locations entered for the selected trip; not independently verified.';
    const lines = [prefix];
    if (pickup) lines.push(`Pickup: ${trip.origin || 'Not entered'}.`);
    if (dropoff) lines.push(`Drop-off: ${trip.destination || 'Not entered'}.`);
    return result(lines.join('\n'), 'trip');
  }
  const aliases = {
    'show my trip': 'show my trip', 'my trip': 'show my trip', 'what is my trip': 'show my trip', "what's my trip": 'show my trip',
    'show my entered clocks': 'show my entered clocks', 'my clocks': 'show my entered clocks', 'what are my hours': 'show my entered clocks',
    'show saved stops': 'show saved stops', 'my saved stops': 'show saved stops',
  };
  if (aliases[command]) return result(assistantCommand(state, aliases[command]).reply, 'trip');
  if (/^(help|what can you do|help me use this prototype)$/.test(command)) return result('You can ask where you are, where your selected trip picks up or drops off, or ask about your trip, entered clocks and saved stops. Address lookup and spoken driving mileage need a connected map provider.');
  if (/\b(add|delete|remove|erase|reset|save|edit)\b/.test(command)) return result('That would change your data. Review and make the change using the text controls while safely stopped. Nothing changed.');
  return result('I heard your question, but this local assistant cannot answer it yet. Ask about your location, pickup, drop-off, trip, entered clocks or saved stops.');
}
