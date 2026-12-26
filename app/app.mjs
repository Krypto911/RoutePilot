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
import { initialState, demoState, dashboard } from './state.mjs';
import tripsFeature from './trips.mjs';
import locationFeature from './location.mjs';
import facilitiesFeature from './facilities.mjs';
import hosFeature from './hos.mjs';
import assistantFeature from './assistant.mjs';
import voiceFeature from './voice.mjs';
import liveFeature from './live.mjs';
import documentsFeature from './documents.mjs';
import settingsFeature from './settings.mjs';

// Registry is coordinator-owned; workers implement only their feature module.
const features = [tripsFeature, locationFeature, facilitiesFeature, hosFeature, assistantFeature, liveFeature, voiceFeature, documentsFeature, settingsFeature];


// All views read this shared state. Browser permission data must stay outside it.
let state = initialState();
let viewCleanups = [];
const sections = {
  dashboard: ['Dashboard', 'A little clarity before the next leg.'],
  trip: ['Trip', 'Keep the details of your fictional load together.'],
  'nearby-stops': ['Nearby Stops', 'A place for discovering and organizing stops.'],
  hos: ['Manual clocks', 'Your inputs, clearly recorded. Review and save while safely stopped.'],
  assistant: ['Assistant', 'A place for quick, local text commands.'],
  documents: ['Documents', 'A place to review synthetic load details.'],
  settings: ['Settings', 'Understand your workspace and its boundaries.'],
};
const view = document.querySelector('#view');
const main = document.querySelector('#main');
const status = document.querySelector('#action-status');

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function card(title, description, badge = 'Unavailable') {
  const node = element('section', undefined, 'card');
  node.append(element('span', badge, 'badge'), element('h2', title), element('p', description, 'muted'));
  return node;
}

function link(label, section) {
  const node = element('a', label, 'button');
  node.href = `#${section}`;
  return node;
}

function loadDemo() {
  commit(demoState(), { message: 'Fictional demo loaded. Review the shared trip, notes and clocks below.' });
  // The triggering button disappears when the empty workspace is replaced.
  main.focus();
  if (!features.some(feature => feature.persist)) {
    status.textContent = 'Fictional demo loaded in memory. Nothing was saved to storage.';
  }
}

function tripCard(trip = dashboard(state).trip) {
  if (!trip) {
    const empty = card('Your workspace starts here', 'No trip loaded. Explore the sections or load a fictional dry-van trip to see the shared workspace.', 'Empty workspace');
    empty.classList.add('hero');
    const actions = element('div', undefined, 'actions');
    const button = element('button', 'Load Demo');
    button.type = 'button';
    button.addEventListener('click', loadDemo);
    actions.append(button);
    empty.append(actions, element('p', 'Demo only · No real documents or personal details.', 'muted'));
    return empty;
  }
  const panel = card('Your fictional trip', 'For interface exploration only. This is not a route or dispatch instruction.', 'Synthetic demo');
  panel.classList.add('hero');
  const details = element('dl', undefined, 'trip-details');
  for (const [label, value] of [['Origin', trip.origin], ['Destination', trip.destination], ['Equipment', trip.equipment], ['Load reference', trip.loadReference]]) {
    details.append(element('dt', label), element('dd', value));
  }
  panel.append(details, element('p', trip.notes), element('p', `Source: ${trip.source}. Fixture updated: ${trip.updatedAt}.`, 'muted'));
  return panel;
}

function dashboardCards(grid) {
  const summary = dashboard(state);
  const active = tripCard(summary.trip);
  const tripActions = element('div', undefined, 'actions');
  tripActions.append(link(summary.trip ? 'Review / edit trip' : 'Open trip workspace', 'trip'));
  active.append(tripActions);
  active.classList.add('trip-overview');
  grid.append(active);

  const clocks = card('Entered clocks', 'Manually entered synthetic planning inputs only. Not ELD records or compliance certification; no countdown or legal driving allowance is calculated.', summary.clocks ? 'Manual demo inputs' : 'No clocks entered');
  if (summary.clocks) {
    const values = element('dl', undefined, 'clock-values');
    for (const [key, label] of [['drive', 'Drive'], ['shift', 'Shift'], ['break', 'Break'], ['cycle', 'Cycle']]) {
      const value = summary.clocks[key];
      const tile = element('div', undefined, 'clock-tile');
      tile.append(element('dt', `${label} input`), element('dd', value == null ? 'Not entered' : `${value} h`));
      values.append(tile);
    }
    clocks.append(values, element('p', `Entry timestamp: ${summary.clocks.updatedAt || 'Not recorded'}. Values are shown as entered, without adjustment for elapsed time.`, 'muted'));
  } else {
    clocks.append(element('p', 'No manual inputs are stored in this workspace.'));
  }
  clocks.append(link('Open manual clocks', 'hos'));
  clocks.classList.add('clocks-overview');
  grid.append(clocks);

  const stops = card('Saved stops', 'Fictional facility IDs attached to the active trip. These are organizational notes, not a verified route or live availability.', 'Synthetic demo');
  if (summary.stops.length) {
    const list = element('ol', undefined, 'saved-stops');
    for (const id of summary.stops) list.append(element('li', id));
    stops.append(list);
  } else {
    stops.append(element('p', summary.trip ? 'No stops saved to this trip.' : 'Select a trip before organizing stops.'));
  }
  stops.append(link('Discover demo stops', 'nearby-stops'));
  grid.append(stops);

  const notes = card('Trip notes', 'Notes belong to the selected fictional trip. Review and edit while safely stopped.', 'Synthetic demo');
  notes.append(element('p', summary.notes || (summary.trip ? 'No notes added to this trip.' : 'Select a trip to view its notes.'), 'trip-notes'));
  notes.append(link('Review trip notes', 'trip'));
  grid.append(notes);

  const actionsPanel = card('Plan your next step', 'Keep your fictional trip organized. Manual clocks are available; each workspace explains its current capabilities and limitations.', 'Prototype quick actions');
  actionsPanel.classList.add('span-all');
  const actions = element('div', undefined, 'actions');
  actions.append(link('Review / edit trip', 'trip'), link('Discover demo stops', 'nearby-stops'), link('Open manual clocks', 'hos'), link('Import synthetic document', 'documents'), link('Open text assistant', 'assistant'));
  actionsPanel.append(actions);
  grid.append(actionsPanel);
  const routing = card('Truck routing is not connected', 'Provider: none. No vehicle routing profile is active. Mileage, ETA, clearances and directions are unavailable. The fictional equipment label does not verify truck suitability.', 'Integration unavailable');
  routing.classList.add('span-all', 'integration-notice');
  grid.append(routing);
}

