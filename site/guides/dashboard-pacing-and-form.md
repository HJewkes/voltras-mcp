---
diataxis: tutorial
audience: [lifter, coach]
status: available
sources:
  - src/docs/capture-shots.ts
  - scripts/dashboard-plan-drive.mjs
  - src/dashboard/tempo-defaults.ts
  - src/dashboard/spa/panels/fatigue-view.ts
  - src/dashboard/spa/live-page/fatigue-model.ts
  - src/dashboard/spa/live-page/ExerciseHeader.tsx
  - src/dashboard/spa/live-page/RestView.tsx
  - src/dashboard/spa/live-page/live-copy.ts
  - src/dashboard/spa/live-page/LivePage.tsx
  - src/dashboard/spa/live-page/model.ts
  - src/dashboard/spa/live-page/DivergingLiveStage.tsx
  - src/dashboard/spa/live-page/stage-variant.ts
  - src/dashboard/read-models/session-pace.ts
  - src/tools/session-tools.ts
  - src/analytics/rest-defaults.ts
lastVerified: 2026-09-30
sourced: 2026-09-30
---

# Read pacing and form

This tour covers the parts of the live page that are about how you move rather than how tired
you are: the tempo target and its light, the range-of-motion light, the rest stage and its pace
footer, and the left and right readout on a two-Voltra rig. For what each signal measures, read
[Technique signals](/concepts/technique-signals) and
[Pacing each rep](/concepts/fatigue-and-pacing#pacing-each-rep); this page does not repeat them.

Every capture here comes from the real MCP tools running against the mock adapter
(`VOLTRA_ADAPTER=mock`), never a real device (`src/docs/capture-shots.ts`).

## 1. The tempo target

A tempo target is four numbers in seconds: lowering, pause at the bottom, lifting, pause at the
top (`src/dashboard/tempo-defaults.ts`<!-- anchor: export type TempoTuple -->). The dashboard uses the tempo your coach set on the
planned exercise, else the exercise's default, else none
(`src/dashboard/tempo-defaults.ts`<!-- anchor: export function resolveTargetTempo -->). When one applies, it sits in the header under the
prescription, at the end of the set strip (`src/dashboard/spa/live-page/ExerciseHeader.tsx`<!-- anchor: session.tempo && -->).
With none, the header shows no tempo rather than an invented one
(`src/dashboard/spa/live-page/ExerciseHeader.tsx`<!-- anchor: no prescribed tempo -->).

<CaptureCallouts
  shot="live-mid-set"
  :callouts='[
    {"quote": "Cable Chest Press 3 × 8–10 @ 140 lbs", "text": "The prescription in the header. A tempo target, when one applies, sits with it."},
    {"quote": "VL 20% VL 30% 0.70 0.68 0.66 0.63 0.61", "text": "One bar per rep. With a tempo target, each rep is tinted by how far its lifting time sat from the target lifting time."},
    {"quote": "FATIGUE — RPE Good", "text": "The fatigue card. Its three lights sit under this verdict: velocity loss, form and tempo."}
  ]'
/>

The tint compares each rep with the target (`src/dashboard/spa/panels/fatigue-view.ts`<!-- anchor: function tempoDeviationFor -->,
`src/dashboard/spa/panels/fatigue-view.ts`<!-- anchor: per-rep tempo-deviation tint -->). The card also shows the set's own tempo
next to the target (`src/dashboard/spa/panels/fatigue-view.ts`<!-- anchor: targetTempoSeconds -->).

## 2. The tempo and form lights

The fatigue card carries three lights under its verdict: velocity loss, form (range of motion)
and tempo (`src/dashboard/spa/live-page/fatigue-model.ts`<!-- anchor: three dimension lights -->). Each light is ok, warn or
alarm.

- The **tempo light** compares your reps with each other, not with the target. A tint far from
  the target does not by itself change this light.
- The **form light** compares each rep's range of motion with the set's own working range. The
  card draws a line at 75% of that range on its range-of-motion chart
  (`src/dashboard/spa/panels/fatigue-view.ts`<!-- anchor: workingStandard * 0.75 -->).

A form or tempo alarm turns the verdict to form breakdown, even when the bars look fast.
[The fatigue verdict](/concepts/fatigue-and-pacing#the-fatigue-verdict) gives the thresholds.
The [fatigue tour](/guides/dashboard-fatigue) reads the verdict word itself.

## 3. The rest stage and the pace footer

When a set closes, the live page switches to its rest stage.

<CaptureCallouts
  shot="live-rest"
  :callouts='[
    {"quote": "SET VERDICT 5 Reps 140 lbs 12%", "text": "The set you just finished: reps, load and velocity loss."},
    {"quote": "Next: Cable Chest Press, set 2 of 3", "text": "What comes next in the plan, beside the rest ring."},
    {"quote": "VOLUME 5 TONNAGE 700 lbs", "text": "The session so far, in the rail on the left."},
    {"quote": "1/8 sets", "text": "Working sets done out of every set the plan holds."},
    {"quote": "PACE on pace", "text": "Where the session stands against the plan, in the pace footer."}
  ]'
/>

