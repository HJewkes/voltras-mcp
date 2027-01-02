---
section: Fixed
---

- The captures check no longer sits for up to 20 minutes when a package mirror stalls. Its system
  package step stops after two minutes and tries again, up to three times (VW-1187).