// A feature never retains a state snapshot: events read getState() at action time.
function context(grid = null) {
  return {
    grid, element, card, link, tripCard,
    getState: () => state,
    commit,
    notify: message => { status.textContent = String(message); },
    render,
    navigate: section => { window.location.hash = section; },
  };
}

function commit(nextState, { persist = true, message = '' } = {}) {
  state = nextState;
  let persistenceError = '';
  if (persist) {
    for (const feature of features) {
      if (!feature.persist) continue;
      try {
        const result = feature.persist(state);
        if (result?.ok === false) persistenceError = result.error || 'Saving failed.';
      } catch (error) {
        persistenceError = error.message || 'Saving failed.';
      }
    }
  }
  render();
  status.textContent = persistenceError
    ? `Changes are in memory only. ${persistenceError}`
    : message;
  return { ok: !persistenceError, error: persistenceError };
}

function render() {
  for (const cleanup of viewCleanups.splice(0)) cleanup();
  const requested = window.location.hash.slice(1) || 'dashboard';
  const selected = Object.hasOwn(sections, requested) ? requested : 'dashboard';
  const [title, description] = sections[selected];
  document.title = `${title} · RoutePilot demo`;
  for (const anchor of document.querySelectorAll('#navigation a')) {
    if (anchor.hash === `#${selected}`) anchor.setAttribute('aria-current', 'page');
    else anchor.removeAttribute('aria-current');
  }
  view.replaceChildren(element('p', 'ROUTEPILOT / PLANNING WORKSPACE', 'eyebrow'), element('h1', title), element('p', description, 'intro'));
  const grid = element('div', undefined, 'grid');
  grid.dataset.section = selected;
  if (selected === 'dashboard') {
    const summary = dashboard(state);
    const overview = element('section', undefined, 'workspace-summary');
    overview.setAttribute('aria-label', 'Workspace at a glance');
    for (const [label, value] of [['Selected trip', summary.trip ? '1 fictional load' : 'No trip selected'], ['Saved stops', String(summary.stops.length)], ['Manual clocks', summary.clocks ? 'Entered' : 'Not entered']]) {
      const item = element('div');
      item.append(element('span', label, 'summary-label'), element('strong', value)); overview.append(item);
    }
    view.append(overview);
    dashboardCards(grid);
  } else {
    for (const feature of features) {
      if (feature.sections.includes(selected)) {
        const cleanup = feature.render(context(grid));
        if (typeof cleanup === 'function') viewCleanups.push(cleanup);
      }
    }
  }
  view.append(grid);
  main.setAttribute('aria-busy', 'false');
}

function connectionStatus() {
  const notice = document.querySelector('#connection-status');
  notice.hidden = navigator.onLine !== false;
  notice.textContent = 'Browser reports offline. Already loaded demo screens remain usable. No live integrations are connected; offline reload is not guaranteed.';
}

function showError() {
  const error = document.querySelector('#app-error');
  error.hidden = false;
  error.replaceChildren(element('strong', 'The workspace could not finish an action.'), element('p', 'Reload to reopen the workspace. Unsaved edits may be lost; saved synthetic data may be restored if browser storage is available. No provider fallback or automatic demo replacement has occurred.'));
  const retry = element('button', 'Reload workspace');
  retry.type = 'button';
  retry.addEventListener('click', () => window.location.reload());
  error.append(retry);
  main.setAttribute('aria-busy', 'false');
}

window.addEventListener('error', showError);
window.addEventListener('unhandledrejection', showError);
window.addEventListener('hashchange', () => {
  status.textContent = '';
  render();
  main.focus();
});
window.addEventListener('online', connectionStatus);
window.addEventListener('offline', connectionStatus);
try {
  connectionStatus();
  for (const feature of features) feature.initialize?.(context());
  render();
} catch {
  showError();
}
