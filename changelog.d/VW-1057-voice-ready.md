---
section: Fixed
---

- `server.health` now reports `voiceReady.model: true` as soon as the speech model has downloaded, instead of only after a restart. A false value now reads as "not downloaded yet, `system.listen_start` fetches it" rather than "speech will not transcribe" (VW-1057).
