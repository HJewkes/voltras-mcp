---
section: Added
---

- `set.start` adds `stall_release_note` when the setup card says both units share one bar but the exercise is not a catalog bar lift (`vts-*`). The automatic stall release knows bar lifts only by their catalog id, so such a set has none; the note says so and names the ids to relabel to. It only informs: nothing is refused and the release paths are unchanged (VW-1106).
