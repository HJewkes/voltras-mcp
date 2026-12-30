---
section: Added
---

- At `VMCP_DASHBOARD_CONTROL=load`, `/api/snapshot` says when a load was last set on each unit and read back, in `loadConfirmedAt`, and a load command that fails says when it was over, in `endedAt`. With both, a screen can end "Not confirmed" when the coach has set and confirmed a load since. No page shows it yet (VW-1143).
