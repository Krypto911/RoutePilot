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
/** Settings contain only local prototype preferences, never browser consent. */
const booleans = ['reducedMotion', 'largeText', 'voiceEnabled', 'readAloud'];
const keys = ['units', ...booleans];
function record(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value));
}
function validate(value, partial = false) {
  if (!record(value) || Reflect.ownKeys(value).some(key => !keys.includes(key))) {
    throw new Error('Settings must contain only supported preferences.');
  }
  for (const key of keys) {
    if (partial && !Object.hasOwn(value, key)) continue;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) throw new Error(`Invalid ${key} preference.`);
    const item = descriptor.value;
    if (key === 'units' ? !['imperial', 'metric'].includes(item) : typeof item !== 'boolean') {
      throw new Error(`Invalid ${key} preference.`);
    }
  }
}

export function updateSettings(state, patch) {
  if (!record(state)) throw new Error('A workspace state is required.');
  validate(state.settings);
  validate(patch, true);
  return { ...state, settings: { ...state.settings, ...patch } };
}

export function integrationStatus() {
  return [
    { name: 'Local workspace', status: 'local', description: 'Synthetic trip editing, manual clock entry, text commands, reviewed text/JSON imports and preferences run locally. Browser storage can fail; save errors leave changes in memory.' },
    { name: 'Fictional demo data', status: 'demo', description: 'Invented U.S. dry-van trips and facilities are practice data. No real mileage, ETA, current fuel prices or live parking availability is provided.' },
    { name: 'Verified truck routing', status: 'unavailable', description: 'Verified clearances and turn-by-turn truck guidance remain unavailable. The optional connected Assistant can request TomTom planning estimates after actual vehicle-profile entry; it requires separate server setup and consent. An equipment label is not a verified routing profile.' },
    { name: 'Live prices and parking', status: 'unavailable', description: 'No live facility provider is connected. Unknown prices, hours, fuel cards and parking availability remain unknown.' },
    { name: 'Optional browser speech', status: 'local', description: 'Optional browser controls only; device support is unverified. Speech needs separate consent and may use external browser services; complete text controls remain available. No microphone or location is requested from Settings.' },
    { name: 'Connected AI and ELD', status: 'unavailable', description: 'Text commands use a limited local parser, not a connected model for open-ended reasoning. The optional connected Assistant can use OpenAI to speak its answers after server setup. Clocks remain manual planning inputs, not ELD records, compliance certification or a legal driving allowance.' },
    { name: 'Real documents and OCR', status: 'unavailable', description: 'Only synthetic text/JSON up to 64 KiB is accepted for editable review. Raw files are discarded. PDF/image OCR and real-document processing are unavailable.' },
    { name: 'Private hosted MVP', status: 'future', description: 'Before hosting: establish authentication and a private-access boundary, server storage, user access controls, retention/deletion policy and tested backups/restoration. Verified truck routing requires a suitable provider and vehicle-profile validation. Real documents require a reviewed privacy and secure processing design.' },
    { name: 'Live device session', status: 'local', description: 'Assistant offers opt-in live browser location and foreground Hey Malik phrase recognition. Sessions stop after ten minutes, on leaving Assistant, or when the page is hidden. Browser/device behavior requires testing. Optional OpenAI speech and TomTom lookup need the connected server, its private keys, and separate session consent; Check connection in Assistant shows readiness.' },
    { name: 'Native mobile and background voice', status: 'future', description: 'App-store distribution, native background voice, offline wake-word detection and locked-screen activation remain future work. Billing is not enabled.' },
  ];
}

// Owned by this module so preferences need no shared-shell or stylesheet edits.
// Observe shell replacements to cover imported settings, demo reset and deletion,
// including Dashboard, where the shell does not call feature render adapters.
function applyAppearance(doc, settings) {
  if (!doc?.head || !doc.documentElement) return;
  let style = doc.getElementById('rp10-appearance');
  if (!style) {
    style = doc.createElement('style');
    style.id = 'rp10-appearance';
    doc.head.append(style);
  }
  const css = `${settings.largeText ? `
    body { font-size: 20px; }
    body :is(p, label, input, select, textarea, button, .button, nav a, dt, dd, .badge, .summary-label, .workspace-summary strong, footer, .topbar, .sidebar-note) { font-size: 1em; }
    body h2 { font-size: 1.4em; }
    body h3 { font-size: 1.2em; }
  ` : ''}${settings.reducedMotion ? `
    *, *::before, *::after { scroll-behavior: auto !important; animation: none !important; transition: none !important; }
  ` : ''}`;
  if (style.textContent !== css) style.textContent = css;
}

