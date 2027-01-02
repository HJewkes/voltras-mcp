---
diataxis: how-to
audience: [lifter, coach]
status: available
sources:
  - src/tools/slot-tools.ts
  - src/tools/device-tools.ts
  - src/state/bilateral-cascade.ts
  - src/state/mode-revert-guard.ts
  - src/tools/__tests__/bilateral-cascade.test.ts
  - docs/push-events.md
  - src/dashboard/spa/live-page/stage-variant.ts
  - docs/screenshot-harness.md
  - scripts/dashboard-mock-drive.mjs
  - scripts/mock-two-slot-preload.mjs
  - src/tools/isometric-tools.ts
  - src/tools/coaching-content.ts
  - src/tools/progression-tools.ts
  - src/analytics/setup-comparability.ts
  - README.md
lastVerified: 2026-09-30
sourced: 2026-09-30
---

# Bilateral work

A bilateral rig is two Voltras, one per side, tracked as independent
[slots](/reference/slot): `left` and `right`, instead of the single `primary` slot a
one-device session uses (`src/tools/device-tools.ts`<!-- anchor: default: 'primary' -->). Everything downstream — telemetry, sets,
push events, the dashboard — keys off which slot a rep came from, so the two sides never
get mixed into one stream.

This assumes the [first-session guide](/start/first-session) already; a bilateral
session is the same `session.*`/`set.*` lifecycle running twice, once per slot.

## Connecting and identifying two units

[`device.connect`](/reference/device) binds a device to a slot the same way it does for
one unit — call it twice, once with `slot: 'left'` and once with `slot: 'right'`
(`src/tools/device-tools.ts`<!-- anchor: which slot the device binds to -->).

Two Voltras look identical on the table, so [`slot.identify`](/reference/slot) exists to
answer "which one is which": it briefly switches the named slot's device into Damper mode
— the screen visibly changes — then reverts it to whatever mode it was in
(`src/tools/slot-tools.ts`<!-- anchor: Default hold: 3 s -->). The default hold is 3 seconds. Watch which physical unit's display changes and you
know which slot it's bound to.

Once you've confirmed a side, [`slot.bind`](/reference/slot) persists the deviceId ↔
`left`/`right` mapping to `~/.voltras/slot-bindings.json`
(`VMCP_SLOT_BINDINGS_PATH`, `src/tools/slot-tools.ts`<!-- anchor: 'same deviceId. Storage: ~/.voltras/slot-bindings.json.'; -->, `src/config.ts`<!-- anchor: env.VMCP_SLOT_BINDINGS_PATH -->), so a later
`device.connect {slot: 'auto'}` against the same device routes it to the same side
without repeating the identify ritual. [`slot.bindings_list`](/reference/slot) shows what's
persisted, and [`slot.unbind`](/reference/slot) removes an entry. [`slot.swap`](/reference/slot)
swaps the two connected slots' bindings in place with no BLE traffic at all
(`src/tools/device-tools.ts`<!-- anchor: 'slot.swap' -->).

## Setting both units at once: `bilateral.cascade`

[`bilateral.cascade`](/reference/bilateral) applies mode, weight, eccentric overload and
chains across one or more bound slots in a single call. It's a full-settings contract, not
a partial patch: every call must supply all four fields, or the tool rejects it with
`INVALID_INPUT` naming what's missing — a partial cascade would leave the omitted settings
at their prior firmware value, which is exactly the kind of stale state this tool exists to
avoid (`src/tools/device-tools.ts`<!-- anchor: Full-settings contract -->).

### Why the mode write goes first

Within a slot, the mode setter no longer races the other three. It used to: all four
setters fired concurrently, and on 2026-09-07 that produced a real failure on hardware —
requesting Isokinetic mode across two bound slots left one unit in Weight Training and the
other in Idle, twice, while calling `device.set_mode` alone stuck every time. The weight,
eccentric and chains writes racing the mode change were making the firmware fall back
(`src/state/bilateral-cascade.ts`<!-- anchor: the MODE write is never part of the fan-out -->, `src/tools/device-tools.ts`<!-- anchor: a partial cascade would leave the unset settings -->, VW-162).

