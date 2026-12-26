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
/** Manual synthetic planning inputs; never a legal driving allowance or ELD. */
const clockFields = [['drive', 'Drive'], ['shift', 'Shift'], ['break', 'Break'], ['cycle', 'Cycle']];

export function setHOS(state, inputs, isoTimestamp) {
  if (!inputs || typeof inputs !== 'object' || Array.isArray(inputs)) throw Error('Enter all four clock values.');
  for (const [key, label] of clockFields) {
    if (typeof inputs[key] !== 'number' || !Number.isFinite(inputs[key]) || inputs[key] < 0 || inputs[key] > 999) {
      throw Error(`${label} must be a number from 0 to 999 hours. This input range is not a legal allowance.`);
    }
  }
  if (typeof isoTimestamp !== 'string' || !Number.isFinite(Date.parse(isoTimestamp)) || new Date(isoTimestamp).toISOString() !== isoTimestamp) {
    throw Error('A valid UTC entry timestamp is required.');
  }
  return { ...state, hos: {
    ...Object.fromEntries(clockFields.map(([key]) => [key, inputs[key]])),
    updatedAt: isoTimestamp, synthetic: true,
    source: 'Manually entered synthetic planning inputs; not ELD records',
  } };
}

function ageLabel(timestamp) {
  const age = Date.now() - Date.parse(timestamp);
  if (!Number.isFinite(age)) return 'Entry age unavailable.';
  if (age < 0) return 'Entry timestamp is in the future; review your device clock.';
  const minutes = Math.floor(age / 60000);
  return `Entry age when this screen opened: ${minutes < 1 ? 'less than a minute' : minutes < 60 ? `${minutes} minutes` : `${Math.floor(minutes / 60)} hours`} ago. Values do not count down.`;
}

export default {
  sections: ['hos'],
  render({ grid, card, element, getState, commit, link }) {
    const current = getState().hos;
    const panel = card('Your entered clocks', 'Record fictional planning inputs while safely stopped. Review all four values before saving.', 'Manual · Synthetic');
    panel.classList.add('hos-editor');
    const explanation = element('p', 'These are not ELD records, compliance calculations or permission to drive. No jurisdiction or hours-of-service rules are applied. The 0–999 range is a technical input limit only.', 'notice-inline');
    explanation.id = 'hos-limitations';
    const form = element('form');
    form.setAttribute('aria-describedby', 'hos-limitations');
    const fields = element('div', undefined, 'form-grid');
    const controls = {};
    for (const [key, label] of clockFields) {
      const field = element('div', undefined, 'field');
      const input = element('input');
      input.id = `hos-${key}`; input.name = key; input.type = 'number';
      input.min = '0'; input.max = '999'; input.step = 'any'; input.required = true;
      input.inputMode = 'decimal'; input.value = current?.[key] == null ? '' : String(current[key]);
      const caption = element('label', `${label} input · hours`);
      caption.htmlFor = input.id;
      field.append(caption, input); fields.append(field); controls[key] = input;
    }
    const confirmation = element('label', undefined, 'confirmation');
    const consent = element('input'); consent.type = 'checkbox'; consent.required = true;
    consent.id = 'hos-reviewed';
    confirmation.append(consent, element('span', 'I am safely stopped and have reviewed these synthetic inputs.'));
    const error = element('p', '', 'form-error'); error.setAttribute('role', 'alert');
    const save = element('button', 'Save entered clocks'); save.type = 'submit';
    const actions = element('div', undefined, 'actions'); actions.append(save, link('Back to dashboard', 'dashboard'));
    form.append(fields, confirmation, error, actions);
    form.addEventListener('submit', event => {
      event.preventDefault();
      error.textContent = '';
      try {
        if (!consent.checked) throw Error('Review your inputs while safely stopped before saving.');
        const values = {};
        for (const [key, label] of clockFields) {
          if (!controls[key].value.trim()) throw Error(`Enter the ${label.toLowerCase()} input, including zero when intended.`);
          values[key] = Number(controls[key].value);
        }
        commit(setHOS(getState(), values, new Date().toISOString()), { message: 'Manual synthetic clocks updated. Values remain as entered; no driving allowance was calculated.' });
        document.querySelector('#hos-entry-summary')?.focus();
      } catch (problem) { error.textContent = problem.message; }
    });
    panel.append(explanation, form); grid.append(panel);
    const summary = card(current ? 'Last recorded entry' : 'No clocks recorded yet', current ? 'The dashboard reads these same values from your shared workspace.' : 'Blank fields mean no entry. They never imply available driving time.', current ? 'As entered' : 'Empty clocks');
    summary.id = 'hos-entry-summary'; summary.tabIndex = -1;
    if (current) {
      const values = element('dl', undefined, 'clock-values');
      for (const [key, label] of clockFields) {
        const item = element('div', undefined, 'clock-tile');
        item.append(element('dt', `${label} input`), element('dd', `${current[key]} h`)); values.append(item);
      }
      summary.append(values, element('p', `Entry timestamp (UTC): ${current.updatedAt}`, 'muted'), element('p', ageLabel(current.updatedAt), 'muted'));
    }
    summary.append(element('p', 'Source: manual synthetic entry. Storage, when available, is local to this browser; it is not a certified logbook.', 'muted'));
    grid.append(summary);
  },
};
