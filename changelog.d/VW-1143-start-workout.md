---
section: Added
---

- At `VMCP_DASHBOARD_CONTROL=workout`, `POST /api/control/start-workout` opens a session on each connected unit for the workout planned today, and links it to the plan. It never switches a motor on: your own reps open each set. No page has a button for it yet (VW-1143).
