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
import { createLiveLocation, createWakeSession, liveReply } from './live-session.mjs';
import { resolveLiveCommand, mapLocationURL, mapRouteURL } from './live-commands.mjs';
import { availableVoices } from './speech-voices.mjs';
import { createSpeechController } from './voice.mjs';
import { formatMiles } from './distance.mjs';
import { connectedRequest, createConnectedClient, playConnectedAudio } from './connected.mjs';
import { claimAudio, releaseAudio } from './audio-focus.mjs';

export default {
  sections: ['assistant'],
  render(ctx) {
    const { element, card, grid } = ctx;
    const doc = grid.ownerDocument;
    const env = doc?.defaultView || {};
    let active = true;
    let locating = false;
    let listening = false;
    let connectedController = null;
    const connected = createConnectedClient(env);
    const panel = card('Live location & Hey Malik', 'Enable while safely stopped. Keep this Assistant screen visible. Each device session lasts up to 10 minutes; leaving this view or hiding the app stops it.', 'Optional · Foreground');
    panel.classList?.add('span-all');
    const geoDisclosure = element('p', 'Location comes from this device’s browser location service, which may use GPS, Wi-Fi or other signals. Coordinates and accuracy stay in this view’s memory and are cleared on stop. They are not saved or exported. With connected processing enabled, a location or route question sends the required position to TomTom. Starting location alone makes no mapping request.', 'notice-inline');
    geoDisclosure.id = 'live-location-disclosure';
    const geoStatus = element('p', 'Live location is off.');
    geoStatus.id = 'live-location-status'; geoStatus.setAttribute('role', 'status');
    const details = element('p'); details.id = 'live-location-details';
    const speechDisclosure = element('p', 'While enabled, your microphone listens for “Hey Malik”. After activation or a reply, you have 15 seconds to ask a follow-up without repeating the phrase. Browser speech may send ALL captured audio, including speech before the phrase, to an external service. This is phrase matching, not an offline wake-word engine. Optional spoken replies may also use a browser service. No audio or transcripts are saved by RoutePilot. Use synthetic trip data. Background and locked-screen listening are unavailable.', 'notice-inline');
    speechDisclosure.id = 'live-voice-disclosure';
    const consentLabel = element('label', undefined, 'confirmation');
    const consent = element('input'); consent.type = 'checkbox'; consent.id = 'live-voice-consent';
    consent.setAttribute('aria-describedby', speechDisclosure.id);
    consentLabel.append(consent, element('span', 'I consent to this foreground listening session and possible external speech processing.'));
    const readLabel = element('label', undefined, 'confirmation');
    const read = element('input'); read.type = 'checkbox'; read.id = 'live-read-aloud';
    readLabel.append(read, element('span', 'Speak replies aloud (microphone pauses during replies).'));
    const voiceStatus = element('p', 'Hey Malik is off.'); voiceStatus.id = 'live-voice-status'; voiceStatus.setAttribute('role', 'status');
    const response = element('p', 'Try “Hey Malik, show my trip” or “Hey Malik, where am I”.');
    response.id = 'live-reply'; response.setAttribute('role', 'status'); response.style.whiteSpace = 'pre-wrap';
    const heard = element('p', ''); heard.id = 'live-heard';
    const voiceLabel = element('label', 'Browser voice'); voiceLabel.htmlFor = 'live-browser-voice';
    const voiceChoice = element('select'); voiceChoice.id = 'live-browser-voice';
    const voiceNote = element('p', 'Browser voices apply when connected mode is off. Enable the OpenAI and TomTom option below for the natural voice and in-app mileage test.', 'muted');
    const connectedPanel = element('section');
    const connectedTitle = element('h3', 'Natural voice & driving distances');
    const connectedDisclosure = element('p', 'Connected mode sends requested locations to TomTom and the answer text to OpenAI for AI-generated speech. Browser speech recognition may separately process microphone audio. Keys stay on your private server. Questions, positions and generated audio are not saved by RoutePilot. The initial test has a $10 limit.');
    connectedDisclosure.id = 'connected-disclosure';
    const connectedLabel = element('label', undefined, 'confirmation');
    const connectedConsent = element('input'); connectedConsent.type = 'checkbox'; connectedConsent.id = 'connected-consent'; connectedConsent.setAttribute('aria-describedby', connectedDisclosure.id);
    connectedLabel.append(connectedConsent, element('span', 'Use OpenAI voice and TomTom lookups for this session. I consent to this processing.'));
    const naturalLabel = element('label', 'OpenAI voice'); naturalLabel.htmlFor = 'connected-voice';
    const naturalVoice = element('select'); naturalVoice.id = 'connected-voice';
    for (const name of ['cedar', 'marin', 'ash', 'verse']) { const option = element('option', name[0].toUpperCase() + name.slice(1)); option.value = name; naturalVoice.append(option); }
    naturalVoice.value = 'cedar';
    const modeLabel = element('label', 'Distance estimate type'); modeLabel.htmlFor = 'connected-mode';
    const mode = element('select'); mode.id = 'connected-mode';
    for (const [value, title] of [['', 'Choose a route type'], ['car', 'General driving estimate — car routing'], ['truck', 'Truck estimate — enter actual profile below']]) { const option = element('option', title); option.value = value; mode.append(option); }
    mode.value = '';
    const routeConfirmLabel = element('label', undefined, 'confirmation');
    const routeConfirm = element('input'); routeConfirm.type = 'checkbox'; routeConfirm.id = 'connected-route-confirm';
    routeConfirmLabel.append(routeConfirm, element('span', 'I reviewed this route type. General car estimates do not account for truck restrictions. For truck mode, the dimensions and weights below are actual values.'));
    const truckPanel = element('details'); truckPanel.append(element('summary', 'Truck profile — required only for truck estimates'));
    const truckInputs = {};
    for (const [name, title] of [['heightFeet', 'Overall height (feet)'], ['widthFeet', 'Overall width (feet)'], ['lengthFeet', 'Combined tractor and trailer length (feet)'], ['weightPounds', 'Actual combined loaded weight (pounds)'], ['axleWeightPounds', 'Maximum actual weight on one axle (pounds)'], ['axles', 'Total axle count']]) {
      const label = element('label', title); label.htmlFor = `connected-${name}`;
      const input = element('input'); input.type = 'number'; input.min = '0'; input.step = name === 'axles' ? '1' : 'any'; input.id = label.htmlFor;
      truckInputs[name] = input; truckPanel.append(label, input);
    }
    const nonHazardLabel = element('label', undefined, 'confirmation'); const nonHazard = element('input'); nonHazard.type = 'checkbox'; nonHazard.id = 'connected-nonhazard';
    nonHazardLabel.append(nonHazard, element('span', 'This test load is non-hazardous.')); truckPanel.append(nonHazardLabel);
    const connectedStatus = element('p', 'Connected server not checked.'); connectedStatus.id = 'connected-status'; connectedStatus.setAttribute('role', 'status');
    const questionLabel = element('label', 'Ask by text'); questionLabel.htmlFor = 'connected-question';
    const question = element('input'); question.type = 'text'; question.maxLength = 1000; question.id = 'connected-question'; question.placeholder = 'How far am I from Duluth, Georgia?';
    function refreshVoices() {
      if (!active) return;
      const previous = voiceChoice.value;
      const options = availableVoices(env);
      voiceChoice.textContent = '';
      const automatic = element('option', 'Browser default'); automatic.value = ''; voiceChoice.append(automatic);
      for (const value of options) {
        const option = element('option', `${value.name} — ${value.lang}${value.localService ? ' · on device' : ' · browser service'}`);
        option.value = value.voiceURI; voiceChoice.append(option);
      }
      voiceChoice.value = options.some(value => value.voiceURI === previous) ? previous : '';
    }
    refreshVoices();
    env.speechSynthesis?.addEventListener?.('voiceschanged', refreshVoices);
    const routePanel = element('section');
    const routeTitle = element('h3', 'Look up a distance');
    const routeHint = element('p', 'Review these locations before opening Google Maps. Clicking a Maps button sends the displayed locations to Google. Its driving estimate is not a verified truck route. This external Maps tab is separate from the connected TomTom mileage and OpenAI speech above.', 'notice-inline');
    routeHint.id = 'live-route-disclosure';
    const originLabel = element('label', 'Starting location'); originLabel.htmlFor = 'live-route-origin';
    const origin = element('input'); origin.id = 'live-route-origin'; origin.type = 'text'; origin.maxLength = 200; origin.autocomplete = 'off'; origin.placeholder = 'Duluth, Georgia';
    const destinationLabel = element('label', 'Destination'); destinationLabel.htmlFor = 'live-route-destination';
    const destination = element('input'); destination.id = 'live-route-destination'; destination.type = 'text'; destination.maxLength = 200; destination.autocomplete = 'off'; destination.placeholder = 'Los Angeles, California';
    const routeStatus = element('p', 'No route has been requested.'); routeStatus.id = 'live-route-status'; routeStatus.setAttribute('role', 'status');
    function button(label, id, action) {
      const node = element('button', label); node.type = 'button'; node.id = id;
      node.addEventListener('click', () => { if (active && !node.disabled) action(); });
      return node;
    }
    function connectedOptions() {
      return { consent: connectedConsent.checked, speak: read.checked, voice: naturalVoice.value, mode: mode.value, carConfirmed: routeConfirm.checked,
        truck: { ...Object.fromEntries(Object.entries(truckInputs).map(([name, input]) => [name, input.value === '' || input.value === undefined ? null : Number(input.value)])), confirmed: routeConfirm.checked, nonHazardous: nonHazard.checked } };
    }
    function budgetText(data) {
      return `Connected services ready. Test allowance remaining: $${Number(data.remaining_usd).toFixed(2)}. Map requests: ${data.mapping_requests}/${data.mapping_request_limit}.${data.voice_review_required ? ' Voice usage needs review before more paid requests.' : ''}`;
    }
    async function remoteCommand(text, signal) {
      const payload = connectedRequest(ctx.getState(), text, location.snapshot(), connectedOptions());
      const result = await connected.turn(payload, signal);
      if (!active || signal.aborted) throw Error('Request cancelled.');
      if (result.provider === 'TomTom' && result.origin) {
        origin.value = result.origin; destination.value = result.destination;
        routeStatus.textContent = `${result.miles} miles · ${result.driving_minutes} driving minutes · TomTom · ${result.mode} · ${new Date(result.at * 1000).toLocaleTimeString()}`;
      }
      if (result.budget) connectedStatus.textContent = budgetText(result.budget);
      return result;
    }
    function cancelConnected() { connectedController?.abort(); connectedController = null; releaseAudio(env, cancelConnected); }
    async function manualConnected(previewOnly = false) {
      voice.stop(); preview.cancel(); preview.stopSpeaking(); cancelConnected();
      claimAudio(env, cancelConnected);
      const controller = new env.AbortController(); connectedController = controller;
      const timer = env.setTimeout(() => controller.abort(), 110000);
      try {
        if (!connectedConsent.checked) throw Error('Enable connected processing first.');
        connectedStatus.textContent = 'Requesting connected answer…';
        const result = previewOnly ? await connected.turn({ kind: 'preview', consent: true, speak: true, voice: naturalVoice.value }, controller.signal) : await remoteCommand(question.value, controller.signal);
        if (!active || controller.signal.aborted) return;
        response.textContent = result.reply;
        if (result.budget) connectedStatus.textContent = budgetText(result.budget);
        if (result.voice_error) throw Error(result.voice_error);
        await playConnectedAudio(env, result, controller.signal);
      } catch (error) { if (active && !controller.signal.aborted) connectedStatus.textContent = error.message || 'Connected request failed.'; }
      finally { env.clearTimeout(timer); if (connectedController === controller) { connectedController = null; releaseAudio(env, cancelConnected); } }
    }
    const checkConnected = button('Check connection', 'connected-check', async () => {
      cancelConnected(); const controller = new env.AbortController(); connectedController = controller;
      try { const result = await connected.check(controller.signal); if (active && !controller.signal.aborted) connectedStatus.textContent = budgetText(result); }
      catch (error) { if (active && !controller.signal.aborted) connectedStatus.textContent = error.message; }
      finally { if (connectedController === controller) connectedController = null; }
    });
    const previewNatural = button('Preview OpenAI voice', 'connected-preview', () => manualConnected(true));
    const askConnected = button('Ask connected assistant', 'connected-ask', () => manualConnected());
    connectedPanel.append(connectedTitle, connectedDisclosure, connectedLabel, naturalLabel, naturalVoice, previewNatural, modeLabel, mode, routeConfirmLabel, truckPanel, questionLabel, question, askConnected, checkConnected, connectedStatus);
    function update() {
      startGPS.disabled = locating;
      stopGPS.disabled = !locating;
      startVoice.disabled = listening || !consent.checked;
      stopVoice.disabled = !listening;
      mapPosition.disabled = !mapLocationURL(location.snapshot().sample);
      previewVoice.disabled = !consent.checked;
    }
    const location = createLiveLocation(env, value => {
      if (!active) return;
      locating = value.running;
      const sample = value.sample;
      const message = sample ? sample.status === 'stale' ? 'Location stale: sample is over 2 minutes old.' : 'Live device location available.' : value.message;
      if (geoStatus.textContent !== message) geoStatus.textContent = message;
      details.textContent = sample ? `Latitude ${sample.latitude.toFixed(5)}, longitude ${sample.longitude.toFixed(5)}. Reported accuracy: ${formatMiles(sample.accuracy)}, not a guarantee. Updated ${new Date(sample.timestamp).toLocaleTimeString()}; ${Math.floor(sample.ageMs / 1000)} seconds old.` : '';
      update();
    });
    const voice = createWakeSession(env, {
      onCommand(text) {
        const answer = resolveLiveCommand(ctx.getState(), text, location.snapshot());
        if (answer.kind === 'route') {
          origin.value = answer.route?.origin ?? ''; destination.value = answer.route?.destination ?? '';
          routeStatus.textContent = answer.route ? 'Locations filled from your question. Review them before opening Maps.' : 'Enter both locations to prepare a map lookup.';
        }
        return answer.reply;
      },
      onHeard: text => { if (active) heard.textContent = `Heard: ${text}`; },
      onReply: text => { if (active) response.textContent = text; },
      onState: value => { if (active) { listening = value.running; voiceStatus.textContent = value.message; update(); } },
    });
    const startGPS = button('Start live location', 'live-location-start', () => location.start({ consent: true }));
    startGPS.setAttribute('aria-describedby', geoDisclosure.id);
    const stopGPS = button('Stop / clear live location', 'live-location-stop', () => { location.stop(); voice.stop(); cancelConnected(); });
    const startVoice = button('Enable Hey Malik', 'live-voice-start', () => { cancelConnected(); voice.start({ consent: consent.checked, readAloud: read.checked, voiceURI: voiceChoice.value, remote: connectedConsent.checked ? remoteCommand : null }); });
    const stopVoice = button('Stop Hey Malik', 'live-voice-stop', () => voice.stop());
    const preview = createSpeechController(env, { onError: message => { if (active) voiceStatus.textContent = message; } });
    const previewVoice = button('Preview selected voice', 'live-voice-preview', () => {
      if (!consent.checked) return;
      preview.speak('Your trip details are ready. Where would you like to go?', { voiceURI: voiceChoice.value });
    });
    function openMap(url) {
      if (!url) return;
      if (typeof env.open !== 'function') { routeStatus.textContent = 'Opening Maps is unavailable in this browser.'; return; }
      voice.stop(); preview.cancel(); preview.stopSpeaking(); cancelConnected();
      try { env.open(url, '_blank', 'noopener,noreferrer'); }
      catch { routeStatus.textContent = 'Could not open Maps. Check browser popup settings.'; }
    }
    const mapPosition = button('Show my position in Maps', 'live-location-map', () => openMap(mapLocationURL(location.snapshot().sample)));
    mapPosition.setAttribute('aria-describedby', 'live-map-disclosure');
    const mapDisclosure = element('p', 'Show my position in Maps sends your current coordinates to Google only when you click it. The pin has the accuracy reported above; it is not an exact-address guarantee.', 'muted');
    mapDisclosure.id = 'live-map-disclosure';
    const openRoute = button('Open driving distance in Maps', 'live-route-map', () => {
      const url = mapRouteURL(origin.value, destination.value);
      if (!url) { routeStatus.textContent = 'Enter both locations, up to 200 characters each.'; return; }
      routeStatus.textContent = 'Maps requested. Review Google’s selected locations and driving estimate in the new tab.';
      openMap(url);
    });
    openRoute.setAttribute('aria-describedby', routeHint.id);
    const clearRoute = button('Clear route lookup', 'live-route-clear', () => { origin.value = ''; destination.value = ''; routeStatus.textContent = 'Route lookup cleared.'; });
    routePanel.append(routeTitle, routeHint, originLabel, origin, destinationLabel, destination, openRoute, clearRoute, routeStatus);
    const gpsActions = element('div', undefined, 'actions'); gpsActions.append(startGPS, stopGPS, mapPosition);
    const voiceActions = element('div', undefined, 'actions'); voiceActions.append(startVoice, stopVoice);
    const shortcuts = element('div', undefined, 'actions');
    for (const [label, command] of [['Check location status', 'where am i'], ['Read trip summary', 'show my trip']]) {
      shortcuts.append(button(label, `live-shortcut-${shortcuts.children.length}`, () => { response.textContent = liveReply(ctx.getState(), command, location.snapshot()); }));
    }
    const stopAll = () => {
      cancelConnected(); connectedConsent.checked = false; question.value = '';
      location.stop(); voice.stop(); preview.cancel(); preview.stopSpeaking(); consent.checked = false; read.checked = false; response.textContent = 'Device session cleared.'; heard.textContent = ''; origin.value = ''; destination.value = ''; routeStatus.textContent = 'Route lookup cleared.'; update();
    };
    connectedConsent.addEventListener('change', () => { voice.stop('Connected preference changed. Enable Hey Malik again.'); cancelConnected(); });
    naturalVoice.addEventListener('change', () => { voice.stop('OpenAI voice changed. Preview it or enable listening again.'); cancelConnected(); });
    mode.addEventListener('change', () => { routeConfirm.checked = false; voice.stop('Route type changed. Review it before enabling voice again.'); cancelConnected(); });
    consent.addEventListener('change', () => { if (!active) return; if (!consent.checked) { voice.stop(); preview.cancel(); preview.stopSpeaking(); heard.textContent = ''; } update(); });
    read.addEventListener('change', () => { if (active) voice.stop('Spoken-reply preference changed. Enable Hey Malik again to apply it.'); });
    voiceChoice.addEventListener('change', () => { if (active) { voice.stop('Voice changed. Preview it or enable listening again.'); preview.stopSpeaking(); } });
    const visibility = () => { if (active && doc.hidden) stopAll(); };
    const pagehide = () => { if (active) stopAll(); };
    doc?.addEventListener('visibilitychange', visibility);
    env.addEventListener?.('pagehide', pagehide);
    panel.append(geoDisclosure, geoStatus, details, mapDisclosure, gpsActions, connectedPanel, element('h3', 'Say “Hey Malik”'), speechDisclosure, consentLabel, voiceLabel, voiceChoice, voiceNote, previewVoice, readLabel, voiceActions, voiceStatus, heard, response, shortcuts, routePanel, button('Stop all device access', 'live-stop-all', stopAll));
    grid.append(panel);
    update();
    return () => {
      if (!active) return;
      stopAll(); active = false;
      doc?.removeEventListener('visibilitychange', visibility);
      env.removeEventListener?.('pagehide', pagehide);
      env.speechSynthesis?.removeEventListener?.('voiceschanged', refreshVoices);
    };
  },
};
