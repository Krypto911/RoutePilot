# RoutePilot

**Created by [Krypto911](https://github.com/Krypto911)** · [Common Public Attribution License 1.0](LICENSE) · [Contribute](CONTRIBUTING.md)

RoutePilot is a browser prototype for truck drivers planning the next leg of a trip. Load a fictional dry van shipment, organize stops, and see the trip details beside manually entered clocks. The demo runs locally without an account, API key, or build step.

![RoutePilot dashboard with a fictional dry van shipment](docs/dashboard.png)

## Try the demo

Use Python 3.10 or newer. From the project root, run

```sh
python3 -m http.server 8080 --bind 127.0.0.1 --directory app
```

1. Open [the local dashboard](http://127.0.0.1:8080/) and select **Load Demo**.
2. Open **Trip** to inspect the fictional origin and destination. Save a stop under **Nearby Stops** and return to the dashboard.
3. Try **Documents** using [the synthetic JSON load](app/samples/demo-load.json). Review the fields before saving.
4. Stop the server with Control+C. The browser can retain demo data after you close the tab.

[See the phone layout](docs/mobile.png) · [Explore the architecture](docs/ARCHITECTURE.md)

## What works today

| Area | What to expect |
| --- | --- |
| Trip planning | Fictional loads, saved stops and local state import/export |
| Manual clocks | Drive, shift, break and cycle entries. No countdown or compliance calculation |
| Assistant | Local commands, optional browser speech and opt-in foreground location |
| Connected preview | Experimental map lookups and generated speech via a separate local Python service. Live provider behavior remains unverified |

**Use fictional data while safely parked.** RoutePilot cannot verify a route, clearance, parking availability or permission to drive. Keep real dispatch documents and driver information out of the prototype. Speech recognition may send captured audio to a browser provider, including speech before the wake phrase. Leave voice and GPS off for a keyboard-only demo.

## Test locally

Use Node.js 22 or 24 and Python 3.10+ on macOS or Linux. No dependency installation is needed for these suites.

```sh
node --test tests/*.test.mjs
python3 -B -m unittest discover -s connected -p 'test_offline.py'
```

## Help improve RoutePilot

A good first contribution is to reproduce one issue on a phone with synthetic data. Include the browser version, the exact steps and what changed. See [open development tasks](ROADMAP.md), [how to contribute](CONTRIBUTING.md) and [private reporting guidance](SECURITY.md).

## Credit and reuse

RoutePilot was created by **Krypto911**. See [NOTICE](NOTICE) for attribution and [LICENSE](LICENSE) for reuse terms. Exhibit B requires visible creator credit at launch in covered graphical applications, including larger works. Review sections 3, 14 and 15 before distributing or hosting a modified version.
