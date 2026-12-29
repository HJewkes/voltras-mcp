---
section: Changed
---

- `plan.warmup_ramp` takes `plannedExerciseId` and works out one unit's setting from the plan row, so 80 planned on a shared bar gives the rungs of 40 on each unit. If the planned load is not clear it gives no rungs and says what to ask (VW-1176).
- On a shared bar, `plan.warmup_ramp` now refuses a bare `workingWeightLbs` unless `workingWeightIs` says `each_unit` or `bar_total`. Other lifts take a bare number as before (VW-1176).
- The `pt-session` skill passes the plan row to the ramp. One of its flows still told the coach to halve the planned number (VW-1176).
