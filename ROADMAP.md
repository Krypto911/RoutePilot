# Where contributors can help

| Priority | Task | Acceptance check |
| --- | --- | --- |
| First issue | Test keyboard navigation after importing a fictional load | Focus reaches the summary and any validation error is announced |
| First issue | Test narrow screens at 320, 390 and 430 px | Each section is reachable and no page scrolls sideways |
| Voice | Record foreground behavior on iOS Safari and Android Chrome | Document microphone denial, interruption, follow-up expiry and stop behavior without recording audio |
| GPS | Exercise stale or imprecise positions | Mock late callbacks and confirm the interface clears stale coordinates after stop |
| Truck routes | Expand mocked provider responses | Missing vehicle parameters and unsuitable route modes fail visibly without automatic fallback |
| Backend | Extend isolated tests for browser requests | Simulate token expiry and provider downtime with no external requests |

Submit one reproducible case or one fix per pull request. Background listening, certified hours-of-service tracking and production navigation remain outside the current prototype.
