# How the prototype works

The browser starts in `app/index.html`. The shell in `app/app.mjs` mounts the selected view and clears listeners when you leave. The trip, facilities, manual clocks and document views share state through `state.mjs`. Local browser storage is tied to the origin. Switching ports or moving from localhost to 127.0.0.1 creates a separate storage context.

## Voice and location

The foreground controller in `live-session.mjs` uses browser speech recognition. A phrase match opens a 15-second follow-up window. The GPS controller in `live-location.mjs` owns watch cleanup. Sessions are limited to ten minutes. Device permissions, background behavior and recognition support vary. Use synthetic trip data even with live location enabled.

## Optional provider experiment

Skip this section for the default demo. A connected turn can send location or route endpoints to TomTom and reply text to OpenAI for speech. Browser speech services are separate. Requests may incur charges. Check current provider availability, terms and billing controls before use.

On a private Unix checkout owned by a non-root user, review `connected/setup.py` and `connected/providers.py`. The original experiment assumes a dedicated no-card TomTom project, a separate capped OpenAI test project and a seven-day test window. If those conditions cannot be met, keep the demo local.

```sh
python3 -B connected/setup.py
python3 -B connected/server.py --status
python3 -B connected/server.py
```

The interactive setup stores plaintext keys and counters in ignored files under `.automation/connected-service/`. The service listens on http://127.0.0.1:8081/. Keep it on loopback. Serve only the app directory for static demos. Never expose the checkout or credentials through a public server.

The client checks /api/status before sending a consented request to /api/turn. The server checks the origin, session token and local usage ledger. The experiment tracks 150 mapping calls and a nominal $10 voice allowance. Local accounting cannot enforce a provider-side spending cap. Unexpected voice billing can block additional calls. Review provider usage before continuing and retain the ledger.

## Development history

The automation directory contains original development tools for an earlier server and uses historical paths, deadlines and team settings. It is separate from the application. Some tools can launch additional processes or change a checkout. No launcher is needed for demos, tests or contributions. This source release omits private run state, internal reports, provider credentials, previous Git history and four original test files held for credential review. New offline tests cover selected backend behavior.
