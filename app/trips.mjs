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
import { initialState } from './state.mjs';

export const STORAGE_KEY = 'routepilot.demo.state.v1';
const PREFIX = 'routepilot.demo.';
const MAX_BYTES = 1048576;
const MAX_TRIPS = 100;
const SOURCE = 'RoutePilot synthetic manual entry; no provider data';
const tripKeys = ['id', 'origin', 'destination', 'pickupAt', 'pickupTimezone', 'deliveryAt', 'deliveryTimezone', 'loadReference', 'weight', 'equipment', 'notes', 'stops', 'synthetic', 'source', 'createdAt', 'updatedAt'];
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
const string = (value, max, required = false) => typeof value === 'string' && value.length <= max && (!required || value.trim().length > 0);
const idValid = value => string(value, 100, true) && /^[a-zA-Z0-9_-]+$/.test(value);
const stampValid = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:0\d|1\d|2[0-3]):[0-5]\d)$/.test(value) && validAppointment(value.slice(0, 16)) && Number.isFinite(Date.parse(value));
const allowed = (value, keys) => Object.keys(value).every(key => keys.includes(key));
function requireValid(condition, message) { if (!condition) throw new Error(message); }
function safeTree(value, depth = 0) {
  requireValid(depth <= 12, 'Data is nested too deeply.');
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) return;
  requireValid(Array.isArray(value) || record(value), 'Unsupported data value.');
  for (const key of Object.keys(value)) {
    requireValid(!['__proto__', 'constructor', 'prototype'].includes(key), 'Unsafe object key.');
    safeTree(value[key], depth + 1);
  }
}
function validAppointment(value) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return false;
  const date = new Date(`${value}:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 16) === value;
}
function validTimezone(value) {
  if (!string(value, 100, true) || !/^(UTC|[A-Za-z_]+(?:\/[A-Za-z0-9_+\-]+)+)$/.test(value)) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: value }); return true; } catch { return false; }
}
function idsValid(values) {
  return Array.isArray(values) && values.length <= 100 && Array.from(values).every(idValid) && new Set(values).size === values.length;
}

/** Validate user fields without coercion. Optional fields are filled only by saveTrip. */
export function validateTrip(fields) {
  const errors = [];
  if (!record(fields)) return ['Trip fields must be an object.'];
  if (!allowed(fields, tripKeys)) errors.push('Trip contains unsupported fields.');
  for (const key of ['origin', 'destination', 'equipment']) {
    if (!string(fields[key], 500, true)) errors.push(`${key} is required (up to 500 characters).`);
  }
  for (const [key, max] of [['loadReference', 200], ['notes', 10000], ['source', 500]]) {
    if (fields[key] !== undefined && !string(fields[key], max, key === 'source')) errors.push(`${key} must be text (up to ${max} characters).`);
  }
  if (fields.id !== undefined && !idValid(fields.id)) errors.push('Invalid trip ID.');
  if (fields.synthetic !== undefined && fields.synthetic !== true) errors.push('Only synthetic trips are supported.');
  if (fields.weight !== undefined && fields.weight !== null && (typeof fields.weight !== 'number' || !Number.isFinite(fields.weight) || fields.weight < 0)) errors.push('Weight must be a finite, nonnegative number of pounds or empty.');
  if (fields.stops !== undefined && !idsValid(fields.stops)) errors.push('Use up to 100 unique planned stop IDs (letters, numbers, hyphens and underscores).');
  for (const prefix of ['pickup', 'delivery']) {
    const at = fields[`${prefix}At`], zone = fields[`${prefix}Timezone`];
    if (at !== undefined && (typeof at !== 'string' || (at !== '' && !validAppointment(at)))) errors.push(`${prefix} appointment must be a valid local date and time (YYYY-MM-DDTHH:mm).`);
    if (zone !== undefined && (typeof zone !== 'string' || (zone !== '' && !validTimezone(zone)))) errors.push(`${prefix} timezone must be UTC or an IANA name such as America/Chicago.`);
    if (at && !validTimezone(zone)) errors.push(`${prefix} appointment requires an explicit timezone.`);
  }
  for (const key of ['createdAt', 'updatedAt']) if (fields[key] !== undefined && !stampValid(fields[key])) errors.push(`Invalid ${key} timestamp.`);
  return errors;
}

function validateState(state) {
  safeTree(state);
  requireValid(record(state) && allowed(state, ['version', 'trips', 'activeTripId', 'favorites', 'hos', 'settings']) && state.version === 1, 'Unsupported state schema.');
  requireValid(Array.isArray(state.trips) && state.trips.length <= MAX_TRIPS, 'Use at most 100 synthetic trips.');
  const ids = new Set();
  for (const trip of state.trips) {
    const errors = validateTrip(trip);
    requireValid(errors.length === 0, errors.join(' '));
    requireValid(tripKeys.every(key => Object.hasOwn(trip, key)) && trip.synthetic === true, 'Incomplete synthetic trip.');
    requireValid(!ids.has(trip.id), 'Duplicate trip IDs.');
    ids.add(trip.id);
  }
  requireValid(state.activeTripId === null || ids.has(state.activeTripId), 'Selected trip does not exist.');
  requireValid(idsValid(state.favorites), 'Invalid favorite IDs.');
  const settings = state.settings;
  const bools = ['reducedMotion', 'largeText', 'voiceEnabled', 'readAloud'];
  requireValid(record(settings) && allowed(settings, ['units', ...bools]) && ['imperial', 'metric'].includes(settings.units) && bools.every(key => typeof settings[key] === 'boolean'), 'Invalid settings.');
  if (state.hos !== null) {
    const h = state.hos;
    requireValid(record(h) && allowed(h, ['drive', 'shift', 'break', 'cycle', 'updatedAt', 'synthetic', 'source', 'manual', 'provenance']), 'Invalid manual clocks.');
    requireValid(['drive', 'shift', 'break', 'cycle'].every(key => typeof h[key] === 'number' && Number.isFinite(h[key]) && h[key] >= 0 && h[key] <= 999) && stampValid(h.updatedAt), 'Invalid manual clock values or timestamp.');
    requireValid((h.synthetic === undefined || h.synthetic === true) && (h.manual === undefined || h.manual === true), 'Clocks must be synthetic manual inputs.');
    for (const key of ['source', 'provenance']) requireValid(h[key] === undefined || string(h[key], 500, true), 'Invalid clock provenance.');
  }
  return state;
}

let sequence = 0;
export function saveTrip(state, fields) {
  validateState(state);
  const errors = validateTrip(fields);
  requireValid(errors.length === 0, errors.join(' '));
  const existing = fields.id === undefined ? null : state.trips.find(trip => trip.id === fields.id);
  requireValid(fields.id === undefined || existing, 'The trip to edit no longer exists.');
  requireValid(existing || state.trips.length < MAX_TRIPS, 'Use at most 100 synthetic trips.');
  let id = existing?.id;
  if (!id) do { id = `demo-${Date.now().toString(36)}-${(++sequence).toString(36)}`; } while (state.trips.some(trip => trip.id === id));
  const now = new Date().toISOString();
  const trip = {
    id, origin: fields.origin.trim(), destination: fields.destination.trim(),
    pickupAt: fields.pickupAt ?? '', pickupTimezone: fields.pickupTimezone ?? '',
    deliveryAt: fields.deliveryAt ?? '', deliveryTimezone: fields.deliveryTimezone ?? '',
    loadReference: fields.loadReference ?? '', weight: fields.weight ?? null,
    equipment: fields.equipment.trim(), notes: fields.notes ?? '', stops: [...(fields.stops ?? [])],
    synthetic: true, source: SOURCE, createdAt: existing?.createdAt ?? now, updatedAt: now,
  };
  return { ...state, trips: existing ? state.trips.map(item => item.id === id ? trip : item) : [...state.trips, trip], activeTripId: id };
}
export function selectTrip(state, id) {
  validateState(state);
  requireValid(state.trips.some(trip => trip.id === id), 'Selected trip does not exist.');
  return { ...state, activeTripId: id };
}
export function deleteTrip(state, id) {
  validateState(state);
  requireValid(state.trips.some(trip => trip.id === id), 'The trip to delete does not exist.');
  const trips = state.trips.filter(trip => trip.id !== id);
  return { ...state, trips, activeTripId: state.activeTripId === id ? trips[0]?.id ?? null : state.activeTripId };
}

export function exportState(state) {
  validateState(state);
  const text = JSON.stringify({ schema: 'routepilot-demo', version: 1, data: state });
  requireValid(new TextEncoder().encode(text).length <= MAX_BYTES, 'Demo data exceeds the 1 MiB limit.');
  return text;
}
export function importState(text) {
  requireValid(typeof text === 'string' && text.length <= MAX_BYTES && new TextEncoder().encode(text).length <= MAX_BYTES, 'Import must be JSON text no larger than 1 MiB.');
  let envelope;
  try { envelope = JSON.parse(text); } catch { throw new Error('Invalid JSON; no data was changed.'); }
  safeTree(envelope);
  requireValid(record(envelope) && allowed(envelope, ['schema', 'version', 'data']) && envelope.schema === 'routepilot-demo' && envelope.version === 1, 'Unsupported demo export schema or version.');
  return validateState(envelope.data);
}
export function loadState(storage) {
  try {
    const text = storage.getItem(STORAGE_KEY);
    return { state: text === null ? initialState() : importState(text), error: '' };
  } catch {
    return { state: initialState(), error: 'Saved demo data could not be read or is invalid. Existing storage was not changed. Export or recover any needed data before saving a replacement.' };
  }
}
export function saveState(storage, state) {
  try { storage.setItem(STORAGE_KEY, exportState(state)); return { ok: true, error: '' }; }
  catch { return { ok: false, error: 'Demo data could not be saved: storage may be denied, full, or the data invalid. Keep an export before leaving.' }; }
}
export function deleteDemoData(storage) {
  try {
    const keys = [];
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (typeof key === 'string' && key.startsWith(PREFIX)) keys.push(key);
    }
    for (const key of keys) storage.removeItem(key);
    return { ok: true, error: '' };
  } catch { return { ok: false, error: 'Demo deletion could not finish. Some demo keys may remain; unrelated keys were not targeted. Retry when storage is available.' }; }
}

// Access to the localStorage getter itself can fail; keep it inside the boundary.
function browserStorage(action) {
  try { return action(window.localStorage); }
  catch { return { ok: false, error: 'Browser demo storage is unavailable. No durable change was confirmed.' }; }
}
function button(ctx, parent, label, action) {
  const node = ctx.element('button', label);
  node.type = 'button';
  node.addEventListener('click', action);
  parent.append(node);
  return node;
}
function field(ctx, parent, name, label, value = '', type = 'text') {
  const wrap = ctx.element('div');
  wrap.style.marginBottom = '16px';
  const node = ctx.element(type === 'textarea' ? 'textarea' : 'input');
  node.id = `rp03-${name}`;
  if (type !== 'textarea') node.type = type;
  else node.rows = 4;
  node.value = value;
  node.style.width = '100%';
  node.style.minHeight = '48px';
  node.style.padding = '10px';
  const caption = ctx.element('label', label);
  caption.htmlFor = node.id;
  wrap.append(caption, node);
  parent.append(wrap);
  return node;
}
function attempt(ctx, action) {
  try { action(); } catch (error) { ctx.notify(error.message || 'The action could not finish.'); }
}
function commitAndFocus(ctx, state, options, target = 'origin') {
  const result = ctx.commit(state, options);
  const doc = window.document;
  (doc?.getElementById(`rp03-${target}`) ?? doc?.getElementById('rp03-transfer'))?.focus();
  return result;
}
function confirmStopped(message) {
  return window.confirm(`${message}\nReview while safely stopped. Continue?`);
}

export default {
  sections: ['trip', 'settings'],
  initialize(ctx) {
    const result = browserStorage(loadState);
    ctx.commit(result.state ?? initialState(), { persist: false, message: result.error });
  },
  persist(state) { return browserStorage(storage => saveState(storage, state)); },
  render(ctx) {
    // Storage tools also appear on Settings; the editor belongs only on Trip.
    const settingsOnly = window.location.hash === '#settings';
    const { element, card, grid } = ctx;
    let active = true;
    if (!settingsOnly) {
      const selected = ctx.getState().trips.find(trip => trip.id === ctx.getState().activeTripId);
      const list = card('Your synthetic trips', 'Select a fictional load to review. Save changes before selecting another trip. Up to 100 trips can be kept on this browser.', 'Synthetic demo');
      if (!ctx.getState().trips.length) list.append(element('p', 'No saved trips. Create a fictional trip below or use Load Demo.'));
      const choices = element('div', undefined, 'actions');
      for (const trip of ctx.getState().trips) {
        const choose = button(ctx, choices, `${trip.loadReference || 'Demo trip'}: ${trip.origin} → ${trip.destination}`, () => attempt(ctx, () => commitAndFocus(ctx, selectTrip(ctx.getState(), trip.id), { message: 'Synthetic trip selected.' })));
        choose.setAttribute('aria-pressed', String(trip.id === selected?.id));
      }
      list.append(choices);
      grid.append(list);
      const panel = card('Synthetic trip editor', 'Fictional details only. No real locations, load documents or personal data. Appointments are local wall times with explicit IANA timezones; no ETA or driving allowance is calculated.', 'Review while safely stopped');
      const mode = element('p', selected ? `Editing ${selected.loadReference || selected.id}. Source: ${selected.source}. Created: ${selected.createdAt}. Last updated: ${selected.updatedAt}.` : 'Creating a new fictional trip.');
      panel.append(mode);
      const form = element('form');
      const inputs = {};
      let deleteButton;
      const definitions = [
        ['origin', 'Fictional origin (required)', 'text', 500],
        ['destination', 'Fictional destination (required)', 'text', 500],
        ['pickupAt', 'Pickup appointment (optional)', 'datetime-local'],
        ['pickupTimezone', 'Pickup timezone, e.g. America/Chicago or UTC', 'text', 100],
        ['deliveryAt', 'Delivery appointment (optional)', 'datetime-local'],
        ['deliveryTimezone', 'Delivery timezone, e.g. America/Chicago or UTC', 'text', 100],
        ['loadReference', 'Synthetic load reference', 'text', 200],
        ['weight', 'Optional weight (pounds, regardless of display units)', 'number'],
        ['equipment', 'Equipment (required; not a verified routing profile)', 'text', 500],
        ['notes', 'Synthetic trip notes', 'textarea', 10000],
        ['stops', 'Planned fictional stop IDs, one per line (up to 100)', 'textarea', 10100],
      ];
      let editId = selected?.id;
      for (const [name, label, type, max] of definitions) {
        const value = name === 'stops' ? (selected?.stops ?? []).join('\n') : selected?.[name] ?? '';
        inputs[name] = field(ctx, form, name, label, value, type);
        if (max) inputs[name].maxLength = max;
        inputs[name].required = ['origin', 'destination', 'equipment'].includes(name);
      }
      inputs.weight.min = '0'; inputs.weight.step = 'any';
      const actions = element('div', undefined, 'actions');
      const save = element('button', selected ? 'Save synthetic trip changes' : 'Create synthetic trip');
      save.type = 'submit';
      actions.append(save);
      button(ctx, actions, 'Start a new synthetic trip', () => {
        if (!confirmStopped('Discard unsaved edits and start a new fictional trip?')) return;
        editId = undefined;
        mode.textContent = 'Creating a new fictional trip. The previously selected trip is unchanged.';
        if (deleteButton) deleteButton.disabled = true;
        for (const input of Object.values(inputs)) input.value = '';
        save.textContent = 'Create synthetic trip';
        inputs.origin.focus();
      });
      if (selected) deleteButton = button(ctx, actions, 'Delete selected trip', () => attempt(ctx, () => {
        if (confirmStopped('Delete this selected synthetic trip?')) commitAndFocus(ctx, deleteTrip(ctx.getState(), selected.id), { message: 'Synthetic trip deleted.' });
      }));
      form.append(actions);
      form.addEventListener('submit', event => {
        event.preventDefault();
        attempt(ctx, () => {
          const fields = Object.fromEntries(Object.entries(inputs).map(([key, input]) => [key, input.value]));
          fields.weight = fields.weight === '' ? null : Number(fields.weight);
          fields.stops = fields.stops.split('\n').map(value => value.trim()).filter(Boolean);
          if (editId !== undefined) fields.id = editId;
          const next = saveTrip(ctx.getState(), fields);
          if (confirmStopped('Save these reviewed synthetic trip details?')) commitAndFocus(ctx, next, { message: 'Synthetic trip saved on this browser.' });
        });
      });
      panel.append(form);
      grid.append(panel);
    }
    const storagePanel = card('Synthetic storage and transfer', 'Only fictional data belongs here. Versioned localStorage stays on this browser until deleted, but is not authentication, backup or a production database. Anyone using this browser profile may access it. Exports include trips, favorites, manual clocks and settings. Real location and raw documents are never part of this data format.', 'Local demo data');
    storagePanel.classList.add('span-all');
    const transfer = field(ctx, storagePanel, 'transfer', 'Synthetic JSON export / import (up to 1 MiB). Paste or choose a demo export, then review before replacing the workspace.', '', 'textarea');
    transfer.maxLength = MAX_BYTES;
    transfer.spellcheck = false;
    const file = field(ctx, storagePanel, 'file', 'Choose a synthetic JSON export', '', 'file');
    file.accept = '.json,application/json';
    let reading = 0;
    file.addEventListener('change', async () => {
      const generation = ++reading;
      const selectedFile = file.files?.[0];
      if (!selectedFile) return;
      try {
        requireValid(selectedFile.size <= MAX_BYTES && /\.json$/i.test(selectedFile.name), 'Choose a JSON export no larger than 1 MiB.');
        const text = await selectedFile.text();
        if (!active || generation !== reading) return;
        importState(text);
        transfer.value = text;
        ctx.notify('Synthetic JSON loaded for review; nothing has been saved.');
      } catch (error) { if (active && generation === reading) ctx.notify(error.message || 'Could not read the export.'); }
      finally { if (active && generation === reading) file.value = ''; }
    });
    const actions = element('div', undefined, 'actions');
    button(ctx, actions, 'Export synthetic JSON', () => attempt(ctx, () => {
      transfer.value = exportState(ctx.getState());
      transfer.focus(); transfer.select();
      ctx.notify('Synthetic export is ready in the text field. Copy it to a local JSON file; it is not a backup until you keep a copy.');
    }));
    button(ctx, actions, 'Review and import synthetic JSON', () => attempt(ctx, () => {
      const next = importState(transfer.value);
      const summary = next.trips.map(trip => `${trip.loadReference || trip.id}: ${trip.origin} → ${trip.destination}`).join('\n');
      if (confirmStopped(`Replace ALL current demo trips, favorites, clocks and settings with ${next.trips.length} imported synthetic trip(s)?\n${summary}\nImport only fictional data. Unsaved edits will be discarded.`)) {
        commitAndFocus(ctx, next, { message: 'Reviewed synthetic JSON imported.' }, 'transfer');
      }
    }));
    button(ctx, actions, 'Delete All Demo Data', () => {
      if (!confirmStopped('Delete All Demo Data from this browser and clear all editable demo state? This removes only routepilot.demo.* keys. Keep an export first if needed.')) return;
      const result = browserStorage(deleteDemoData);
      if (result.ok) commitAndFocus(ctx, initialState(), { persist: false, message: 'All demo data deleted. Reload stays empty; use Load Demo explicitly to begin again.' });
      else ctx.notify(result.error);
    });
    storagePanel.append(actions);
    grid.append(storagePanel);
    return () => { active = false; reading++; transfer.value = ''; file.value = ''; };
  },
};
