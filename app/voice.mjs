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
import { claimAudio, releaseAudio, audioOwnedByOther } from './audio-focus.mjs';
import { selectVoice } from './speech-voices.mjs';

const recognitionType = env => typeof env?.SpeechRecognition === 'function' ? env.SpeechRecognition : env?.webkitSpeechRecognition;
export function speechSupport(env = {}) {
  return {
    recognition: typeof recognitionType(env) === 'function',
    synthesis: typeof env?.SpeechSynthesisUtterance === 'function' &&
      typeof env?.speechSynthesis?.speak === 'function' && typeof env?.speechSynthesis?.cancel === 'function',
  };
}

/** No browser work until an explicit method call. Consent is never persisted.
 * Device permission prompts, iOS behavior and audio output require browser testing.
 */
export function createSpeechController(env = {}, { onText = () => {}, onState = () => {}, onError = () => {} } = {}) {
  let session = null;
  let utterance = null;
  const focusOwner = () => { cancel(); stopSpeaking(); };
  const releaseIfIdle = () => { if (!session && !utterance) releaseAudio(env, focusOwner); };
  const error = message => { onError(message); return false; };
  function detach(recognition) {
    recognition.onstart = recognition.onresult = recognition.onerror = recognition.onend = null;
  }
  function cancel() {
    const current = session;
    session = null;
    if (current) {
      detach(current.recognition);
      try { current.recognition.abort(); } catch { error('Microphone cancellation failed. Check the browser microphone indicator and permission controls.'); }
    }
    onState('cancelled');
    releaseIfIdle();
  }
  function start(options = {}) {
    if (options?.consent !== true) return error('Consent required: browser speech may use external processing. Text commands remain available.');
    if (!speechSupport(env).recognition) return error('Speech recognition is unavailable in this browser. Use text commands.');
    if (session) return false;
    stopSpeaking();
    claimAudio(env, focusOwner);
    let recognition;
    try {
      recognition = new (recognitionType(env))();
      recognition.continuous = false;
      recognition.interimResults = false;
      recognition.maxAlternatives = 1;
      recognition.lang = 'en-US';
      const current = { recognition, stopping: false, delivered: new Set() };
      session = current;
      recognition.onstart = () => { if (session === current && !current.stopping) onState('listening'); };
      recognition.onresult = event => {
        if (session !== current) return;
        const results = event?.results;
        for (let index = event?.resultIndex ?? 0; index < (results?.length ?? 0); index++) {
          const result = results[index];
          const text = result?.[0]?.transcript;
          if (result?.isFinal !== true || current.delivered.has(index) || typeof text !== 'string' || !text.trim()) continue;
          current.delivered.add(index);
          if (text.length > 10030) { error('Recognized command is too long. Use a shorter text command.'); continue; }
          onText(text.trim());
          if (session !== current) return;
        }
      };
      recognition.onerror = event => {
        if (session !== current) return;
        session = null;
        detach(recognition);
        try { recognition.abort(); } catch { /* Error state already reports failure. */ }
        const messages = {
          'not-allowed': 'Microphone permission denied. Use text or review browser permissions before retrying.',
          'service-not-allowed': 'Browser speech service permission denied. Use text commands.',
          'audio-capture': 'No microphone is available. Use text commands.',
          'no-speech': 'No speech detected. Use text or explicitly try again.',
          network: 'Browser speech service is unavailable or offline. Use text commands.',
          aborted: 'Speech recognition was cancelled. Use text or explicitly try again.',
        };
        onState('error');
        releaseIfIdle();
        error(messages[event?.error] || 'Speech recognition failed. Use text or explicitly try again.');
      };
      recognition.onend = () => {
        if (session !== current) return;
        session = null;
        detach(recognition);
        onState('idle');
        releaseIfIdle();
      };
      onState('requesting');
      recognition.start();
      return true;
    } catch {
      session = null;
      if (recognition) {
        detach(recognition);
        try { recognition.abort(); } catch { /* Startup failed. */ }
      }
      onState('error');
      releaseIfIdle();
      return error('Could not start speech recognition. Check browser permissions and use text commands.');
    }
  }
  function stop() {
    if (!session || session.stopping) return;
    session.stopping = true;
    onState('stopping');
    try { session.recognition.stop(); }
    catch { cancel(); error('Could not finish recognition. The draft was cancelled; use text commands.'); }
  }
  function stopSpeaking() {
    if (utterance) utterance.onend = utterance.onerror = null;
    utterance = null;
    try { if (!audioOwnedByOther(env, focusOwner)) env?.speechSynthesis?.cancel(); }
    catch { return error('Could not stop read-aloud. Check browser audio controls.'); }
    releaseIfIdle();
    return true;
  }
  function speak(text, { voiceURI = '' } = {}) {
    if (!speechSupport(env).synthesis) return error('Read-aloud is unavailable. The reply is available as text.');
    if (typeof text !== 'string' || !text.trim() || text.length > 20000) return error('Read-aloud needs a nonempty reply of at most 20,000 characters.');
    const selectedVoice = voiceURI ? selectVoice(env, voiceURI) : null;
    if (voiceURI && !selectedVoice) return error('Selected browser voice is unavailable. Choose another voice.');
    cancel(); // Never feed read-aloud audio into our microphone session.
    if (!stopSpeaking()) return false;
    claimAudio(env, focusOwner);
    try {
      const current = new env.SpeechSynthesisUtterance(text);
      if (selectedVoice) { current.voice = selectedVoice; current.lang = selectedVoice.lang; }
      utterance = current;
      current.onend = () => { if (utterance === current) { utterance = null; releaseIfIdle(); onState('silent'); } };
      current.onerror = () => { if (utterance === current) { utterance = null; releaseIfIdle(); onState('silent'); error('Read-aloud failed. Read the text reply.'); } };
      onState('speaking');
      env.speechSynthesis.speak(current);
      return true;
    } catch { stopSpeaking(); return error('Read-aloud failed. Read the text reply.'); }
  }
  return { start, stop, cancel, speak, stopSpeaking };
}