The **rest ring** counts down the rest length for this exercise
(`src/dashboard/spa/live-page/RestCountdown.tsx`<!-- anchor: function RestCountdown -->). In this capture that is the plan's own
rest, 90 seconds for Cable Chest Press (`scripts/dashboard-plan-drive.mjs`<!-- anchor: restSec: 90 -->). When the
plan sets no rest, the ring counts down a default for the exercise's training intent and says
"Default rest" beside it, so a default never reads as your coach's number
(`src/coach-copy/dashboard.ts`, `src/analytics/rest-defaults.ts`<!-- anchor: source: extensionSeconds > 0 ? 'intent_default_extended' : 'intent_default', -->).
With no rest length at all, a clock counts up from the end of the set instead
(`src/dashboard/spa/live-page/RestCountdown.tsx`<!-- anchor: mode="up" -->).
[Rest between sets](/concepts/fatigue-and-pacing#rest-between-sets) explains the defaults.

**+30 s** and **Skip** change this rest on every open screen. +30 s adds time from where the
clock stands, up to 10 extra minutes in one rest, and it still works after a skip. Neither button
touches the Voltra or a timer your agent has started.

The **pace footer** sits at the bottom of the rail. It shows **Left**, the planned sets still
to do, **ETA**, the time the plan projects the session to end, and, once the first set starts,
**Pace**: `on pace`, or how many minutes behind or ahead of the plan you are
(`src/dashboard/spa/live-page/model.ts`<!-- anchor: export function derivePaceMetrics -->). When you are behind or ahead and the plan has
sets left to change, a sentence under the rail suggests sets to trim or add
(`src/dashboard/spa/live-page/LivePage.tsx`<!-- anchor: derivePaceSuggestion(pace -->,
`src/dashboard/read-models/session-pace.ts`<!-- anchor: export function suggestPaceAdjustment -->). The same estimate drives the clock and
pace marker at the top of the rail (`src/dashboard/spa/live-page/LivePage.tsx`<!-- anchor: budgetMs: pace.plannedMinutes -->). Without
an attached plan there is no footer at all, rather than a guessed finish time
(`src/dashboard/spa/live-page/LivePage.tsx`<!-- anchor: Empty with no plan attached -->, `src/dashboard/spa/live-page/model.ts`<!-- anchor: if (pace === null) return [] -->).
The capture does not pin the ETA, because it is wall-clock time.

## 4. Left and right

With two Voltras bound to the `left` and `right` [slots](/reference/slot), the live page switches to
its diverging stage on its own: one velocity chart per side
(`src/dashboard/spa/live-page/stage-variant.ts`<!-- anchor: return boundLimbSides(snapshot).length === LIMB_SIDES.length ? 'live-dual' : 'live'; -->).

<CaptureCallouts
  shot="live-dual-mid-set"
  :callouts='[
    {"quote": "MOCK-VOLTRA-LEFT", "text": "The device bound to the left slot. The right side is labelled the same way."},
    {"quote": "VL 20% VL 30% 0.70 0.68 0.66 0.63 0.61 0.59 VL 20% VL 30% 0.70 0.68 0.66 0.63", "text": "Each side has its own bars and loss lines. Here the left side is six reps in, the right side four."},
    {"quote": "L/R 3% Right leading", "text": "The imbalance: the gap in mean rep speed between the sides, and which side is faster."}
  ]'
/>

The fatigue card stays one card for both sides: its verdict and lights describe you as a whole
(`src/dashboard/spa/live-page/fatigue-model.ts`<!-- anchor: ATHLETE AS A WHOLE -->). Only the velocity story is per side:
each side's bars, its rep-shape curves, and the **L/R** figure
(`src/dashboard/spa/live-page/DivergingLiveStage.tsx`<!-- anchor: WHAT IS PER-LIMB -->,
`src/dashboard/spa/live-page/DivergingLiveStage.tsx`<!-- anchor: {asymmetry.pct.toFixed(0)}% -->). If the
two units were set up differently, the stage shows "L/R held back" and the reason instead,
because the gap would describe the rig rather than you
(`src/dashboard/spa/live-page/DivergingLiveStage.tsx`<!-- anchor: L/R held back -->). A side with no device bound reads
"awaiting" plus that side (`src/dashboard/spa/live-page/DivergingLiveStage.tsx`<!-- anchor: {`awaiting ${missing.join(' + ')} Voltra`} -->). You
see that only with `?variant=live-dual` in the URL, because without it the page leaves the
diverging stage as soon as a side drops (`src/dashboard/spa/live-page/stage-variant.ts`<!-- anchor: ?variant=live-dual -->).
[Left and right](/concepts/technique-signals#left-and-right) covers the measurement, and the
[bilateral guide](/guides/bilateral) covers the setup.

## Session pace

With a workout template attached, the session reports where it stands against the plan. The
dashboard snapshot and `session.get` both carry it as `sessionPace`: a `state` (`ahead`,
`on_pace`, `behind`, or `idle` before your first working set), a signed `slipMinutes` (positive
when behind), and, when there is something to change, a `suggestion` to trim or add sets
(`src/tools/session-tools.ts`<!-- anchor: 'to inspect in full. A session with a workout template attached also carries `sessionPace`: ' + -->).

**Time drives the state, and only time.** The plan gives every set a length: its work plus its
rest. The state compares the clock since the session started with where the plan says you
should be after the working sets you have logged. Rest inside the plan's own rest never counts
against you, and slip within two minutes (or 5% of a long plan) reads as on pace. A streaming
set counts as work in progress, so the state leaves `idle` as soon as the first set starts
(`src/dashboard/read-models/session-pace.ts`<!-- anchor: Rest inside the owed rest is not slip -->).

Volume, load and fatigue do not move the state. A lighter set or a heavier one takes the same
planned slot, and a hard set does not read as slow because it was hard. Those signals answer
other questions, and the fatigue and volume views already answer them. Mixing them in would make
"behind" mean several things at once, and a coach acting on it could not tell whether to
shorten the rest or cut a set.

For a finished session the clock is its end time, not today's. Reading an old session back
gives the final verdict it ran at, not one that keeps growing.

## Next

- [Read the fatigue card](/guides/dashboard-fatigue): the verdict word from Good to Slowing.
- [Live workout tour](/guides/dashboard-tour): the whole live page, stage by stage.
