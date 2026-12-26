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
import { saveTrip, validateTrip } from './trips.mjs';

const MAX_BYTES = 65536;
const definitions = [
  ['origin', 'Fictional origin (required to save)', 'text', 500],
  ['destination', 'Fictional destination (required to save)', 'text', 500],
  ['equipment', 'Equipment (required to save; not a routing profile)', 'text', 500],
  ['loadReference', 'Synthetic load reference', 'text', 200],
  ['pickupAt', 'Pickup local appointment (YYYY-MM-DDTHH:mm)', 'text', 16],
  ['pickupTimezone', 'Pickup timezone (UTC or IANA name)', 'text', 100],
  ['deliveryAt', 'Delivery local appointment (YYYY-MM-DDTHH:mm)', 'text', 16],
  ['deliveryTimezone', 'Delivery timezone (UTC or IANA name)', 'text', 100],
  ['weight', 'Optional weight in pounds', 'number'],
  ['notes', 'Synthetic notes (text only)', 'textarea', 10000],
  ['stops', 'Fictional stop IDs, one per line (up to 100)', 'textarea', 10100],
];
const keys = definitions.map(([key]) => key);
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const requireValid = (ok, message) => { if (!ok) throw new Error(message); };
const formatError = 'Only synthetic .txt and .json loads are supported. PDF/image OCR is unavailable; use manual entry below.';
function checkTree(value, depth = 0) {
  requireValid(depth <= 12, 'Document nesting is too deep.');
  if (!value || typeof value !== 'object') return;
  for (const key of Object.keys(value)) {
    requireValid(!['__proto__', 'constructor', 'prototype'].includes(key), 'Unsafe document key.');
    checkTree(value[key], depth + 1);
  }
}
function weightFromText(value) {
  if (value === '') return null;
  requireValid(/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value), 'Weight must be a nonnegative decimal number of pounds.');
  return Number(value);
}

/** Parse only bounded synthetic data. Never return raw text, filename or executable content. */
export function parseLoadDocument(text, filename) {
  try {
    requireValid(typeof filename === 'string' && /\.(txt|json)$/i.test(filename), formatError);
    requireValid(typeof text === 'string' && text.length <= MAX_BYTES && new TextEncoder().encode(text).length <= MAX_BYTES, 'Document must be text no larger than 64 KiB (UTF-8).');
    let fields;
    if (/\.json$/i.test(filename)) {
      let envelope;
      try { envelope = JSON.parse(text); } catch { throw new Error('Invalid JSON document. Nothing was applied.'); }
      checkTree(envelope);
      requireValid(record(envelope) && Object.keys(envelope).every(key => ['type', 'version', 'synthetic', 'fields'].includes(key)) && envelope.type === 'routepilot-load' && envelope.version === 1 && envelope.synthetic === true, 'Use the synthetic routepilot-load JSON schema, version 1.');
      fields = envelope.fields;
    } else {
      fields = {};
      for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const colon = line.indexOf(':');
        requireValid(colon > 0, 'TXT requires one supported field: value per line.');
        const key = line.slice(0, colon).trim(), value = line.slice(colon + 1).trim();
        requireValid(keys.includes(key), 'Unsupported TXT field. Use the sample field names.');
        requireValid(!Object.hasOwn(fields, key), 'Duplicate TXT fields are not supported.');
        if (key === 'weight') fields[key] = weightFromText(value);
        else if (key === 'stops') {
          try { fields[key] = JSON.parse(value); } catch { throw new Error('TXT stops must be a JSON array of fictional stop IDs.'); }
        } else fields[key] = value;
      }
    }
    requireValid(record(fields) && Object.keys(fields).length > 0 && Object.keys(fields).every(key => keys.includes(key)), 'Document must contain supported load fields only.');
    // Missing fields are allowed for review. Placeholders validate supplied values only;
    // they are never returned or saved. Full required-field validation runs on save.
    const probe = { origin: 'Synthetic placeholder', destination: 'Synthetic placeholder', equipment: 'Synthetic placeholder', ...fields };
    for (const prefix of ['pickup', 'delivery']) {
      if (fields[`${prefix}At`] && !Object.hasOwn(fields, `${prefix}Timezone`)) probe[`${prefix}Timezone`] = 'UTC';
    }
    const errors = validateTrip(probe);
    requireValid(errors.length === 0, errors.join(' '));
    return { fields: { ...fields }, error: '' };
  } catch (error) {
    return { fields: {}, error: error.message || 'The synthetic document could not be parsed.' };
  }
}

