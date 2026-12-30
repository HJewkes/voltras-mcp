---
section: Added
---

- `/api/snapshot` carries `workoutOffer`: the planned workout that "Start workout" would open, with its name, exercise count and set count. It is `null` when there is nothing to start, and below `VMCP_DASHBOARD_CONTROL=workout` (VW-1143).
