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
/** Authored fictional catalog; no provider, location lookup or live observations. */
const fixtureUpdatedAt = '2026-09-29T00:00:00.000Z';
const types = {
  truck_stop: 'Truck stop', fuel: 'Fuel', parking: 'Truck parking',
  rest_area: 'Rest area', scale: 'Scale',
};
export const facilities = Object.freeze([
  ['demo-stop-juniper', 'Fictional Juniper Lantern Stop', 'truck_stop', true, true, true, null],
  ['demo-fuel-copper', 'Fictional Copper Kite Fuel', 'fuel', false, true, null, null],
  ['demo-parking-moss', 'Fictional Moss Ribbon Parking', 'parking', false, false, true, null],
  ['demo-rest-cloud', 'Fictional Cloud Orchard Rest Area', 'rest_area', false, false, true, null],
  ['demo-scale-amber', 'Fictional Amber Paper Commercial Scale', 'scale', null, null, null, 'commercial'],
  ['demo-scale-willow', 'Fictional Willow Glass DOT Weigh Station', 'scale', null, null, null, 'dot'],
].map(([id, name, type, showers, food, truckParking, scaleType]) => Object.freeze({
  id, name, type, showers, food, truckParking, scaleType,
  synthetic: true, source: 'RoutePilot authored synthetic fixture; no provider data',
  updatedAt: fixtureUpdatedAt, observedAt: null,
  price: null, parkingAvailability: null, fuelCards: null, hours: null,
})));

export function filterFacilities(list, { type = '' } = {}) {
  if (!Array.isArray(list) || typeof type !== 'string') throw new Error('Invalid facility filter.');
  if (type && type !== 'all' && !Object.hasOwn(types, type)) throw new Error('Unknown facility type.');
  return list.filter(facility => !type || type === 'all' || facility.type === type);
}
function requireFacility(id) {
  if (!facilities.some(facility => facility.id === id)) throw new Error('Choose a known fictional facility.');
}
function requireIds(ids) {
  if (!Array.isArray(ids) || ids.length > 100 || new Set(ids).size !== ids.length ||
      !ids.every(id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(id))) {
    throw new Error('Invalid saved facility IDs.');
  }
}
export function toggleFavorite(state, id) {
  requireFacility(id);
  requireIds(state?.favorites);
  const removing = state.favorites.includes(id);
  if (!removing && state.favorites.length >= 100) throw new Error('Keep at most 100 favorites.');
  return { ...state, favorites: removing ? state.favorites.filter(value => value !== id) : [...state.favorites, id] };
}
export function addStop(state, facilityId) {
  requireFacility(facilityId);
  const selected = state?.trips?.find(trip => trip.id === state.activeTripId);
  if (!selected) throw new Error('Select a synthetic trip before adding a stop.');
  requireIds(selected.stops);
  if (selected.stops.includes(facilityId)) return state;
  if (selected.stops.length >= 100) throw new Error('Keep at most 100 stops on a trip.');
  return { ...state, trips: state.trips.map(trip => trip === selected ? { ...trip, stops: [...trip.stops, facilityId] } : trip) };
}

