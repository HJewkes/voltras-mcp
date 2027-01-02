# Push events

By default an MCP client learns what happened by calling tools. That's a poor fit for
coaching: the interesting moments (a rep finished, the set hit its target, rest is over)
happen while nobody is asking.

voltras-mcp declares the experimental `claude/channel` capability and pushes structured
events as `notifications/claude/channel`. Each event arrives in the live conversation as a
`<channel ...>{json}</channel>` tag, so the model wakes on it inline.

## Enabling them

Push events require **Claude Code v2.1.80 or later**, launched with a `--channels` entry
naming this server. There are two ways to get one accepted:

```
--channels plugin:voltras-channel@voltras-local        # allowlisted plugin (default)
--dangerously-load-development-channels server:voltras # development fallback
```

`scripts/voltra-pt` passes the first for you, and the second under `VOLTRA_PT_DEV=1`. The
plugin route needs a one-time install plus a machine-wide allowlist entry; both are
covered in [channel-plugin-packaging.md](channel-plugin-packaging.md). A bare
`server:<name>` entry can never be allowlisted, which is why the packaging exists.

**Without an accepted entry the host silently drops the events** — there is no error; the
rest of the MCP just keeps working over polling.

To check delivery end to end: call `debug.push_test_channel`, read the `nonce` off the
`<channel>` tag that arrives, and echo it back with `debug.confirm_channel`.
`server.health` then reports `channelsLastConfirmedAt`, and `matchedProbe: true` proves
channels are live.

## Payload shape

Scalars go on `meta` (rendered as XML attributes, so they're cheap to filter on);
structured detail goes in `content` as a JSON object whose first key is always `summary` —
a human-readable line, so the model knows what happened without parsing the rest.

Every event carries an `at` meta key: an ISO-8601 UTC timestamp of when the server
emitted the push, distinct from any event-specific `started_at` / `ended_at` a payload
already carries.

Most events also carry a `slot` meta key naming which slot fired it: `primary` for
single-device flows, `left` / `right` when two units are connected. Coaching surfaces
filter on `slot` to keep parallel rep streams apart. Some of those get `slot` injected by
`channels.forSlot(slotId).publish(...)`; others (`voice_command_applied`
when one unit changed, `deterministic_stop_triggered`,
`deterministic_stop_unavailable` when exactly one slot was evaluated) have it embedded
directly in the event's own payload instead — either way a consumer just reads `slot`.

The following events reach a consumer with no `slot` key at all — never a fabricated
`primary` filler, because a wrong slot would route a bilateral consumer to the wrong arm,
which is worse than an absent one:

- `timer_complete` — `timer.start` takes no slot argument and is not tied to any armed
  set, so the timer it fires from is genuinely global.
- `voice_input_failed`, when raised from the listener's own error handler (a mic, VAD, or
  STT failure) — `system.listen_start` runs one mic per process, not per slot, so there
  is no slot to attribute the error to. The same event type published from a safety-unload
  failure DOES carry `slot` (the slot that failed to unload); the two are distinguished by
  `error_code`, not by event type alone.
- `voice_input` — the general conversational-utterance event never resolves a slot; it
  isn't about a specific device.
- `voice_command_rejected` — a refused change is about the lift, which may use two units. Its
  `reason` says why.
- `voltras_available` — fires while scanning, before any device is bound to a slot.
- `debug.push_test_channel`'s probe — a diagnostic round-trip that echoes back exactly
  the caller's own `meta` plus a `nonce`; it gets `at`, but never a synthesized `slot`.
- `isometric_result` — a bilateral assessment is ONE answer about TWO slots, so either
  slot stamped on the envelope would misattribute the other. Each side names its own slot
  inside the payload's `sides` array instead. The single-sided `isometric.measure_max`
  form publishes the same way, so the event has one shape rather than two.
- `coach_line` — a spoken line is addressed to the person, not to a device. Even a cue
  triggered by one slot's set is heard by the whole room.
- `ui_action` — a tap on the dashboard comes from a person, not from a unit.

Four events also carry `slot_id`, and all four carry `slot` too. Filter on `slot`;
`slot_id` repeats it:

- `bilateral_divergence` — `slot` and `slot_id` name the side whose close fired the
  event; `partner_slot_id` names the other side. Two units on their own handles only:
  a pair whose units share one bar raises `bar_units_disagree` instead.
- `bar_units_disagree` — `slot` and `slot_id` name the unit whose close completed the
  bar set. See [bar-count.md](bar-count.md).
- `weight_implied_mismatch` — `slot` and `slot_id` name the one slot involved.
- `setting_coerced` — `slot` and `slot_id` name the slot whose setting was coerced.

## Events

