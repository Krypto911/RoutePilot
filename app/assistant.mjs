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
import { dashboard } from './state.mjs';
import { saveTrip } from './trips.mjs';

const commands = ['Show my trip', 'Show my entered clocks', 'Show saved stops', 'Help me use this prototype'];
const limits = 'Limited local assistant, not connected AI. No verified truck routing, live prices or parking availability, or legal driving allowance is available.';
const help = `${limits}\nCommands: ${commands.join('; ')}; Add a trip note: your fictional note. Use Trip to create or select a synthetic trip, HOS for manual inputs, and Settings for confirmed demo deletion. Review changes while safely stopped. Text works without microphone or location access.`;
const MAX_COMMAND = 10030;

/** Deterministic local commands. Deletion is never performed through this API. */
export function assistantCommand(state, text) {
  const result = (reply, next = state, requiresConfirmation = false) => ({ state: next, reply, requiresConfirmation });
  if (typeof text !== 'string' || !text.trim()) return result('Enter a text command. ' + help);
  if (text.length > MAX_COMMAND) return result('Command is too long. Trip notes can contain at most 10,000 characters in total. No data changed.');
  const input = text.trim();
  const note = /^add\s+a\s+trip\s+note\s*:\s*([\s\S]*)$/i.exec(input);
  const { trip, clocks, stops } = dashboard(state);
  // Parse the explicit note first: words such as “delete” inside a note are inert data.
  if (note) {
    if (!trip) return result('No trip selected. Create or select a synthetic trip in Trip before adding a note.');
    const content = note[1].trim();
    if (!content) return result('Enter a nonempty fictional note after “Add a trip note:”. No data changed.');
    const notes = trip.notes ? `${trip.notes}\n${content}` : content;
    if (notes.length > 10000) return result('The combined trip notes exceed 10,000 characters. Shorten the note or edit existing notes in Trip. No data changed.');
    try {
      return result('Synthetic note added to the selected trip. Browser storage status is reported separately.', saveTrip(state, { ...trip, notes }));
    } catch (error) {
      return result(`Note could not be added. ${error.message} No data changed.`);
    }
  }
  if (/\b(delete|reset|erase|clear|remove|wipe)\b/i.test(input)) {
    return result('Confirmation required while safely stopped. Nothing changed. Use Trip to review and confirm trip deletion, or Settings to review and confirm Delete All Demo Data. This assistant cannot execute destructive requests, including a follow-up “yes”.', state, true);
  }
  switch (input.toLowerCase().replace(/\s+/g, ' ')) {
    case 'show my trip':
      if (!trip) return result('No trip selected. Open Trip to create or select a fictional trip, or explicitly Load Demo from Dashboard.');
      return result(`Synthetic trip · ${trip.loadReference || trip.id}\nOrigin: ${trip.origin}\nDestination: ${trip.destination}\nEquipment: ${trip.equipment} (not a verified truck routing profile)\nWeight: ${trip.weight == null ? 'Not entered' : `${trip.weight} pounds`}\nPickup: ${trip.pickupAt ? `${trip.pickupAt} (${trip.pickupTimezone})` : 'Not entered'}\nDelivery: ${trip.deliveryAt ? `${trip.deliveryAt} (${trip.deliveryTimezone})` : 'Not entered'}\nNotes: ${trip.notes || 'None'}\nSource: ${trip.source}\nUpdated: ${trip.updatedAt}\nRouting, mileage and ETA are unavailable.`);
    case 'show my entered clocks':
      if (!clocks) return result('No manual clocks entered. Open HOS to record synthetic planning inputs. These are not ELD records or a legal driving allowance.');
      return result(`Manual synthetic clocks, as entered:\nDrive: ${clocks.drive} hours\nShift: ${clocks.shift} hours\nBreak: ${clocks.break} hours\nCycle: ${clocks.cycle} hours\nEntry timestamp: ${clocks.updatedAt}\nSource: ${clocks.source || 'Manual synthetic entry'}\nValues remain as entered, without a countdown or elapsed-time adjustment. Not ELD records, compliance certification or permission to drive.`);
    case 'show saved stops':
      return result(!trip ? 'No trip selected. Open Trip to select a fictional trip before saving stops.' : `Synthetic saved stop IDs for ${trip.loadReference || trip.id}:\n${stops.length ? stops.join('\n') : 'No stops saved to this trip.'}\nThese are organizational notes, not a verified route or live parking availability. Review details in Nearby Stops or Trip.`);
    case 'help me use this prototype': return result(help);
    default: return result(`Unsupported command. ${help}`);
  }
}