The fix: when the requested mode differs from what the device currently echoes, the mode
write goes out alone first, and the cascade waits for the device's mode echo before firing
weight/eccentric/chains on that slot. Each `results[i]` reports how that wait resolved in
its `modeEcho` field:

- `confirmed` — the device echoed the new mode; `echoedAfterMs` says how long that took.
- `skipped` — the device was already in the requested mode, so there was nothing to wait
  for.
- `timeout` — the echo didn't arrive in time. The slot's other setters are **not** issued;
  re-issue `device.set_mode` for that slot and check `device.get_state` before retrying
  (`src/tools/device-tools.ts`<!-- anchor: the mode write goes FIRST and alone -->).

The wait is bounded by `MODE_REVERT_WINDOW_MS` — 2000ms — the same window the mode-revert
guard itself uses to keep evaluating divergence, so a longer wait would report a
confirmation the safety guard no longer stands behind
(`src/state/mode-revert-guard.ts`<!-- anchor: MODE_REVERT_WINDOW_MS = 2000 -->, `src/state/bilateral-cascade.ts`<!-- anchor: modeEchoTimeoutMs?: number; -->).

**Where this stands:** the reordering is merged and covered by tests, including one that
exercises the echo wait directly (`src/tools/__tests__/bilateral-cascade.test.ts`<!-- anchor: VW-162: waits on the slot mode-revert guard -->,
`VW-162: waits on the slot mode-revert guard and reports the echo`). No re-run against two
physical units is recorded in this repository: the original failure that motivated the fix
was a hardware observation, and the fix itself is confirmed in tests, not on a bench.

Slots still run concurrently with each other, so a failure or a timeout on one slot doesn't
block the other. With `abortOnFirstFailure: true`, setters within a slot run sequentially
instead, and the first rejection anywhere stops every setter not yet issued
(`src/tools/device-tools.ts`<!-- anchor: On `timeout` the slot FAILS -->, `src/state/bilateral-cascade.ts`<!-- anchor: abortOnFirstFailure: true -->).

## Unloading a shared bar: `bilateral.unload`

