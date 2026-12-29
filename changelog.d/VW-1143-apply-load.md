---
section: Added
---

- At `VMCP_DASHBOARD_CONTROL=load`, `POST /api/control/apply-offered-load` sets the planned load on each unit, and `POST /api/control/step-load` moves it by 5 lb, up to 10 lb over the plan on each unit. Neither switches the load on. Each is refused unless every unit reads unloaded, is in Weight Training and reports no chains or eccentric, and it counts as done only when every unit reports the new setting. No page has a button for either yet (VW-1143).
