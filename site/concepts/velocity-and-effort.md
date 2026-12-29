---
title: Velocity and effort
description: What bar speed tells you about how hard a set was, and why the server will not turn it into an RIR or RPE number until it has a curve fitted to you.
diataxis: explanation
audience: [lifter, coach]
status: available
sources:
  - src/analytics/rir-velocity.ts
  - src/state/event-bridge.ts
  - src/tools/rir-velocity-tools.ts
  - src/tools/metrics-tools.ts
  - src/tools/report-tools.ts
  - src/state/velocity-loss-intent.ts
  - src/state/effort-context.ts
  - src/store/rir-velocity-candidates.ts
  - src/store/sqlite-store.ts
  - src/dashboard/spa/live-page/fatigue-state.ts
  - src/dashboard/spa/panels/fatigue-view.ts
  - src/dashboard/read-models/session-summary.ts
  - src/dashboard/spa/planner/SessionSummaryPage.tsx
  - src/config.ts
  - docs/failure-anchor-harvest.md
  - package.json
lastVerified: 2026-09-30
sourced: 2026-09-30
---

# Velocity and effort

This page explains what the speed of your reps says about effort. It also explains why the server
is careful about turning speed into an effort number.

Three terms first.

- **VBT** is velocity-based training: using how fast you move the load to guide training.
- **RIR** is reps in reserve: how many more reps you could have done when you stopped.
- **RPE** is rating of perceived exertion: how hard a set felt.

## What the server measures

The Voltra streams readings of the cable as you move, and the server groups them into reps
(`src/state/event-bridge.ts`<!-- anchor: detect rep cycle -->). The number this server leans on most is
**mean concentric velocity**. That is the average speed of the lifting part of a rep, in metres
per second. The fitted effort curve described below reads this number and no other
(`src/analytics/rir-velocity.ts`<!-- anchor: export function rirModelVelocity -->).

**Velocity loss** is how much slower your reps have become within one set. It is a percentage.
The per-set summary in [`metrics.compute`](/reference/metrics) reports it on mean velocity
(`src/tools/metrics-tools.ts`<!-- anchor: single-set velocity summary -->, `src/tools/metrics-tools.ts`<!-- anchor: PEAK-BASED -->). Some internal readings compare peak speeds instead. Those
give a different percentage for the same set, and both are correct for their own question
(`src/tools/metrics-tools.ts`<!-- anchor: both correct for their own question -->).

## Why slowing down tracks effort