export default {
  sections: ['assistant'],
  render(ctx) {
    const { element, card, grid } = ctx;
    const doc = grid.ownerDocument;
    const env = doc?.defaultView || {};
    const support = speechSupport(env);
    let active = true;
    let busy = false;
    let reply = '';
    const panel = card('Optional browser voice', 'Push to talk while safely stopped. Full text commands remain available above and in the draft below.', 'Off by default');
    const disclosure = element('p', 'Browser speech recognition may send audio to an external service. Read-aloud may send reply text to a browser voice service. Use fictional data only. These buttons use push-to-talk; foreground phrase activation is in the separate Hey Malik panel. Starting either voice mode stops the other. Background and locked-screen listening are unavailable. Browser/device permissions and audio behavior need testing.', 'notice-inline');
    disclosure.id = 'voice-disclosure';
    const consentLabel = element('label', undefined, 'confirmation');
    const consent = element('input'); consent.type = 'checkbox'; consent.id = 'voice-consent';
    consent.setAttribute('aria-describedby', disclosure.id);
    consentLabel.append(consent, element('span', 'I understand possible external speech processing and consent for this view.'));
    const status = element('p', support.recognition ? 'Voice off. Consent and press Start talking to request the microphone.' : 'Speech recognition unavailable. Type a command below or use the text assistant above.');
    status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
    const response = element('p', 'No voice command has run.'); response.id = 'voice-reply'; response.tabIndex = -1;
    response.setAttribute('role', 'status'); response.style.whiteSpace = 'pre-wrap';
    const field = element('div', undefined, 'field');
    const label = element('label', 'Editable command draft (voice or text)'); label.htmlFor = 'voice-draft';
    const draft = element('textarea'); draft.id = 'voice-draft'; draft.maxLength = 10030; draft.rows = 3;
    field.append(label, draft);
    const reviewLabel = element('label', undefined, 'confirmation');
    const reviewed = element('input'); reviewed.type = 'checkbox';
    reviewLabel.append(reviewed, element('span', 'I am safely stopped and have reviewed this command and the selected synthetic trip.'));
    const muteLabel = element('label', undefined, 'confirmation');
    const mute = element('input'); mute.type = 'checkbox';
    muteLabel.append(mute, element('span', 'Mute read-aloud'));
    function button(text, action) {
      const node = element('button', text); node.type = 'button';
      node.addEventListener('click', () => { if (active) action(); }); return node;
    }
    function update() {
      start.disabled = !support.recognition || !consent.checked || busy;
      stop.disabled = !busy;
      read.disabled = !support.synthesis || !consent.checked || mute.checked || !reply;
      run.disabled = busy;
    }
    const controller = createSpeechController(env, {
      onText(text) {
        if (!active) return;
        draft.value = draft.value ? `${draft.value}\n${text}` : text;
        if (draft.value.length > 10030) { draft.value = ''; status.textContent = 'Draft exceeded the command limit and was cleared. Type a shorter command.'; }
        reviewed.checked = false;
      },
      onState(state) {
        if (!active) return;
        if (['requesting', 'listening', 'stopping'].includes(state)) busy = true;
        else busy = false;
        const messages = { requesting: 'Requesting microphone permission…', listening: 'Listening. Stop to finish, or Cancel to discard the draft.', stopping: 'Finishing recognition… Cancel remains available.', idle: 'Microphone session ended. Review and run the editable draft.', cancelled: 'Voice cancelled. Microphone session is off.', error: 'Speech failed. Text commands remain available.', speaking: 'Reading reply aloud. Stop read-aloud or mute at any time.', silent: 'Read-aloud finished.' };
        status.textContent = messages[state] || state; update();
      },
      onError(message) { if (active) status.textContent = message; },
    });
    const start = button('Start talking', () => { controller.stopSpeaking(); reviewed.checked = false; controller.start({ consent: consent.checked }); });
    const stop = button('Stop listening', () => controller.stop());
    function cancelDraft() { controller.cancel(); draft.value = ''; reviewed.checked = false; }
    const cancel = button('Cancel voice / clear draft', cancelDraft);
    const run = button('Run reviewed command', () => {
      if (busy) return;
      if (!reviewed.checked) { status.textContent = 'Review the draft and selected trip while safely stopped, then check the review box.'; reviewed.focus(); return; }
      controller.stopSpeaking();
      const state = ctx.getState();
      const result = assistantCommand(state, draft.value);
      reply = result.reply;
      if (result.state !== state) {
        const saved = ctx.commit(result.state, { message: reply });
        const live = doc?.getElementById('voice-reply');
        if (live) { live.textContent = saved?.ok === false ? `Note added in memory only. ${saved.error || 'Browser storage failed.'}` : result.reply; live.focus(); }
      } else { response.textContent = reply; response.focus(); update(); }
    });
    const read = button('Read reply aloud', () => { if (consent.checked && !mute.checked && reply) controller.speak(reply); });
    const stopRead = button('Stop read-aloud', () => { controller.stopSpeaking(); status.textContent = 'Read-aloud stopped.'; });
    draft.addEventListener('input', () => { reviewed.checked = false; });
    consent.addEventListener('change', () => { if (!active) return; if (!consent.checked) { cancelDraft(); controller.stopSpeaking(); } update(); });
    mute.addEventListener('change', () => { if (!active) return; if (mute.checked) { controller.stopSpeaking(); status.textContent = 'Read-aloud muted.'; } update(); });
    const controls = element('div', undefined, 'actions'); controls.append(start, stop, cancel);
    const audioControls = element('div', undefined, 'actions'); audioControls.append(read, stopRead);
    const trip = ctx.getState().trips.find(item => item.id === ctx.getState().activeTripId);
    panel.append(disclosure, consentLabel, status, controls, element('p', trip ? `Selected synthetic trip: ${trip.origin} → ${trip.destination}` : 'No synthetic trip selected.'), field, reviewLabel, run, response, muteLabel, audioControls);
    if (!support.synthesis) panel.append(element('p', 'Read-aloud is unavailable in this browser. Replies remain readable text.'));
    grid.append(panel); update();
    function suspend() { if (active) { cancelDraft(); controller.stopSpeaking(); consent.checked = false; update(); } }
    const visibility = () => { if (doc.hidden) suspend(); };
    doc?.addEventListener('visibilitychange', visibility);
    env.addEventListener?.('pagehide', suspend);
    return () => {
      active = false;
      controller.cancel(); controller.stopSpeaking();
      doc?.removeEventListener('visibilitychange', visibility);
      env.removeEventListener?.('pagehide', suspend);
      draft.value = ''; reply = ''; response.textContent = ''; consent.checked = reviewed.checked = false;
    };
  },
};