When both units pull on one rigid bar, one side loaded and the other slack is worse than
either both loaded or both released. [`bilateral.unload`](/reference/bilateral) sends every
unload write at once, before reading any of them back, and returns one verdict per side,
with any side not confirmed first and a `warning` to read to the lifter
(`src/tools/bar-unload.ts`<!-- anchor: export async function unloadBar( -->). A side
that fails or is offline never holds up the other.

[`device.unload`](/reference/device) on one slot does the same for both units, and so do the
stall release and the end of a set. The lift's setup decides, not when each side was first
seen (`src/state/release-reach.ts`<!-- anchor: export function releasePartners -->). A bar lift
always releases both. So does a lift whose setup does not say how the units are joined. One
unit is released alone only when the setup card says each unit has its own handle or the lift
uses one unit, or when each unit was given a different lifter name in this workout. Even then,
sets that started within 5 seconds of each other release together. This is confirmed in tests, not yet on a bench.

## Starting a guided load on a shared bar: `bilateral.start_guided_load`

Two single-slot guided loads start seconds apart. [`bilateral.start_guided_load`](/reference/bilateral)
prepares both units, sends both triggers at once, and watches both until each reports
`active` (`src/tools/bilateral-guided-load.ts`<!-- anchor: export async function startPairedGuidedLoad( -->).
If a trigger fails, a side stops without engaging, or one side engages and the other has
not within the skew limit, both are unloaded together, their flows are ended, and the
result says why. The skew limit is timed from the first side's engagement, not from the
trigger, because engagement waits for the lifter's pull and the unit's own countdown
(`src/state/pair-engagement.ts`<!-- anchor: export const PAIR_ENGAGE_SKEW_MS -->). A side
whose release was not confirmed reads `unknown` until the device reports it released.

Each side of a called-off start also carries `flow_end`. `sent` means the command that ends
the guided load went out, not that the unit confirmed it. `failed` means the unit may still
engage on its own, even after a confirmed release: that side comes first, reads `unknown`,
and the `warning` says so. Keep hands off the bar once it is racked, use the unit's own
controls, then call `bilateral.unload`. The side reads `unloaded` again only once an unload
has ended the guided load and the device has reported the release
(`src/tools/pair-call-off.ts`<!-- anchor: export async function callOffPair( -->).

## Reading per-slot events

Most push events carry a `slot` meta key: `primary` for a single-device flow, `left` /
`right` when two units are connected, so a coaching surface can filter on it to keep the
two rep streams apart. Every event also carries an `at` meta key — an ISO-8601 UTC
timestamp of when the server emitted the push
(`docs/push-events.md`<!-- anchor: `at` meta key -->). A handful of events never carry `slot` at all (global things
like `timer_complete`). `bilateral_divergence` carries `slot` for the side whose close
fired it, plus `partner_slot_id` for the other side. On a bar both units share, a
count gap raises `bar_units_disagree` instead, a note about the units rather than the
lifter — see
[the full breakdown](https://github.com/HJewkes/voltras-mcp/blob/main/docs/push-events.md)
if you're filtering programmatically.

If a cascade stops partway because another client took the write lease, the
`lease_lost` event names both the tool and the slot it stopped on
(`docs/push-events.md`<!-- anchor: `meta` carries `event_type: lease_lost` and `tool` -->).

## Watching it on the dashboard

The live page picks its stage from state: the diverging two-column stage renders only when
**both** limb slots — `left` and `right` — are bound. One bound limb, or none, falls back
to the single stage, because an ordinary one-device session running on `primary` would
otherwise draw an empty second column
(`src/dashboard/spa/live-page/stage-variant.ts`<!-- anchor: THE RULE: the diverging stage needs BOTH limb slots bound -->). `?variant=live-dual` (or
`?variant=live`) on the dashboard URL pins one or the other for testing
(`src/dashboard/spa/panels/LivePagePanel.tsx`<!-- anchor: `?variant=` survives as a manual stage pin -->). See the ["Two Voltras, one dashboard"](/guides/dashboard-tour#two-voltras-one-dashboard)
capture in the walkthrough for what the diverging stage actually looks like mid-set.

Two units sharing one rigid bar are one lift, so they take the single stage instead
(`src/dashboard/spa/bar-lane.ts`<!-- anchor: export function sharedBarUnits( -->). The lane plots each rep at the mean of the
two units' speeds, the count is the one the lane draws, and the load reads as the two
cables' total, with their sum in small text under it (`40 + 40 lbs · cables only, bar weight
not measured`). Once the bar has been weighed, the load is the estimate on the bar instead
(`≈ 94`, over `on the bar · 40 + 40 lbs cables + 14 bar`). The header, the rest recap's rows and
the session rail all show that same load. A
"Units agree" chip replaces the left/right callout and turns amber when the units disagree
on speed or cable travel over three reps
(`src/dashboard/spa/bar-lane.ts`<!-- anchor: export function barChip( -->). If either unit stops
reporting, the chip and the load both say to treat the bar as loaded: the wall never falls
back to the reporting unit's lighter number. A finished set whose partner never reported its
setting reads the same way in the rest recap: a dash, and treat the bar as loaded.

Here it is moving. The right side starts late and finishes short, so the gap between the
two columns opens while the set is still running, and each side closes on its own reps
before the page falls through to rest. Recorded headlessly from two synthetic devices
through the real tool pipeline — no hardware, and the asymmetry is scripted rather than
lifted from anyone's training.

<video controls preload="metadata" width="100%" src="/captures/clips/dual-divergence.mp4" title="Two Voltras on the left and right slots diverging through a set, then falling through to rest."></video>

The narration is synthetic speech, generated from a script in this repository. Edit
[`dual-divergence.narration.txt`](https://github.com/HJewkes/voltras-mcp/blob/main/site/guides/dual-divergence.narration.txt)
and re-run `npm run docs:captures` to change what it says
([`docs/screenshot-harness.md`](https://github.com/HJewkes/voltras-mcp/blob/main/docs/screenshot-harness.md)).

## No hardware, or only one device: the dual mock path

`node scripts/dashboard-mock-drive.mjs --dual` drives two slots through the real MCP tool
pipeline with no hardware at all. Stock mock mode only advertises one synthetic device, so
`--dual` boots the server with `scripts/mock-two-slot-preload.mjs` imported, which makes the
mock's scan return two devices and gives each dialled slot its own independent telemetry
generator — real rep isolation, not one stream mirrored into two slots
(`scripts/mock-two-slot-preload.mjs`<!-- anchor: advertise TWO Voltras -->, `scripts/dashboard-mock-drive.mjs`<!-- anchor: scripts/mock-two-slot-preload.mjs`, which makes -->).

Asymmetry is the point of the driver, so it takes flags to make the two sides diverge on
purpose rather than mirror each other:

- `--reps=left:N,right:N` — per-slot target reps for each set (default 5 each)
- `--lag=right:ms` — that slot starts each set N ms late
- `--stall=right@N` / `--stall-ms=ms` — freeze that slot's telemetry mid-set on set N

(`scripts/dashboard-mock-drive.mjs`<!-- anchor: stall duration; <=0 stalls for the REST OF THE RUN -->)

A run against an isolated database and a non-default dashboard port, with the right side
aiming for fewer reps and starting late. `--hold=0` ends the run when the workout does;
without it the server stays up until you stop it (`scripts/dashboard-mock-drive.mjs`<!-- anchor: const HOLD -->):

```
VMCP_DB_PATH=/tmp/vmcp-dual-verbatim.sqlite node scripts/dashboard-mock-drive.mjs --dual \
  --reps=left:6,right:4 --lag=right:2500 --port=7793 --control-port=7792 --hold=0

[drive] MCP initialized; waiting for handlers + dashboard bind…
[drive] dashboard at http://127.0.0.1:7793/app  (open it now)
[drive] slot left ← mock-voltra-left (mock telemetry streaming)
[drive] slot right ← mock-voltra-right (mock telemetry streaming)
[drive] load set: 100 lb, WeightTraining (left)
[drive] load set: 100 lb, WeightTraining (right)
[drive] sessions started | rev=1 reps left=— right=—
[drive] set 1 left: started (target 6 reps)
[drive] set 1 right: started (target 4 reps)
[drive] set 1 right: ended at 4 reps
[drive] set 1 left: ended at 6 reps
[drive] set 1 done    | rev=73 reps left=— right=4
[drive] set 1: left=6 right=4
[drive] set 2 left: started (target 6 reps)
[drive] set 2 right: started (target 4 reps)
[drive] set 2 right: ended at 6 reps
[drive] set 2 left: ended at 6 reps
[drive] set 2 done    | rev=110 reps left=— right=4
[drive] set 2: left=6 right=6
[drive] set 3 left: started (target 6 reps)
[drive] set 3 right: started (target 4 reps)
[drive] set 3 right: ended at 6 reps
[drive] set 3 left: ended at 6 reps
[drive] set 3 done    | rev=146 reps left=— right=4
[drive] set 3: left=6 right=6
[drive] sessions ended  | rev=147 reps left=— right=—
[drive] dual workout complete: 3 sets × 2 slots through the real pipeline
```

This is the run's complete, unedited output — nothing trimmed. Both slots connected, ran
independent sets, and closed independently; the `set N: left=… right=…` lines are each
slot's own rep count, which is the evidence the two rep streams stayed apart rather than
mirroring each other. The counts vary from run to run: the mock streams reps continuously,
so a side can pass its target before its `set.end` lands, as the right side did in sets 2
and 3. `--pinned` makes each set exactly its `--reps` target
(`scripts/dashboard-mock-drive.mjs`<!-- anchor: each set is EXACTLY its -->). Open the dashboard URL the driver prints while the
run is going.

## What a detected asymmetry does not license

Two statements hold across every tool in this server, and neither is a style preference.

**No corrective unilateral work is prescribed from an asymmetry.** Not by
`coaching.explain`, not by `plan.suggest_progression`, not by
`isometric.measure_imbalance`. The intervention literature does not support it: meta-analysed
against bilateral training, unilateral training was clearly better for unilateral jump
(ES 0.89, 95% CI 0.52-1.26) and worse for bilateral strength (ES -0.43, CI -0.71 to -0.14),
while unilateral strength, bilateral jump, sprint and change of direction were all
non-significant (Liao et al., _Biology of Sport_ 2022; `src/tools/coaching-content.ts`<!-- anchor: DO NOT PRESCRIBE CORRECTIVE UNILATERAL WORK -->). Unilateral work is goal-specific —
prescribe it when single-limb capacity is the goal. The evidence that any method reduces
asymmetry at all is thin: a seven-week bilateral back-squat block moved isometric peak-force
asymmetry only in the subgroup that started weaker, and several combined and flywheel
programmes improved performance while leaving asymmetry untouched (Bishop et al. 2023). The
authors' own recommendation for a detected asymmetry is consistent strength training over
time, and an athlete showing only natural between-session fluctuation in limb dominance may
need no intervention at all.

**A load derived from an isometric maximum is a heuristic.** `isometric.measure_max` and
`isometric.measure_imbalance` both return an inferred working weight at 70% of the mean
peak force of the best two trials, rounded to 5 lb, and both label it as a heuristic in the
result itself, not only in the description (`src/tools/isometric-tools.ts`<!-- anchor: 'of the best 2 of N valid trials by peakForceLbs, and drives the 70%', -->,
`src/tools/isometric-tools.ts`<!-- anchor: const INFERRED_WORKING_WEIGHT_BASIS = -->). No study validates a cable-device isometric maximum
as a predictor of dynamic cable loads, and no `plan.*` or `progression.*` path consumes one.
Joint angle dominates what an isometric maximum predicts: an isometric squat predicted the
full squat at r 0.864 at 90 degrees of knee flexion but only r 0.597 at 120 degrees (Lum et
al., _Sports_ 2020), so the figure means something only when the hold was held at the angle
where the exercise peaks.

There is **no published re-test cadence** for asymmetry, and this server invents none. The
defensible rule is a decision rule, not an interval: test often enough to judge whether limb
dominance is consistent across sessions.

## What to read next

- The [dashboard walkthrough](/guides/dashboard-tour) for the diverging stage rendered live.
- [The isometric guide](/guides/isometric) for `isometric.measure_imbalance`, which runs
  the same left/right slot pairing to compare force between sides.
- The [`bilateral.*`](/reference/bilateral), [`slot.*`](/reference/slot) and
  [`device.*`](/reference/device) references for full schemas.

## Setup geometry gates the asymmetry verdict

Two units at the same commanded weight are not two units at the same joint demand. A
cable's resistance torque is the force times the perpendicular distance from the line of
the cable to the joint, and that line moves when the anchor moves — so the resistance
moment arm, and with it the shape of the load through the range, is a property of where
the cable is attached rather than of the number on the device. Keogh, Lake & Swinton
(2013, _Journal of Fitness Research_ 2(2):39-48) work the example: a cable lateral raise
peaks its moment arm near full adduction and _decreases_ through the concentric, while the
dumbbell version peaks at 90 degrees. Same load, different torque curve.

The consequence for a two-unit rig is blunt: left and right anchored at different heights
will manufacture a left/right difference that has nothing to do with the athlete. So every
left-vs-right comparison here is gated on geometry first.

The signature each side is compared on is its median concentric cable travel over the reps
that count as work — the same observable the setup clustering
([`exercise.confirm_setup`](/reference/exercise)) reads. Two sides more than 1.15x apart
are a geometry mismatch, the same band a single side's sets have to cross before they are
judged a new setup (`src/analytics/setup-comparability.ts`<!-- anchor: The same observable -->, `src/analytics/setup-comparability.ts`<!-- anchor: 1.15 is the top of that band -->).

- On the wall, the `L/R` callout under the diverging stage is replaced by the reason it
  was held back. You get a sentence, not a blank space.
- In [`progression.get_for_exercise`](/reference/progression), `sideSplit` carries
  `setupComparability`, `setupSignatures` (both sides' travel medians) and `setupReason`.
  On `setup_confounded` the per-side set counts and top loads still ship, because those are
  facts about one side each — what is withheld is reading the gap between them as an
  imbalance (`src/tools/progression-tools.ts`<!-- anchor: * `setup_confounded` the load difference is at least partly the rig, so `reason` -->).
- `setup_unverified` means at least one side recorded no measurable travel, so the check
  never ran (`src/analytics/setup-comparability.ts`<!-- anchor: 'setup_unverified', -->).
  That is not a mismatch, and it does not withhold anything.

If the verdict comes back `setup_confounded`, fix the rig rather than the lifter: match
the anchor height and cable-length setting on both units, then re-run the comparison.