// Ephemeral view preferences only; no trip snapshot or permission data retained.
let selectedType = 'all';
let favoritesOnly = false;
const amenity = value => value === null ? 'Unknown' : value ? 'Yes — fictional fixture' : 'No — fictional fixture';
function focusId(id) {
  globalThis.document?.getElementById?.(id)?.focus();
}
export default {
  sections: ['nearby-stops'],
  render(ctx) {
    const { element, card, grid, getState } = ctx;
    let active = true;
    const intro = card('Explore fictional stops', 'Design proposal · Fictional U.S. listings for organizing a demo trip only. These are not nearby results or live recommendations. No location is used, and no truck route, suitability, price or space is verified. Review changes while safely stopped.', 'Synthetic catalog');
    intro.classList.add('span-all');
    const filterLabel = element('label', 'Facility type');
    filterLabel.htmlFor = 'facilities-type';
    const filter = element('select'); filter.id = 'facilities-type';
    for (const [value, label] of [['all', 'All facility types'], ...Object.entries(types)]) {
      const option = element('option', label); option.value = value; filter.append(option);
    }
    filter.value = selectedType;
    const favoriteLabel = element('label', undefined, 'confirmation');
    const favoriteFilter = element('input'); favoriteFilter.type = 'checkbox'; favoriteFilter.checked = favoritesOnly;
    favoriteLabel.append(favoriteFilter, element('span', 'Show favorites only'));
    const count = element('p'); count.setAttribute('role', 'status');
    intro.append(filterLabel, filter, favoriteLabel, count);
    const results = element('div', undefined, 'grid span-all');
    grid.append(intro, results);

    function commit(next, message, focusTarget) {
      ctx.commit(next, { message }); // Shell reports persistence failures; never overwrite that report.
      focusId(focusTarget);
    }
    function attempt(action) {
      if (!active) return;
      try { action(); } catch (error) { ctx.notify(error.message || 'The facility action failed.'); }
    }
    function draw() {
      results.replaceChildren();
      const state = getState();
      const list = filterFacilities(facilities, { type: selectedType }).filter(facility => !favoritesOnly || state.favorites.includes(facility.id));
      count.textContent = `${list.length} fictional listing${list.length === 1 ? '' : 's'}. No live data.`;
      if (!list.length) results.append(card('No matching fictional stops', 'Try another facility type or turn off the favorites filter. No real provider search was performed.', 'Empty results'));
      for (const facility of list) {
        const panel = card(facility.name, `${types[facility.type]} · Fictional listing, not a travel recommendation.`, 'Synthetic demo');
        panel.append(element('p', 'Fuel price: Unknown · Parking occupancy: Unknown · Fuel cards: Unknown · Hours: Unknown', 'muted'));
        const details = element('details');
        const summary = element('summary', `Details: ${facility.name}`);
        summary.style.minHeight = '48px'; summary.style.padding = '12px 0'; summary.style.cursor = 'pointer';
        const values = element('dl');
        for (const [label, value] of [
          ['Showers', amenity(facility.showers)], ['Food', amenity(facility.food)], ['Truck parking listed', amenity(facility.truckParking)],
          ['Scale category', facility.scaleType === 'commercial' ? 'Fictional commercial scale; not DOT. No CAT affiliation or certification.' : facility.scaleType === 'dot' ? 'Fictional DOT weigh station; not a commercial scale. No operating status or bypass guidance.' : 'Not a scale'],
          ['Source', facility.source], ['Fixture updated (UTC)', facility.updatedAt], ['Real-world observation', 'None; freshness unknown. This timestamp dates the authored fixture only.'],
        ]) values.append(element('dt', label), element('dd', value));
        details.append(summary, values);
        const actions = element('div', undefined, 'actions');
        const favorite = element('button', 'Favorite'); favorite.type = 'button'; favorite.id = `favorite-${facility.id}`;
        favorite.setAttribute('aria-label', `Favorite: ${facility.name}`);
        favorite.setAttribute('aria-pressed', String(state.favorites.includes(facility.id)));
        favorite.addEventListener('click', () => attempt(() => {
          const next = toggleFavorite(getState(), facility.id);
          commit(next, 'Fictional favorite updated.', favoritesOnly ? 'facilities-type' : favorite.id);
        }));
        const selected = state.trips.find(trip => trip.id === state.activeTripId);
        const added = selected?.stops.includes(facility.id);
        const add = element('button', added ? 'Already on active trip' : 'Review adding to trip'); add.type = 'button';
        add.disabled = !selected || added; add.id = `add-${facility.id}`;
        add.setAttribute('aria-label', `${add.textContent}: ${facility.name}`);
        add.addEventListener('click', () => attempt(() => {
          const trip = getState().trips.find(item => item.id === getState().activeTripId);
          if (!trip) throw new Error('Select a synthetic trip before adding a stop.');
          if (!globalThis.window.confirm(`Add ${facility.name} to the fictional trip ${trip.origin} → ${trip.destination}?\nThis is an organizational note only, not routing or a recommendation. Review while safely stopped. Continue?`)) return;
          const current = getState();
          if (current.activeTripId !== trip.id) throw new Error('Active trip changed. Review the stop again.');
          commit(addStop(current, facility.id), 'Fictional stop added to the active trip. No route was calculated.', favorite.id);
        }));
        actions.append(favorite, add);
        panel.append(details, actions);
        if (!selected) panel.append(element('p', 'Select or create a fictional trip to add stops.'), ctx.link('Open trip workspace', 'trip'));
        results.append(panel);
      }
    }
    filter.addEventListener('change', () => { if (active) { selectedType = filter.value; draw(); } });
    favoriteFilter.addEventListener('change', () => { if (active) { favoritesOnly = favoriteFilter.checked; draw(); } });
    draw();
    return () => { active = false; };
  },
};