export default {
  sections: ['assistant'],
  render(ctx) {
    const { grid, card, element, link } = ctx;
    let active = true;
    const panel = card('Limited local assistant', limits, 'Local · Synthetic');
    panel.classList.add('span-all');
    const instruction = element('p', 'Use fictional data only. Commands stay in this browser. Notes become part of the selected synthetic trip and its local storage/export. Replies are not saved. Review changes while safely stopped.', 'notice-inline');
    instruction.id = 'assistant-instructions';
    const form = element('form');
    const field = element('div', undefined, 'field');
    const label = element('label', 'Text command'); label.htmlFor = 'assistant-command';
    const input = element('textarea');
    input.id = 'assistant-command'; input.name = 'command'; input.rows = 3; input.maxLength = MAX_COMMAND;
    input.setAttribute('aria-describedby', instruction.id);
    input.placeholder = 'Add a trip note: Review fictional paperwork';
    field.append(label, input);
    const confirmation = element('label', undefined, 'confirmation');
    const reviewed = element('input'); reviewed.type = 'checkbox'; reviewed.id = 'assistant-reviewed';
    confirmation.append(reviewed, element('span', 'For adding a note: I am safely stopped and have reviewed the command and selected synthetic trip.'));
    input.addEventListener('input', () => { reviewed.checked = false; });
    const submit = element('button', 'Run text command'); submit.type = 'submit';
    const response = element('p', 'Choose a command or type one below. No connected AI is used.');
    response.id = 'assistant-reply'; response.tabIndex = -1;
    response.setAttribute('role', 'status'); response.setAttribute('aria-live', 'polite'); response.setAttribute('aria-atomic', 'true');
    response.style.whiteSpace = 'pre-wrap'; response.style.overflowWrap = 'anywhere';
    function run(text) {
      if (!active) return;
      const isNote = typeof text === 'string' && /^\s*add\s+a\s+trip\s+note\s*:/i.test(text);
      if (isNote && !reviewed.checked) {
        response.textContent = 'Review the note command and selected trip while safely stopped, then check the review box before adding it.';
        reviewed.focus();
        return;
      }
      const current = ctx.getState();
      const result = assistantCommand(current, text);
      if (result.state !== current) {
        // commit rerenders this view; write feedback to the new live response node.
        const saved = ctx.commit(result.state, { message: result.reply });
        const live = grid.ownerDocument?.getElementById('assistant-reply');
        if (live) {
          live.textContent = saved?.ok === false ? `Note added in memory only. ${saved.error || 'Browser storage failed.'}` : result.reply;
          live.focus();
        }
      } else {
        response.textContent = result.reply;
        response.focus();
      }
    }
    form.addEventListener('submit', event => { event.preventDefault(); run(input.value); });
    form.append(field, confirmation, submit);
    const shortcuts = element('div', undefined, 'actions');
    for (const command of commands) {
      const button = element('button', command); button.type = 'button';
      button.addEventListener('click', () => run(command)); shortcuts.append(button);
    }
    const trip = dashboard(ctx.getState()).trip;
    panel.append(instruction, element('p', trip ? `Selected synthetic trip: ${trip.loadReference || trip.id} · ${trip.origin} → ${trip.destination}` : 'No trip selected. Open Trip before adding a note.'), shortcuts, response, form);
    const navigation = element('div', undefined, 'actions');
    navigation.append(link('Review selected trip', 'trip'), link('Enter manual clocks', 'hos'), link('Review demo data controls', 'settings'));
    panel.append(navigation); grid.append(panel);
    return () => { active = false; input.value = ''; reviewed.checked = false; response.textContent = ''; };
  },
};