As a set goes on, fatigue builds and each rep gets slower. So a bigger velocity loss usually means
you are closer to failure. The server's failure check, for example, treats a 30% loss as the band
where failure gets close
([failure-anchor-harvest.md](https://github.com/HJewkes/voltras-mcp/blob/main/docs/failure-anchor-harvest.md#the-criterion-version-failure-harvest110)).
The server uses velocity loss in two places.

First, velocity loss is a stop signal during a set. The server treats the stopping point as a
goal choice, not a fixed number. A strength set defaults to a 20% loss, a hypertrophy set to 30%
and a power set to 10% (`src/state/velocity-loss-intent.ts`<!-- anchor: export const VELOCITY_LOSS_DEFAULT_PCT: Readonly<Record<TrainingIntent, number>> = { -->). Research on velocity-loss
thresholds found that loss size barely changed strength gains, while higher loss favoured muscle
growth (`src/state/velocity-loss-intent.ts`<!-- anchor: // stop for a strength set is a badly truncated hypertrophy set. Pareja-Blanco -->). That research used barbell lifts, so the server
treats these defaults as starting points on a cable device, not as fixed facts
(`src/state/velocity-loss-intent.ts`<!-- anchor: POPULATION CAVEAT -->).

Second, velocity is how the server spots a set that already reached failure. That process is
described under [Where the curve comes from](#where-the-curve-comes-from).

## Why a general formula is not enough

It is tempting to convert velocity loss straight into RIR with one formula for everyone. The
server does not trust that. Its own tool description cites a 2023 study that found agreement
between velocity loss and RIR "unacceptable at every load tested" for a general model
(`src/tools/metrics-tools.ts`<!-- anchor: unacceptable at every load tested -->).

What works better is a curve fitted to one lifter on one exercise. A 2024 study found individual
curves predicted a later session within under two reps of error across 70% to 90% of 1RM. General
curves failed at 70%, which is where most working sets sit
(`src/analytics/rir-velocity.ts`<!-- anchor: FAILED at 70% -->, `src/tools/rir-velocity-tools.ts`<!-- anchor: NEVER FALLS BACK TO A GROUP CURVE -->).

So the server keeps one curve per lifter per exercise. It is a straight line: velocity against
reps in reserve (`src/analytics/rir-velocity.ts`<!-- anchor: as a straight line -->).

## Where the curve comes from

[`rir_velocity.fit`](/reference/rir_velocity) builds the curve from your own recorded sets
(`src/tools/rir-velocity-tools.ts`<!-- anchor: const FIT_DESCRIPTION = -->). A set only counts if it meets all of these:

- It was done at a constant load, with no chains, eccentric or damper setting
  (`src/tools/rir-velocity-tools.ts`<!-- anchor: no chains, eccentric or damper -->).
- Its load was between 70% and 90% of your estimated 1RM (`src/analytics/rir-velocity.ts`<!-- anchor: maxRelativeIntensity: 0.9 -->).
- Something says how many reps you had left when it ended (`src/store/rir-velocity-candidates.ts`<!-- anchor: were LEFT when it ended -->).

A fit also needs at least 3 such sets, from at least 2 sessions, giving at least 12 rep points. The
points must span at least 3 reps of RIR, and speed must rise as RIR rises
(`src/analytics/rir-velocity.ts`<!-- anchor: minSessions: 2 -->). If the fit misses a minimum, it deletes any older
curve rather than leave a stale one readable (`src/tools/rir-velocity-tools.ts`<!-- anchor: DELETES any previously stored curve -->).

How does the server know how many reps you had left? Mostly from **failure anchors**. When a set
closes, the server checks whether it already ended in a genuine stall
(`docs/failure-anchor-harvest.md`). The set needs at least four reps. Its last rep must be at or
below 70% of the speed of its fastest rep after the first. The last three reps must slow steadily,
and the last rep's range of motion must be no more than 35% below the set's typical rep
([failure-anchor-harvest.md](https://github.com/HJewkes/voltras-mcp/blob/main/docs/failure-anchor-harvest.md#the-criterion-version-failure-harvest110)).
That last rep is then RIR 0 (`src/store/rir-velocity-candidates.ts`<!-- anchor: rir: 0, source: 'failure' -->).

The server never asks you to train to failure. It only labels sets that stalled anyway. A
cautious lifter may never produce an anchor, and the design accepts that
([failure-anchor-harvest.md](https://github.com/HJewkes/voltras-mcp/blob/main/docs/failure-anchor-harvest.md#harvest-never-prescribe)).
A slow last rep with no steady slowdown before it is labelled an abort, not a failure. Stopping
early because something hurt can look like a stall but gives a falsely fast anchor. That would tell
you that you had reps left when you did not
([failure-anchor-harvest.md](https://github.com/HJewkes/voltras-mcp/blob/main/docs/failure-anchor-harvest.md#why-the-decay-trajectory-is-a-hard-filter)).

## Self-reported RIR

A set can also count if you said how many reps you had left. The curve reader accepts that
self-report, and a measured failure outranks it on the same set
(`src/store/rir-velocity-candidates.ts`<!-- anchor: A measured failure outranks a self-report -->). A self-report anchors the curve less firmly,
because lifters rate the same measured speed differently
(`src/store/rir-velocity-candidates.ts`<!-- anchor: Paulsen et al. -->).

You report it after the set. Tap an answer on the rest screen, or tell your coach, who stores it
with `set.update` as a whole number from 0 to 10. Only a closed working set takes one, and a second
report replaces the first. "4+" means four or more: it is kept with the set, and the curve does not
use it, because the curve needs an exact number.

A reported set shapes the curve behind readouts, at half the weight of a failure set
(`src/analytics/rir-velocity.ts`<!-- anchor: export const REPORTED_POINT_WEIGHT = 0.5; -->). It never makes a curve trusted: the failure sets have to earn
that by themselves. Nothing that acts during a set, such as a live cue or its voice, uses reported sets.

## When the server will state a number

The server is strict here, because an effort number is the claim most easily over-read. It
handles effort in three layers, and each layer behaves differently.

**The analytics compute an estimate.** The per-set RIR reading in
[`metrics.compute`](/reference/metrics) returns a per-rep RIR for any recorded set with reps
(`src/tools/metrics-tools.ts`<!-- anchor: case 'vbt.rir' -->). It always answers, and it says which curve answered. With
no fitted curve it uses a general formula, grades its model confidence low, and carries a caveat
that the reading is not a proximity-to-failure claim (`src/tools/rir-velocity-tools.ts`<!-- anchor: export function estimateRepRir -->,
`src/tools/metrics-tools.ts`<!-- anchor: NOT a proximity-to-failure claim -->). Read that as a rough direction, not a rep count.

[`report.weekly`](/reference/report) includes a final-rep RIR line only when the RIR feature's
baseline gate allows it. The line names its basis, for example "general model, not a
proximity-to-failure read" (`src/tools/report-tools.ts`<!-- anchor: NOT a proximity-to-failure claim -->).

**The velocity target waits for a fitted curve.** [`rir_velocity.target`](/reference/rir_velocity)
turns an RIR prescription into your own velocity target. With no fitted curve it returns no
number. It returns a caveat instead, and says it will not substitute a group curve
(`src/tools/rir-velocity-tools.ts`<!-- anchor: does not substitute a group -->, `src/tools/rir-velocity-tools.ts`<!-- anchor: export async function resolveRirVelocityTarget( -->). With a
curve, it also says whether the answer lies outside the range the curve was fitted over
(`src/tools/rir-velocity-tools.ts`<!-- anchor: 'exercise. Returns `velocityTargetMps` from their fitted curve, plus `withinFittedRange` — ' + -->).

**The dashboard waits for a trusted curve.** A curve is **trusted** only when its error is 1.5
reps or less and it was fitted under the current model version
(`src/analytics/rir-velocity.ts`<!-- anchor: TRUSTED_RIR_ERROR_REPS = 1.5 -->). That limit is tighter than the study's two-rep figure on
purpose (`src/analytics/rir-velocity.ts`<!-- anchor: tighter than Jukic 2024's under-2-rep figure -->). The next section covers what the dashboard shows
until then.

The optional effort cue asks for more. It uses a curve only if it also has a failure anchor,
predicted a held-out set within 1.5 reps, was fitted in the last 42 days, and came from
constant-load sets (`src/analytics/rir-velocity.ts`<!-- anchor: const reason = firstFailedTrustGate(model, now); -->, `src/state/effort-context.ts`<!-- anchor: export function profileToPin -->).
That cue is off by default (`src/config.ts`<!-- anchor: 'VOLTRAS_EFFORT_CUE', 'off' -->).

## What the dashboard shows today

The live fatigue card shows velocity loss against your set's stop threshold
(`src/dashboard/spa/panels/fatigue-view.ts`<!-- anchor: settled.length < 2 ? null : getSetVelocityLossPct({ reps: settled as Rep[] }); -->, `src/dashboard/spa/live-page/fatigue-state.ts`<!-- anchor: velocity_loss_exceeded -->).
It also shows a verdict word: good, slowing, grinding or form breakdown. That verdict comes from
velocity loss, range of motion and tempo, not from an RIR estimate
(`src/dashboard/spa/panels/fatigue-view.ts`<!-- anchor: velocity/ROM/tempo -->, `src/tools/metrics-tools.ts`<!-- anchor: "`fatigue.verdict` (VW-313) (setId) — the same multi-dimension fatigue verdict the SPA's " + -->).

It shows no RPE or RIR number yet. The card has a place for an RPE number, but the dashboard
passes it no value, so it shows a dash. The RPE and RIR values are withheld until a trusted fitted profile reaches the wall (VW-485)
(`src/dashboard/spa/panels/fatigue-view.ts`<!-- anchor: rpe: null -->). This is a deliberate hold, not a missing
calculation: the analytics above already compute an estimate.

The session summary works the same way. It shows each exercise's fatigue verdict and velocity
figures, shows no RPE or RIR figure, and marks the gap "RIR · Calibrating"
(`src/dashboard/read-models/session-summary.ts`<!-- anchor: No RIR or RPE -->,
`src/dashboard/spa/planner/summary/SummaryHeader.tsx`). The verdict's three lights come from
the titan design library the dashboard depends on (`package.json`<!-- anchor: "@titan-design/react-ui" -->).

## Where the maths lives

The velocity summaries and fatigue verdicts come from
[`@voltras/workout-analytics`](https://www.npmjs.com/package/@voltras/workout-analytics), the
published analytics library this server depends on (`package.json`<!-- anchor: "@voltras/workout-analytics" -->). The per-lifter curve, its
trust rules and the failure harvest live in this repo (`src/analytics/rir-velocity.ts`,
`src/store/rir-velocity-candidates.ts`).

For how far to trust each number on this page, see [Calibration and trust](/concepts/calibration-and-trust).
