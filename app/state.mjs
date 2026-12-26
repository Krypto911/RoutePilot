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
/** Browser-independent state. Only fictional data belongs in this model. */
export function initialState() {
  return {
    version: 1,
    trips: [],
    activeTripId: null,
    favorites: [],
    hos: null,
    settings: {
      units: 'imperial',
      reducedMotion: false,
      largeText: false,
      voiceEnabled: false,
      readAloud: false,
    },
  };
}

/** Read the selected trip and manual inputs from the one shared state. */
export function dashboard(state) {
  const trip = state.trips.find(item => item.id === state.activeTripId) ?? null;
  return {
    trip,
    clocks: state.hos,
    stops: trip?.stops ?? [],
    notes: trip?.notes ?? '',
  };
}

/** Each call creates independent data; loading is always a user's action. */
export function demoState() {
  const state = initialState();
  state.trips.push({
    id: 'demo-trip-001',
    origin: 'Fictional Juniper Yard, US',
    destination: 'Fictional Copperleaf Depot, US',
    pickupAt: '',
    pickupTimezone: '',
    deliveryAt: '',
    deliveryTimezone: '',
    loadReference: 'DEMO-001',
    weight: 32000,
    equipment: 'Dry van',
    notes: 'Synthetic practice load. Review all changes while safely stopped.',
    stops: [],
    synthetic: true,
    source: 'RoutePilot authored synthetic fixture; no provider data',
    createdAt: '2026-09-28T05:18:00.000Z',
    updatedAt: '2026-09-28T05:18:00.000Z',
  });
  state.activeTripId = state.trips[0].id;
  return state;
}
