---
section: Changed
---

- A weight you plan on a shared bar is now stored as both cables together, and as one unit's setting on one unit or two separate handles. While no setup card says how two units are joined, it is stored as not known. `plan.exercise.create`, `plan.exercise.list_for_template`, `plan.next_workout` and `plan.suggest_progression` read it back as `plannedLoad`, with what each unit is set to. 145 on a shared bar reads as 72 each (VW-1176).
- Where a planned weight is not clear, `plannedLoad` gives no load and says what to ask. That covers older and imported rows on a shared bar, a setup card that changed since the plan was written, and a card that cannot be read (VW-1176).
- Rewriting an imported plan row through `plan.exercise.create` keeps its link to the import. It used to lose it (VW-1176).
- The `pt-session` skill reads each unit's setting from `plannedLoad` instead of halving the plan number, and still confirms it with the lifter first (VW-1176).