export default {
  sections: ['settings'],
  initialize(ctx) {
    const doc = typeof document === 'undefined' ? null : document;
    if (!doc) return;
    applyAppearance(doc, ctx.getState().settings);
    const Observer = doc.defaultView?.MutationObserver;
    const view = doc.getElementById?.('view');
    if (Observer && view) {
      const observer = new Observer(() => applyAppearance(doc, ctx.getState().settings));
      observer.observe(view, { childList: true });
    }
  },
  render(ctx) {
    const { grid, element, card } = ctx;
    const doc = grid.ownerDocument;
    const settings = ctx.getState().settings;
    applyAppearance(doc, settings);
    let active = true;
    const panel = card('Your preferences', 'Layout, colors and typography remain a design proposal. Review changes while safely stopped. Preferences belong to this browser workspace.', 'Local settings');
    const form = element('form', undefined, 'form-grid');
    const unitField = element('div', undefined, 'field');
    const unitLabel = element('label', 'Preferred units'); unitLabel.htmlFor = 'settings-units';
    const units = element('select'); units.id = 'settings-units';
    for (const [value, text] of [['imperial', 'Imperial (mi / lb)'], ['metric', 'Metric (km / kg)']]) {
      const option = element('option', text); option.value = value; units.append(option);
    }
    units.value = settings.units;
    unitField.append(unitLabel, units);
    const unitNote = element('p', 'Units are a saved display preference. Existing trip weight entry remains explicitly in pounds; manual clocks remain hours. Connected Assistant driving distance and live-location accuracy are always displayed in miles. Its provider driving-time estimate excludes rest breaks; the demo trip model does not calculate mileage or ETA.', 'muted');
    unitNote.id = 'settings-units-note'; units.setAttribute('aria-describedby', unitNote.id);
    unitField.append(unitNote); form.append(unitField);
    const inputs = {};
    for (const [key, label] of [
      ['largeText', 'Use larger text throughout the workspace'],
      ['reducedMotion', 'Reduce motion (system reduced-motion settings also apply)'],
      ['voiceEnabled', 'Remember a preference for optional browser voice'],
      ['readAloud', 'Remember a preference for optional read-aloud'],
    ]) {
      const wrapper = element('label', undefined, 'confirmation');
      const input = element('input'); input.type = 'checkbox'; input.id = `settings-${key}`; input.checked = settings[key];
      inputs[key] = input;
      wrapper.append(input, element('span', label)); form.append(wrapper);
      if (['voiceEnabled', 'readAloud'].includes(key)) input.setAttribute('aria-describedby', 'settings-speech-note');
    }
    const speechNote = element('p', 'Voice and read-aloud default to off. These saved preferences do not control the Assistant’s separate speech buttons or grant consent. Browser speech may send audio or reply text to an external service. The Assistant requires fresh consent and an explicit action; saving settings never requests the microphone or location. Text supports every core action.', 'notice-inline');
    speechNote.id = 'settings-speech-note';
    const error = element('p', '', 'form-error'); error.setAttribute('role', 'alert');
    const save = element('button', 'Apply preferences'); save.type = 'submit'; save.id = 'settings-save';
    form.append(speechNote, error, save);
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (!active) return;
      try {
        const patch = { units: units.value, ...Object.fromEntries(booleans.map(key => [key, inputs[key].checked])) };
        const next = updateSettings(ctx.getState(), patch);
        ctx.commit(next, { message: 'Preferences applied. Browser storage is local to this profile; voice consent remains separate.' });
        doc?.getElementById('settings-save')?.focus();
      } catch (problem) { error.textContent = problem.message || 'Could not apply preferences.'; }
    });
    panel.append(form); grid.append(panel);

    grid.append(card('Privacy and demo data', 'Only fictional data belongs here. Versioned routepilot.demo.* localStorage is specific to this browser, profile and site origin. It is not an authenticated database, backup or cross-device sync. Anyone using this profile, or code running on this origin, may access it. Browser clearing, private mode or quota limits can erase or prevent saves. Keep real loads, personal details and real locations out of demo fields.', 'Synthetic data only'));
    grid.append(card('Choose what to keep', 'Use the synthetic storage controls on this page to review/import or export fictional data. Confirm Delete All Demo Data while safely stopped to remove only RoutePilot demo keys and clear the workspace; reload stays empty. Deleting browser data cannot remove exported copies: delete those separately. No automatic demo reseeding occurs. Real location stays in memory and raw imported files are discarded.', 'Retention and deletion'));
    const status = card('Integration status', 'Local means browser functionality, demo means fictional data, unavailable means not connected, and future means proposed work. Browser/device behavior, focus, contrast and responsive layout require manual verification.', 'Prototype boundaries');
    status.classList.add('span-all');
    for (const item of integrationStatus()) {
      const entry = element('section');
      entry.append(element('h3', `${item.name} · ${item.status}`), element('p', item.description)); status.append(entry);
    }
    grid.append(status);
    return () => { active = false; };
  },
};
