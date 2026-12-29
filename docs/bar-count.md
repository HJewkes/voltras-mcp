# One count for a bar two units share (VW-1102)

When two units pull one rigid bar or handle, both cables move together, so the set has
one rep count. Each unit still keeps its own count on its own stored row; nothing here
changes either.

## Which count is kept

A pair counts as one bar when both stored rows say `coupling: rigid` (frozen at close,
VW-1097). The count is derived from both rows on every read, so nothing about it is
stored and a reader after a restart sees what the close saw.

| The units                                                                                 | The count                                                     | `basis`                    |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------- | -------------------------- |
| Both count the same                                                                       | That count                                                    | `units_agree`              |
| They differ                                                                               | The lower count                                               | `lower_unit`               |
| They differ, and the extra rep is a full rep on both cables at that moment (within 0.5 s) | The lower count plus those reps, never above the higher count | `extra_rep_on_both_cables` |
| Only one sent a count                                                                     | That count                                                    | `one_unit_count`           |
| Neither sent a count                                                                      | The lower of the server's two counts                          | `server_count`             |

A cable rep is full when it covers at least 80% of that set's median travel. Without
both units' per-rep lists nothing can be checked, so the lower count stands.

## Where it shows

- `set_ended` of the second unit to close: `bar_rep_count` and `bar_unit_counts`
  (`8/9`, left unit first, `-` for a unit that sent none) in meta, and `bar_count` in
  the body. `rep_count` stays that unit's own count. The first unit to close cannot know
  the bar count yet.
- `set.end` (second unit) and `set.get` (either unit): `bar_count`.
- `report.session_results`: one line for the bar, total first: `80 lb x 8 (2 × 40 lb)`, with the note and any
  kept notes after it.
- The wall: the set's rep count is the bar's, and the rest recap lists
  `Set 2 · units 8/9, counted 8 (left unit 8, right unit 9)` under the set table.

`bar_count` holds `count`, `basis`, `units_disagree`, `units` (each with `set_id`,
`unit`, `device_id` and `count`, null when that unit sent none), `higher_set_id`, and
`note` when the units disagree. `unit` is where the unit stood, never the lifter's side.

## The disagreement event

`bar_units_disagree` replaces `bilateral_divergence` for a rigid pair, and fires only when
the units' readings differ. It is an instrument note: it never names a lifter's side, an
imbalance or a fault. Two units on their own handles still raise `bilateral_divergence`
as before.

## Notes, and finding gaps later

`set.update {setId, note}` keeps a note with a set. Notes add up; none replaces another.
They are stored as `self_reports` rows of kind `set_note` and read back by `set.get`
(`notes`, from both units' sets on a bar) and the session report. `report.weekly` leaves
them out of the weekly check-in.

`set.bar_disagreements {days, exerciseId}` lists the bar sets whose units disagreed: when,
the count kept, each unit's count, the note and any kept notes. `higher_unit` counts how
often each unit read higher, so a unit that keeps reading high shows.

## What does not read it

Paired release, the voice stop, the stall release and unloading read neither the count
nor the coupling. The count is read after the release was requested, and a failed read
leaves the count out without failing the close.

## History, bests and goals (VW-1106)

History reads a bar as one set at the total of both settings, with the bar's one count:
`history.trend`, `strength.e1rm` and its best, the muscle strength page and new goal
targets. Two unequal settings total their sum. Sets stored before the coupling was recorded
read the same way on a catalog bar lift, unless the setup card says the units are on their
own handles; nothing stored changes. A bar row whose partner row is missing is left out of
the series, never doubled. A rigid set's baseline has no side.

What a unit is set to stays per unit: `progression.get_for_exercise`,
`plan.suggest_progression`, warm-up ramps, relative intensity and load drift read each
unit's own row. Load drift compares that row with the unit's setting from the plan, half of
a planned total; where the plan's number is not clear, it says nothing (VW-1176).

A goal target set before this reads one unit's load. Its own start set decides its scale
(`src/analytics/bar-goal-scale.ts`): one unit's load reads its progress at one unit's load;
a start that fits neither, or whose set is gone or alone, shows as recorded with no verdict.