| Event                            | Fires when                                                                                                                                                                                      | Force-closes the set?  |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| `rep_finalized`                  | A rep boundary closes the prior rep, or the set closes and publishes its final rep. See [the timing quirk](#the-rep_finalized-timing-quirk).                                                    | —                      |
| `set_started`                    | `set.start` succeeds, or the server auto-arms on the lifter's own reps (`auto_armed: true`).                                                                                                    | —                      |
| `set_updated`                    | `set.start` upgraded an auto-armed set in place (`upgraded: true`). See [auto-armed sets](#auto-armed-sets).                                                                                    | —                      |
| `set_ended`                      | `set.end` succeeds. Carries one row per rep and the VBT summary. See [push detail](#push-detail).                                                                                               | —                      |
| `connection_changed`             | Any connection-state transition. Disconnects include active-set context.                                                                                                                        | —                      |
| `timer_complete`                 | A `timer.start` duration elapses.                                                                                                                                                               | —                      |
| `set_target_reached`             | A `rep_count_reached` trigger matches. `rep_count_source` says whose count: `device` or `server`.                                                                                               | No — advisory cue only |
| `velocity_loss_exceeded`         | A `velocity_loss_exceeded` trigger matches. See [the baseline](#which-reps-set-the-velocity-baseline).                                                                                          | No — advisory cue only |
| `velocity_loss_watch_suppressed` | At set start, a registered `velocity_loss_exceeded` trigger will never fire because the set's movement class makes the signal invalid. See [the movement-class gate](#the-movement-class-gate). | —                      |
| `idle_timeout`                   | The set's `inactivityTimeoutMs` watchdog fires — no rep activity for the configured window.                                                                                                     | Yes — always           |
| `rest_status`                    | Passive rest-period ticks, only when `VMCP_REST_TIMER=on` auto-arms the cycle at a natural set close.                                                                                           | —                      |
| `idle_rep_reclaimed`             | An auto-armed set adopted reps a previous idle report already counted. See [auto-armed sets](#auto-armed-sets).                                                                                 | —                      |
| `stall_released`                 | The server released a lifter stuck under a bar-lift set with no agent turn. See [the stall release](#the-stall-release).                                                                        | —                      |
| `voice_command_applied`          | The voice fast-path already changed the weight locally. See [the voice fast-path](#the-voice-fast-path).                                                                                        | —                      |
| `voice_command_rejected`         | A spoken weight command was recognized but not applied; rides alongside a `voice_input`.                                                                                                        | —                      |
| `isometric_phase`                | An isometric hold moves between phases. See [isometric hold phases](#isometric-hold-phases).                                                                                                    | —                      |
| `isometric_result`               | An isometric assessment finished computing its answer. See [the isometric result](#the-isometric-result).                                                                                       | —                      |
| `lease_lost`                     | A multi-step device write stopped partway because another client took the lease. See [below](#lease_lost).                                                                                      | —                      |
| `coach_line`                     | A coaching line was spoken aloud, by `system.speak` or by a deterministic cue. See [the coach line](#the-coach-line).                                                                           | —                      |
| `return_window_set`              | A set the server did not start (auto-arm, guided load) opened in Isokinetic or Isometric inside a return window. Recorded as usual; the coach is told once.                                     | —                      |
| `ui_action`                      | A change was saved, or a control tap ran, on any dashboard screen. See [dashboard changes](#dashboard-changes).                                                                                 | —                      |

This table covers the events a coaching flow is built around; it is not guaranteed
exhaustive. The authoritative inventory is `src/tools/__tests__/channel-publish-sites.test.ts`,
which names every channel publish site under `src/` and why it does or does not carry `slot`.

## Push detail

`VMCP_PUSH_DETAIL` sets how much of `rep_finalized`, `set_ended`, `set_target_reached` and
`velocity_loss_exceeded` reaches the client.
Spoken cues and the dashboard read the full payloads either way: the setting applies
only at the client's own channel.

With `compact` (the default):

- `rep_finalized` keeps every `meta` attribute, and its content is the `summary` line plus
  the rep's `peak_force` (the live signal on an isokinetic set, where speed is fixed). The
  rest of the `rep` block and the `set_context` block are left out.
- `set_ended` replaces the `reps` array with a `rep_table`: a `columns` list and one row
  per rep, in this order: `rep`, `conc_peak_mps`, `conc_mean_mps`, `ecc_peak_mps`,
  `rom_m`, `tempo_ratio`. The `set` block drops `set_id` and `session_id` (both are on
  `meta`), the deprecated `training_mode` alias and the always-null `active_mode`. Every
  other block (`vbt_summary`, `rep_count_disagreement`, `load_drift`, `device_summary`,
  `device_set_summary`) is unchanged.
- `set_target_reached` and `velocity_loss_exceeded` keep `summary` and `trigger`. Their
  `set_so_far` block replaces the `reps` array with `rep_count` and `last_rep` (the rep
  that fired the trigger, in the per-rep shape `full` uses), keeps `vbt_summary`, and
  drops `set_id`, `session_id` and `training_mode` from its `set` block.

`full` sends every payload exactly as it is built, with every per-rep field. Use it
for bench work. `set.get` returns a per-rep table in either mode, and the raw samples
with `include: 'samples'`.

## The `device_set_summary` block on `set_ended`

When the device closes the set itself, `set_ended` carries a `device_set_summary`
block holding the firmware's own numbers for the set, alongside everything the
server derived from telemetry:

```jsonc
{
  "device_set_summary": {
    "rep_count": 7, // the raw frame count, verbatim; meta.device_rep_count is reconciled
    "total_pull_moving_time_ms": 5730, // the whole set's pull moving time, not a per-rep figure
    "target_weight_tenths": 200,
    "schema_version": 1,
    "peak_force_lbs": 88.6,
    "peak_power_raw": 412,
  },
}
```

`peak_force_lbs` and `peak_power_raw` are present only when the frame carried them,
and both are cross-checks rather than replacements for the analytics pipeline's own
peaks:

- `peak_force_lbs` is corroborated across nine archived capture sessions but is not
  vendor-confirmed.
- `peak_power_raw` has **unverified units**. It scales with rep speed the way power
  should, but its magnitude has never been checked against an instrumented
  reference, so it may be watts, centiwatts or another scaling. Treat it as a
  relative quantity and do not present it to the lifter as watts.

Both are persisted on the stored set as `firmwarePeakForceLbs` and
`firmwarePeakPower`, so `set.get` and `session.get` return them too.

`rep_count` here is the raw count off the device's end-of-set summary and is one of
the counts compared in [`rep_count_disagreement`](#the-rep_count_disagreement-block-on-set_ended)
below. It is not persisted anywhere, so it appears on `set_ended` and nowhere else.

## The `rep_count_disagreement` block on `set_ended`

One set can produce several rep counts that do not agree. A real bench set read 12
live, 13 in the derived `reps` array, 14 as the device's own total, and 12 on the
device's end-of-set summary. `set_ended` carries a `rep_count_disagreement` block
whenever two of the counts it knows about differ:

```jsonc
{
  "rep_count_disagreement": {
    "counts": [
      { "source": "analytics_reps", "count": 13, "provenance": "reps this server segmented ..." },
      { "source": "device_total", "count": 14, "provenance": "the device's own running rep ..." },
      {
        "source": "device_set_summary",
        "count": 12,
        "provenance": "the count on the device's ...",
      },
    ],
    "deltas": [
      { "between": ["analytics_reps", "device_total"], "difference": 1 },
      { "between": ["analytics_reps", "device_set_summary"], "difference": 1 },
      { "between": ["device_total", "device_set_summary"], "difference": 2 },
    ],
    "verdict": null,
  },
}
```

The four sources, and where each number already appears on the payload:

| `source`             | Is                                                              | Also visible as                                |
| -------------------- | --------------------------------------------------------------- | ---------------------------------------------- |
| `analytics_reps`     | Reps this server segmented out of the telemetry stream          | `meta.server_rep_count`, `content.reps.length` |
| `device_total`       | The device's own running rep total, verbatim                    | `meta.device_rep_count`, `meta.rep_count`      |
| `device_rep_list`    | How many reps the device's own per-rep list holds, verbatim     | none                                           |
| `device_set_summary` | The count on the device's end-of-set summary, as it arrived     | `content.device_set_summary.rep_count`         |
| `device_summary`     | The count on the device's end-of-workout summary, as it arrived | `content.device_summary.rep_count`             |

`meta.rep_count` is the device's count when it reported one and this server's count
otherwise (VW-1084). A set closed before the device's end-of-set summary arrived stores
the highest rep number the device reported as its `device_total`.

Read it as a signal, not an error. The device counts reps and this server only
enriches them, so a split means something about the derivation or the capture
differs from what the device saw — that is the finding.

Four rules the block keeps:

- **It never picks a winner.** `verdict` is always `null`. Classifying a gap as small
  or large needs a tolerance and no source here states one, and a one-rep gap is
  exactly the interesting case (VMCP-02.23 / VMCP-02.42 are both a one-rep over-count
  on a cable-engagement rep).
- **An absent count stays absent.** A source that sent nothing is left out of `counts`
  entirely rather than entered as `0`. "No count arrived" and "the device counted zero
  reps" are different claims.
- **Agreeing pairs are not listed.** `deltas` holds only the pairs that differ, and a
  set whose counts all agree carries no block at all rather than a noisy zero report.
- **It is derived, never stored.** Nothing about it is written to the set, so it cannot
  outlive the counts it describes.

`set.get` returns the same report under `repCountDisagreement`, built from the
counts a stored row carries: `analytics_reps`, `device_total` and `device_rep_list`. A missing
or unreadable list is left out, never counted as 0. The two frame counts
are not persisted, so a stored set can never report them.

## Isometric hold phases

A hold is timed by the server but performed by a human, and until VW-154 the
measurement window opened and closed in silence — nothing told the athlete when to pull
or when to release. Every hold now emits four `isometric_phase` events, in order:

| `phase` | Fires                                      | Means            |
| ------- | ------------------------------------------ | ---------------- |
| `ready` | before the frame listener attaches         | get set          |
| `go`    | the instant the capture window opens       | pull now         |
| `hold`  | one second in, when a peak starts counting | hold max         |
| `stop`  | the capture window closed                  | stop and release |

```jsonc
{
  "summary": "Isometric left knee ext, hold 1: pull now.",
  "isometric": {
    "phase": "go",
    "trial": 1, // 1-indexed hold within the run; always 1 for isometric.measure_hold
    "hold_ms": 5000,
    "side": "left", // null unless the caller declared a limb
    "label": "left knee ext", // null unless the caller tagged the hold
  },
}
```

`phase`, `trial` and `hold_ms` also ride on `meta` for filtering, alongside the `slot`
and `at` keys the slot-scoped publisher injects into every event of this kind — no
payload sets those two itself.

All three `isometric.*` tools emit these, because `measure_max` and `measure_imbalance`
run the same single hold N times; `trial` counts the holds within a side, so a
three-trial `measure_max` emits twelve events before warm-up pulls. Each warm-up pull is one
more hold and emits its own four, so a default `measure_max` (two warm-up pulls, three
trials) emits twenty. `measure_imbalance` runs two sides with no warm-up, so three trials
per side emit twenty-four. The events are text on the channel — voicing them
is a cue-surface decision, not something the server does.

## The isometric result

The phase events walk the athlete through a hold; nothing told them what the hold
MEASURED. The tool result goes back to the MCP client only, so a lifter standing at the
rig learned their own asymmetry from a spoken cue the model chose to give, or not at all.
`isometric_result` (VW-264) carries the finished numbers onto the same push surface the
phases already ride, once per assessment, after the result is computed.

```jsonc
{
  "summary": "isometric.measure_imbalance: Asymmetry 16.2% exceeds this athlete's own intra-limb CV of 4.1% on the same test.",
  "isometric_result": {
    "tool": "isometric.measure_imbalance",
    "sides": [
      { "side": "left", "slot": "left", "peakForceLbs": 180.4 },
      { "side": "right", "slot": "right", "peakForceLbs": 151.2 },
    ],
    "asymmetryPct": 16.2,
    "verdict": "meaningful",
    "reason": "Asymmetry 16.2% exceeds this athlete's own intra-limb CV of 4.1% on the same test.",
    "comparability": "comparable", // the setup gate's answer; null for measure_max
    "setupReason": "both sides' confirmed setups agree on cable travel",
    "occurredAt": 1757740000000,
  },
}
```

`meta` carries `event_type: isometric_result` and `tool`, plus `verdict` and
`comparability` when each has a value, and the usual `at`. It carries no `slot` — see
the [slot-exception list](#events) above for why.

`verdict` has three values, and the third one is the absence of the other two:

| `verdict`    | Means                                                                              |
| ------------ | ---------------------------------------------------------------------------------- |
| `meaningful` | The between-limb percentage exceeds this athlete's own intra-limb CV on this test. |
| `flagged`    | A difference was measured, but it sits inside that CV. Shown, not concluded from.  |
| `null`       | No verdict at all. See below.                                                      |

There is no fixed asymmetry threshold behind any of this: the comparison is always
against the athlete's own trial-to-trial spread on the same test, which is the whole
point of `isometric.measure_imbalance`'s report and is unchanged by this event.

A `null` verdict is three different silences, and the `reason` says which: a side
produced fewer than 2 valid trials so there is no mean to compare, the run was
single-sided (`isometric.measure_max`, whose `sides` has one entry and whose
`asymmetryPct` is always `null`), or the setup-geometry gate withheld it. Only the last
carries `comparability: setup_confounded`; the wall renders that one as a withheld
verdict naming `setupReason`, never as "no difference found".

`comparability` is the same `setupComparability` the `isometric.measure_imbalance` tool
result reports (VW-284) — `comparable`, `setup_confounded` or `setup_unverified` — and is
`null` only on the single-sided `isometric.measure_max`, which has no two setups to
compare. `setup_unverified` does NOT withhold: the gate could not run, which is a
different claim from a mismatch, so the verdict rides unchanged and `setupReason` says
what went unchecked. `setupReason` is the gate's bare wording, without the
"Verdict withheld:" prefix the tool result's `interpretation` carries, so a surface can
frame it however it frames things.

`peakForceLbs` is the mean of that side's best two valid trials, in pounds, or `null`
under two valid trials. Forces and percentages are rounded to one decimal place.

## The coach line

A spoken line is heard once, from across the room, over whatever else is playing. Nothing
recorded that it happened, so a cue the lifter missed was simply gone. `coach_line`
(VW-289) publishes each line as it starts playing, and the wall dashboard captions the
latest one on the rest stage for a fixed dwell.

```jsonc
{
  "summary": "spoken (speak): two reps to go",
  "coach_line": {
    "text": "two reps to go", // exactly what was said
    "source": "speak", // `speak`, or the cue category that fired
    "occurredAt": 1757740000000, // the caption's dwell clock
  },
}
```

`meta` carries `event_type: coach_line` and `line_source` (the same value as `source`),
plus the usual `at`. It carries no `slot` — see the [slot-exception list](#events) above.

`system.speak` and the cue emitter both reach this through the one internal `speak()` they
share, so one utterance is one event however it was triggered. `source` distinguishes
them: `speak` means the model chose to say it, and any other value is the cue category
that fired (`set_intro`, `target_hit`, `slowdown`, `set_complete`). Cues are off by
default (`VMCP_CUES`), so `speak` is the common case.

Nothing is published for a line that never played: off macOS `system.speak` fails with
`TTS_NOT_SUPPORTED` before this point, and a missing `say` binary fails the same way.
Empty text is also dropped, since it makes no sound.

## Dashboard changes

A tap on the dashboard writes to the store without a tool call, so the coach would not know
about it. `ui_action` (VW-1129) says so, once per saved change:

```jsonc
// meta: event_type: ui_action, action: rest.extend, surface: phone,
//       session_id: 00000042-…, rest_remaining_s: 110
{ "summary": "Rest extended by 30 s from the phone; 110 s of rest left" }
```

- `action` names the write: an allowlisted dashboard action, a plan-builder edit,
  `rest.extend`, `rest.skip`, or a [control tap](#control-taps).
- `surface` is the label the screen sent: `phone` or `wall`. `wall` covers every other
  screen, an iPad or a browser on the Mac included, so the summary says "the dashboard".
- `session_id` is there only when a session was open.
- `rest_remaining_s` is on the two rest actions: the seconds left on the ring after the tap.
- `confirmed` is on control taps only.

The event never carries a submitted value. A bodyweight tap says a bodyweight was logged,
not the number; read it with the matching tool if you need it. Nothing is published for a
replayed tap, a refused one, a failed save, a dry run, or the same tool called over MCP, and no
spoken cue follows from it. It carries no `slot` — see the
[slot-exception list](#events) above.

### Control taps

With `VMCP_DASHBOARD_CONTROL` on, a screen can also act on the units (VW-1143). Each command
that ran sends one `ui_action`, after it has finished: `control.release_load`,
`control.connect`, `control.start_workout`, `control.end_workout`, `control.next_exercise`,
`control.apply_offered_load` or `control.step_load`. `confirmed` says how
it ended:

```jsonc
// meta: event_type: ui_action, action: control.start_workout, surface: phone,
//       session_id: 00000042-…, confirmed: true
{ "summary": "Workout started from the phone" }

// meta: event_type: ui_action, action: control.release_load, surface: wall, confirmed: false
{ "summary": "Not confirmed: \"release load\" was tapped from the dashboard, and it may have changed something. No confirmation from: right. Read the current state before you do anything." }
```

- `confirmed: "true"`: it did what the summary says. For a release, every unit confirmed.
- `confirmed: "false"`: it failed partway, or one unit did not confirm. Some of it may have
  happened. Read the current state first.
- `control.apply_offered_load` and `control.step_load` set a number and never switch the load on. The
  event names no load: read each unit. `confirmed: false` means no unit's load is known.
- `control.next_exercise` never changes the load. Each unit still holds the last lift's weight.
- With two units, `session_id` names one of the two sessions.
- No load or other number is ever in the event. Units are named by slot only.
- A refused tap, a tap from a stale screen and a repeat of the same action id send nothing.
  One exception: a repeated release does release again, so it sends an event if that second
  release was not confirmed.

Do not undo the lifter's tap. "Release load" does not replace the unit's own controls.

## The stall release

On a bar lift over the lifter (bench press, squat, overhead press), once rep 1 is back at the
bottom, even if rep 2 never starts, the server watches every frame for a lifter stuck under the
bar: the cable still for 7 s on fresh frames, holding at least half the set load, and short of
lockout by more than a quarter of the range the set's finished reps covered. Any phase counts, so a
bar on the lifter after a failed rep is a stall too. The owner chose the 7 s delay on 2026-12-06.

Before rep 1, a bar that started nearer the top than the bottom and came down at least 20 cm
under load is watched as well, against the range it came down. The delay there is 10 s, because no
rep has shown the range. The 10 s and the 20 cm are our choices, not measured. So a lifter who
rests still at the bottom for 10 s before rep 1, with the cables still pulling, is released: both
units drop the load, the voice says "Released.", and the load has to be put on again. Moving the
bar, or a slack cable, starts the count again. A rep 1 that starts at the bottom is not covered.

When it holds, every unit on the bar is unloaded in the same tick, with no agent turn.
Only then does the server speak one line and publish `stall_released`. A unit that does
not confirm gets a bounded number of further writes; if any still does not confirm,
`released` is `unconfirmed`, the content names each side's outcome, and the spoken line
names the unit's own controls. The event fires once per stall. The set record stays open
and closes as usual, with its reps.

Not covered: rep 1 (no range yet), rows and Romanian deadlifts (the lifter can let go),
and every cable exercise. `set.start` returns a `stall_release` field that says whether the
release is armed for the lift and, if not, why. It is a backstop, not a substitute for the
rack's safety stops.

## The voice fast-path

`system.listen_start` acts on two classes of utterance without a model turn. Safety
phrases (stop, unload, cut the weight, …) unload every connected slot and publish
`deterministic_stop_triggered`. Its `unloaded` is `true` only when the device reported the
release; otherwise it is `unconfirmed` (`release: "unconfirmed"` in the content), and the
spoken ack says to check the cable instead of "weight off". Weight commands change the load
and publish `voice_command_applied`.

Recognized weight cues, wake phrase optional:

- absolute — "set it to 70", "set to 70", "70 pounds", "go to 65", "put it at 55",
  "weight 45", "make it 60", spelled-out numbers ("seventy", "a hundred and ten",
  "one-thirty"). A bare number is a command only at 20 lb and above, so counting reps
  aloud cannot write a weight.
- relative — "up 10", "add five", "bump it 5", "go up ten", "down 10", "drop 5",
  "take off ten", plus "lighter" / "heavier" for the step the dashboard buttons take, 5 lb on
  each unit.
- cancel — "cancel", "never mind", "undo that". One deep, back to the load before the last
  confirmed spoken change, on the same units.
- one side — "left" / "right" names one unit, only on a lift with a handle on each unit.

**How a number is read.** On a shared bar it is the total of both cables, and both units change
together or not at all: "set it to 70" is 35 on each and is spoken back as "70 total, 35 each".
"Add ten" is 5 on each. A number that does not split evenly is refused, with the numbers that
work, and so is a named side. On a lift with separate handles it is the setting of each unit.

**What is refused.** Every spoken change is refused during a set, while a cable may be loaded,
while a release is held, and while a unit has not reported its load. Beyond that, lowering works
anywhere, with no open workout, setup card or plan. A raise takes what a tap on the dashboard's
load buttons takes: an open workout whose exercise has a setup card and a planned weight. It stops
10 lb over the plan on each unit, and holds to the return-from-a-break load and the lifter's own
limit. A change that raises one unit of two is a raise, and so is a "cancel" of a lowering.

With two units and nothing that says how they are used, a number is the setting of each unit, and
one side may be named.

**What the lifter hears.** The new load, only after every unit has reported it, or a short
reason. While a set is open or a unit reads loaded nothing is said, because the mic hears
nothing while the server speaks. The event still arrives.

`voice_command_applied` means **the write already happened and is confirmed**: do not call
`device.set_weight` for it. `weight_lbs` is what each unit is set to, `total_lbs` is both cables
on a shared bar, `slots` names the units, and `previous_lbs` in the body is what each unit had.

`voice_command_rejected` is always published together with the ordinary `voice_input`. Its
`detail` is the sentence the lifter hears. `applied` is `false` when nothing was sent to a unit.
It is `unknown` when a write went out and was not confirmed: nobody should lift until every unit
has been read. Do not make a refused change with `device.set_weight`, which skips these limits.

| Reason                                          | Meaning                                                                       |
| ----------------------------------------------- | ----------------------------------------------------------------------------- |
| `set_open`                                      | A set is open. Change it after the set.                                       |
| `engaged`, `may_be_loaded`                      | A cable may be loaded. A unit with a late release reads so too.               |
| `release_pending`                               | A unit is still releasing its load.                                           |
| `uneven`                                        | The number does not split evenly on a shared bar.                             |
| `side_on_a_bar`, `side_not_used`                | One side was named on a shared bar, or a unit the lift does not use.          |
| `over_tap_ceiling`, `over_load_limit`           | Too far over the planned load, or over the lifter's own limit.                |
| `out_of_range`                                  | A unit takes 5 to 200 lb. Refused, not clamped.                               |
| `no_session`, `units_not_stated`                | A raise, and no workout is open or no setup card says how the units are used. |
| `not_in_plan`, `no_weight` and other plan codes | A raise, and the plan has no weight to measure it from.                       |
| `loads_differ`, `settings_unknown`              | A step from two different loads, or a unit that has not reported.             |
| `nothing_to_undo`                               | No earlier spoken change on this lift to go back from.                        |
| `already_lent`, `command_in_flight`             | Another change is still running; retry in a moment.                           |
| `connecting`                                    | A tap is connecting the units. Retry when that has finished.                  |
| `no_connected_slot`, `no_weight_context`        | No unit is connected, or the fast-path is not wired in this build.            |

Conversation about weight ("how much should I use", "that was seventy pounds last
time", "don't set it to 70") never reaches the fast-path — it routes to `voice_input`
as before.

### While a cue is speaking

`system.speak` and the automatic cue emitter duck the mic for the length of each cue.
Ducked is not deaf: safety phrases are still transcribed and still unload, so a "stop"
shouted over a cue fires the same `deterministic_stop_triggered` it would in silence
(VMCP-05.20). The wake phrase and weight commands are suppressed for that window —
repeat them once the cue ends.

A transcript made mostly of the words being spoken aloud is dropped as the machine hearing
itself, unless it also holds a safety phrase that is not in the spoken text (VW-173). A
safety word that is in the spoken text is dropped. No shipped cue template contains a safety
word. Full design and residual risk: [docs/vmcp-05.20-safety-during-cues.md](vmcp-05.20-safety-during-cues.md).

## The trigger DSL

`set.start({ watch: { notifyOn[], inactivityTimeoutMs } })` registers triggers the server
evaluates itself. As of the F14/F15 rewrite, `notifyOn` triggers (`rep_count_reached`,
`velocity_loss_exceeded`) are **advisory cues only** — they publish their channel event
and the set keeps running; the model voice-coaches the lifter, who finishes the cycle
naturally or asks the model to end the set. `inactivityTimeoutMs` is the one remaining
force-close path: when no rep activity lands for that many milliseconds, the server
finalizes the set itself (`idle_timeout` fires, and `set_ended` carries
`partial_reason: 'inactivity_timeout'`) because the lifter has genuinely walked away and
the slot must be freed.

There is no `stopOn` field — a caller that passes one gets a silent no-op (Zod strips
unknown keys), matching the advisory-only semantics.

- A `notifyOn` match fires only the trigger event; the set is untouched.
- Triggers dedupe per `(type, value)`, so registering the same spec twice fires once.

```jsonc
// Cue at 8 reps, cue at 25% velocity loss, force-close after 30s of inactivity
{
  "watch": {
    "notifyOn": [
      { "type": "rep_count_reached", "value": 8 },
      { "type": "velocity_loss_exceeded", "pct": 25 },
    ],
    "inactivityTimeoutMs": 30000,
  },
}
```

### Where the velocity-loss threshold comes from

A `velocity_loss_exceeded` spec does not have to carry a number. The threshold is keyed
to the training goal, and `set.start` resolves it once, at set start, from the first of
these that is available:

| source        | spec carries | threshold                                              |
| ------------- | ------------ | ------------------------------------------------------ |
| `explicit`    | `pct`        | that number, unchanged                                 |
| `set_intent`  | `intent`     | strength 20%, hypertrophy 30%, power 10%               |
| `plan_intent` | neither      | the planned exercise's `trainingIntent`, same defaults |

With none of the three the call is refused rather than registering a watch that can never
fire. The defaults sit in published bands — strength 10-20%, hypertrophy 25-40%, power 10%
— and `coaching.explain {topic: "live.velocity_loss_threshold"}` returns the bands with
their citations.

The fired event reports which source supplied it, so a consumer can tell a goal-derived
threshold from a number someone typed:

```jsonc
{
  "trigger": {
    "threshold_pct": 30,
    "threshold_source": "set_intent", // explicit | set_intent | plan_intent
    "training_intent": "hypertrophy", // null on a bare explicit pct
  },
}
```

Both ride in `meta` too: `threshold_source` always, `training_intent` only when one is
known. A goal-derived threshold also puts the volume-dial caveat in the event's prose —
velocity loss controls VOLUME and is a poor proximity-to-failure estimate, since reps
completed to a fixed threshold vary by roughly ±5 between sessions. Nothing downstream
should convert a loss figure into a reps-in-reserve claim without that band.

## Auto-armed sets

Reps begin within about a second of a weight change on the unit, while a `set.start`
needs a model turn plus a tool round-trip. So with a session open and no set armed, the
server opens the set itself on the lifter's reps and publishes `set_started` with
`auto_armed: true`.

Such a set carries no watch, no stated purpose, and only whatever exercise the session held.
Call `set.start {setPurpose, watch}` as soon as you see the event: it UPGRADES that set in
place rather than failing with `SET_ALREADY_ACTIVE`. The set keeps its id, start time and
reps, the motor is not re-engaged, and the result is `{setId, upgraded: true, adoptedReps}`.
A `set_updated` event follows, carrying the new purpose and watch state. It works once per
set; a second `set.start` is a request for a new set and is refused as before.

The arm waits for a second rep before it fires. The rope-positioning pull that opens many
sets — a metre of cable, fast, unloaded — looks exactly like a rep, and one rep says
nothing about itself. When the two reps agree both are adopted and nothing is lost; when
they disagree only the later one is, and the pull stays in the idle ledger where
`idle_rep_summary` reports it.

Because the arm waits, a rep it later adopts may already have been reported as idle. Idle
reps are batched into one `idle_rep_summary` every 5s, and a pause longer than that window
between the two reps flushes the first one before the second arrives. When the summary is
still pending the adopted rep quietly leaves the batch and you never hear about it; when it
has already gone out, `idle_rep_reclaimed` follows:

```jsonc
{
  "summary": "1 idle rep already reported as idle now belongs to set 00000042 (auto-armed). Session total idle: 0.",
  "idle_rep_reclaimed": { "count": 1, "set_id": "00000042-…", "slot": "primary" },
  "idle_rep_count": 0,
}
```

Subtract `count` from the idle total you accumulated for this session, or just resynchronize
to `idle_rep_count` (the session-monotonic total after the reclaim). The reps themselves are
not lost — they are the opening reps of `set_id`. In verbose mode
(`session.start {verboseIdleReps: true}`), where each idle rep went out as its own
`idle_rep`, this is the only correction you get.

## Who is lifting (`lifter`)

`set_started` and `set_ended` carry a `lifter` key — in `meta` and in the `set` block —
ONLY when someone other than the owner performed the set. Its absence means the owner, so
a consumer reads "no key" as "the usual person" without a second lookup. On `set_started`
the `set` block always carries the field, `null` for the owner; the `meta` key is omitted
entirely in that case, because `meta` values are strings and `"null"` reads as a name.

The label comes from `session.set_lifter {slot, lifter}` (or `session.start {lifter}`) and
is snapshotted when the set starts, so relabelling mid-set never reattributes reps already
performed. An auto-armed set inherits it too — the reps a guest starts before anyone can
call a tool are still the guest's — and a `set.start {lifter}` on that set rewrites the
label as part of the upgrade.

A labelled set contributes nothing to the owner's baselines, failure anchors, progression
or session history. To relabel a set that already ran under the wrong name, call
`set.update {setId, lifter}`.

## Why a set was performed (`set_purpose`)

`set_started` and `set_updated` carry `set_purpose` in `meta` and in the `set` block:
`working`, `warmup`, `probe` or `technique`, stated by `set.start` and defaulting to
`working`. Only `working` is scored against a planned rep band, so a heavy 3-rep `probe`
never reads as a missed set and never drives a deload.

The older `is_warmup` boolean rides alongside it for one more release — `true` exactly
when `set_purpose` is `warmup`. Read `set_purpose`; a consumer still reading `is_warmup`
keeps working until it is removed.

## Which reps set the velocity baseline

The `velocity_loss_exceeded` baseline is the highest peak concentric velocity among the
set's ELIGIBLE reps. A rep is ineligible when its concentric ROM or its peak velocity sits
far off the median of the other reps in the set — in either direction, so an oversized
positioning pull and a half-rep partial are both excluded. With nothing to compare against
(a one-rep window), nothing is excluded.

`set_ended`'s `vbt_summary` takes `first_rep_v`, `peak_rep_v` and `mean_velocity` from the
same window, and so does `metrics.compute {pipeline: 'vbt.rir'}`, so the trigger, the
summary and the RIR estimate always agree about which reps were work. `last_rep_v` is
always the set's actual final rep: a short or slow last rep is the fatigue signal itself.

### The eccentric-overload lead-in

When the set's eccentric is loaded ABOVE its concentric, the trigger's window also drops
the set's first two reps. Rep 1 is the only rep with no overloaded eccentric before it, so
it is the fastest rep in the set for mechanical reasons rather than freshness; rep 2 is the
first concentric that follows an overloaded eccentric, and that impairment is gone by the
second or third rep. Reading either as fatigue ends the set about a rep early.

Two reps from the head of the set, not "the rep after each overloaded eccentric": the
device carries one set-level eccentric setting and no per-rep record of which eccentrics
were overloaded, so "after each" would exclude every rep but the first. From rep 3 on,
every rep sits in the same mechanical regime and the differences between them are fatigue.

While the set is still inside those reps there is no window, so no threshold can fire.
Every `velocity_loss_exceeded` event says what was left out:

```jsonc
{
  "trigger": {
    "type": "velocity_loss_exceeded",
    "excluded_lead_in_reps": 2, // 0 on a set with no eccentric overload
    "exclusion_reason": "eccentric_overload", // null when nothing was excluded
  },
}
```

Both also ride in `meta` as `excluded_lead_in_reps` (always present) and
`exclusion_reason` (present only when reps were excluded), and the `summary` prose names
the exclusion so a consumer reading only the sentence still learns of it.

This window is the trigger's alone. `set_ended`'s `vbt_summary` still reads every eligible
rep, so on an eccentric-overload set its `peak_rep_v` and `velocity_loss_pct` may be taken
over reps the trigger excluded — the summary describes the set, the trigger drives a
decision.

## The movement-class gate

`set_started` and `velocity_loss_exceeded` both carry a `movement_class` meta key: the
catalog `movementPattern` of the set's exercise (`push`, `pull`, `isolation`, `squat`,
`hinge`, `rotation`), or `unknown` when the set carries no identified exercise. It is
snapshotted at set start alongside `exercise_id` and never re-read mid-set.

On a `pull` set the `velocity_loss_exceeded` trigger does not fire. Peak concentric
velocity does not decay with fatigue on a ballistic pull — a 2026-07-05 cable-row capture
held 1.8-2.4 m/s across 50/80/115 lb with the highest peak on the LAST rep, while the same
lifter's chest press decayed 40% and predicted failure exactly. The figure is invalid there,
not merely noisy, so the set publishes one `velocity_loss_watch_suppressed` event at start
rather than going quiet for its whole duration:

```jsonc
{
  "suppression": {
    "reason": "ballistic_pull",
    "movement_class": "pull",
    "suppressed_thresholds_pct": [25],
    "override": "watch.velocityLoss.force",
  },
}
```

Judge effort on a pull by load, full-ROM failure and RPE. Pass
`watch: { velocityLoss: { force: true } }` at `set.start` to re-enable the trigger for one
set; the configured `pct` still decides when it fires. No threshold changes either way, and
every other movement class — including `unknown` — behaves exactly as before.

The same gate applies to `plan.suggest_progression`: a pull session never triggers the 25%
velocity-loss hold, and its `gates.effort` reads `unknown` rather than a verdict the signal
cannot support.

## The `rep_finalized` timing quirk

`rep_finalized` fires when the _next_ rep begins, not when the current one ends. That's
intrinsic to how the analytics pipeline detects rep boundaries — a rep is only provably
complete once the following one starts.

Consequences:

- The final rep of a set never sees a closing transition, so it is published by the set
  close itself instead — one `rep_finalized` for rep N, immediately before `set_ended` and
  on the same slot. That ordering is guaranteed: a consumer that reads `rep_finalized` up
  to `set_ended` has every rep of the set, including a set that only ever had one rep.
  Both close paths (`set.end` and the device's own end-of-set signal) go through the same
  choke point, so rep N arrives exactly once — reps 1..N-1 come from the boundary
  transition and rep N never does.
  - One exception: an inactivity force-close drops its trailing in-progress rep, and the
    rep left at the end was already published when that dropped rep began. No extra
    `rep_finalized` is emitted there.
  - Rep N carries the same raw per-rep shape as reps 1..N-1. The rep array inside
    `set_ended` is the stored, corrected one, so a rep can differ slightly between the two
    events. Within the per-rep stream every rep is consistent; across the two events it is
    the stored array that is authoritative.
- Treat each `rep_finalized` as _"the user just started a new rep; here are the previous
  one's metrics"_, not as "the user just finished a rep". Cues written the other way land
  one rep late. Rep N is the exception — it arrives at set close, not one rep late.

If you want cues that don't depend on the model reacting to these events at all, see
`VMCP_CUES` in the [environment variable reference](https://hjewkes.github.io/voltras-mcp/reference/environment-variables). Both cue switches are
runtime-togglable via `system.set_cues` and reported by `server.health`.

## `lease_lost`

Exactly one client may drive the device at a time (`system.lease_*`). A tool that writes in
several steps — `bilateral.cascade`, `device.start_guided_load`,
`device.configure_isokinetic`, and the local voice weight fast-path — re-reads the lease
after every await and stops if the device changed hands in the meantime.

The tools that BLOCK rather than step are fenced too (VW-200): `isometric.measure_hold`,
`isometric.measure_max`, `isometric.measure_imbalance` and `timer.wait` wait on a signal the
lease itself drives, so a steal cuts the hold, the protocol rest, or the rest timer short
instead of running it out. An aborted isometric assessment leaves the cable unloaded — the
athlete may be pulling against it — and `timer.wait` frees its singleton, so the next holder
is not answered `BUSY` by a timer belonging to a session that no longer owns the device.
`device.start_guided_load` keeps its fence armed past the tool result for as long as the
SDK's status poll runs, and ends the flow through `device.exit_guided_load` on a trip:

```jsonc
{
  "summary": "bilateral.cascade stopped partway on slot left: another client took the device write-lease. The remaining device writes were NOT issued.",
  "tool": "bilateral.cascade",
  "slot": "left",
}
```

`meta` carries `event_type: lease_lost` and `tool`, plus the usual `slot` and `at`.

The tool call itself fails with the `LEASE_LOST` error code; the voice fast-path has no
tool result, and neither does a guided-load flow already reported as started, so there this
event is the only signal. Settings that landed before the steal
are NOT rolled back — the other client unloaded the device as part of taking it, and a
rollback would be one more write from a session that no longer holds the lease. To carry
on, call `system.lease_acquire` and re-issue the whole call.

`system.lease_status` reports the same epoch as `generation`: two reads with an unchanged
value prove the device never left you in between.