export default {
  sections: ['documents'],
  render(ctx) {
    const { element, card, grid } = ctx;
    let active = true, reading = 0;
    const panel = card('Synthetic load documents', 'Fictional data only. Local text/JSON files up to 64 KiB. Raw files are discarded after extraction; only fields you review and confirm can be saved. Do not choose real documents. PDF/image OCR is unavailable.', 'Synthetic demo');
    panel.classList.add('span-all');
    const consentLabel = element('label', undefined, 'confirmation');
    const consent = element('input'); consent.type = 'checkbox'; consent.id = 'rp09-synthetic';
    consentLabel.htmlFor = consent.id;
    consentLabel.append(consent, element('span', 'I confirm these are synthetic details and I am safely stopped.'));
    const fileLabel = element('label', 'Choose a synthetic TXT or JSON load');
    const file = element('input'); file.type = 'file'; file.id = 'rp09-file'; file.accept = '.txt,.json,text/plain,application/json'; file.disabled = true;
    fileLabel.htmlFor = file.id;
    const status = element('p', 'No document loaded. You can also enter synthetic details manually below.');
    status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
    const instructions = element('p', 'TXT: one exact field name and value per line, such as origin: Fictional Yard. Supported fields: ' + keys.join(', ') + '. TXT stops uses a JSON array; notes use one line. JSON uses type routepilot-load, version 1, synthetic true and a fields object. Missing fields can be filled in during review.');
    const samples = element('div', undefined, 'actions');
    for (const ext of ['txt', 'json']) {
      const sample = element('a', `Download synthetic ${ext.toUpperCase()} sample`, 'button');
      sample.href = `./samples/demo-load.${ext}`; sample.download = `demo-load.${ext}`;
      samples.append(sample);
    }
    panel.append(consentLabel, fileLabel, file, status, instructions, samples);
    grid.append(panel);
    const review = card('Review or manually enter synthetic details', 'Saving creates a new fictional trip; existing trips are preserved. Review all fields while safely stopped. Appointments require explicit timezones before saving. Drafts disappear when you leave this screen.', 'Editable review');
    review.classList.add('span-all');
    const form = element('form');
    const inputs = {};
    const controls = element('div', undefined, 'form-grid');
    for (const [key, label, type, max] of definitions) {
      const wrap = element('div');
      const caption = element('label', label);
      const input = element(type === 'textarea' ? 'textarea' : 'input');
      input.id = `rp09-${key}`; caption.htmlFor = input.id;
      if (type !== 'textarea') input.type = type;
      if (max) input.maxLength = max;
      input.value = ''; input.autocomplete = 'off'; input.spellcheck = false;
      input.required = ['origin', 'destination', 'equipment'].includes(key);
      if (key === 'weight') { input.min = '0'; input.step = 'any'; }
      wrap.append(caption, input); controls.append(wrap); inputs[key] = input;
    }
    const actions = element('div', undefined, 'actions');
    const save = element('button', 'Confirm and save as new synthetic trip'); save.type = 'submit'; save.disabled = true;
    const discard = element('button', 'Discard document draft'); discard.type = 'button';
    const manual = element('button', 'Use manual entry'); manual.type = 'button';
    const clear = () => {
      ++reading; file.value = '';
      for (const input of Object.values(inputs)) input.value = '';
    };
    discard.addEventListener('click', () => {
      clear(); save.disabled = !consent.checked;
      status.textContent = 'Document draft discarded. Saved trips are unchanged.'; inputs.origin.focus();
    });
    manual.addEventListener('click', () => { inputs.origin.focus(); });
    consent.addEventListener('change', () => {
      file.disabled = !consent.checked; save.disabled = !consent.checked;
      if (!consent.checked) { clear(); status.textContent = 'Consent removed; document draft discarded.'; }
    });
    file.addEventListener('change', async () => {
      const selectedFile = file.files?.[0];
      clear();
      const generation = reading;
      if (!selectedFile || !consent.checked || !active) return;
      save.disabled = true;
      status.textContent = 'Reading synthetic document locally…';
      try {
        requireValid(/\.(txt|json)$/i.test(selectedFile.name), formatError);
        requireValid(Number.isFinite(selectedFile.size) && selectedFile.size >= 0 && selectedFile.size <= MAX_BYTES, 'Document must be no larger than 64 KiB.');
        const result = parseLoadDocument(await selectedFile.text(), selectedFile.name);
        if (!active || generation !== reading || !consent.checked) return;
        requireValid(!result.error, result.error);
        for (const [key, value] of Object.entries(result.fields)) inputs[key].value = key === 'stops' ? value.join('\n') : value ?? '';
        status.textContent = 'Synthetic fields extracted for review. Raw file discarded. Nothing has been saved.';
        inputs.origin.focus();
      } catch (error) {
        if (active && generation === reading) status.textContent = error.message || 'File could not be read. Use manual entry.';
      } finally {
        if (active && generation === reading) { file.value = ''; save.disabled = !consent.checked; }
      }
    });
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (!active || save.disabled || !consent.checked) return;
      try {
        const fields = Object.fromEntries(Object.entries(inputs).map(([key, input]) => [key, input.value]));
        fields.weight = weightFromText(fields.weight.trim());
        fields.stops = fields.stops.split('\n').map(value => value.trim()).filter(Boolean);
        const errors = validateTrip(fields);
        requireValid(errors.length === 0, errors.join(' '));
        if (!window.confirm('Create a new trip from these reviewed synthetic fields? Only extracted fields will be stored on this browser. Confirm while safely stopped.')) return;
        const next = saveTrip(ctx.getState(), fields);
        const result = ctx.commit(next, { message: 'Reviewed synthetic trip saved on this browser. Raw document discarded.' });
        if (!result.ok) ctx.notify(result.error || 'Trip remains in memory; saving failed.');
        window.document?.getElementById('rp09-synthetic')?.focus();
      } catch (error) { status.textContent = error.message || 'Trip could not be saved.'; }
    });
    actions.append(save, discard, manual);
    form.append(controls, actions); review.append(form);
    review.append(element('p', 'Saved fields remain in browser localStorage until deleted. It is not private access control or a backup. Delete individual saved trips in Trip, or confirm Delete All Demo Data in Settings.'));
    review.append(ctx.link('Manage / delete saved synthetic trips', 'trip'), ctx.link('Delete All Demo Data in Settings', 'settings'));
    grid.append(review);
    return () => { active = false; clear(); consent.checked = false; };
  },
};
