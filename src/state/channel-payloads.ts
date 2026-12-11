// Builders for the JSON payloads we ship in `claude/channel` event content
// bodies. Centralized here (rather than inline in event-bridge.ts and
// set-tools.ts) so the contract with PT Claude lives in exactly one place
// and is unit-testable without mounting the full bridge or tool wiring.
//
// Why content is JSON.stringify'd: claude/channel delivers events to the
// model as `<channel attr1="...">{content body}</channel>` XML — meta keys
// become attributes (used for fast scanning/filtering), content carries the
// structured detail. We standardize on a JSON-encoded content with a
// leading `summary` field so the model can:
//   1. Read the summary line at-a-glance without parsing,
//   2. Drill into structured `rep` / `set` / `vbt_summary` fields when it
//      needs precise telemetry, and
//   3. Skip a follow-up retrieval call (`set.get` / `metrics.compute`) for
//      the common cases of per-rep nudges and end-of-set scoring.
//
// Meta keys are constrained to `[A-Za-z0-9_]+` per Claude Code docs (hyphens
// are silently dropped on serialization). Values must all be strings —
// helpers `toFixed(N)` or `String(...)` numbers before assignment.

import type { EffortMarker, EffortRep, Rep, SetEffort } from '@voltras/workout-analytics';
import {
  getPhaseMeanVelocity,
  getPhaseRangeOfMotion,
  getPhaseTimeToPeakVelocityMs,
  getPhaseVelocityDropPct,
  getPhaseVelocityEnvelope,
  getRepConcentricImpulse,
  getRepHoldTopMs,
  getRepMeanConcentricPower,
  getRepPeakForce,
  getRepTempoRatio,
} from '@voltras/workout-analytics';

import type { ActiveSet, DeviceSnapshot, IdleRep, PendingDisconnectNotice } from './live-state.js';
import { isTrailingRepIncomplete } from './live-state.js';
import { activeMode } from './active-mode.js';
import { countDeviceRepList, deriveRepCountDisagreement } from './rep-count-disagreement.js';
import type { LoadDriftFlag } from '../analytics/load-drift.js';
import type { MovementClass } from '../exercises/movement-class.js';
import { setPurposeOf } from '../store/set-purpose.js';
import type { StoredSet, StoredRepVbt } from '../store/types.js';
import { normaliseVelocityToMps } from '../store/velocity-units.js';
import type { ResolvedTriggerSpec, ResolvedVelocityLossSpec } from '../schemas/set.js';
import type { PendingCoercionCheck } from './coercion-watch.js';
import { selectEligibleReps, type VelocityLossExclusion } from './rep-eligibility.js';
import type { WeightImpliedResult } from './weight-implied-watch.js';
import type { BilateralDivergence } from './bilateral-reconciler.js';
import { countedReps } from '../store/rep-count.js';

/**
 * Round an m/s velocity to three decimal places for serialization.
 *
 * A ROUNDER, NOT A CONVERSION (VW-160). This was `mmsToMps` until the bridge
 * became the single mm/s→m/s conversion point; every rep reaching a payload
 * builder now already carries WA's documented m/s. Three decimals is the
 * granularity the device's mm/s resolution actually supports, so the wire
 * values are byte-identical to what the old per-site conversion produced.
 */
function roundMps(mps: number): number {
  return Number(mps.toFixed(3));
}

/**
 * Phase movement duration in milliseconds. Workout-analytics's
 * `getPhaseMovementDuration` returns seconds; we want milliseconds in the
 * channel payload so the model doesn't have to divide.
 */
function phaseMovementDurationMs(phase: Rep['concentric']): number {
  // Total span minus hold time, expressed in ms. We compute directly off
  // the same internals `getPhaseDuration` / `getPhaseHoldDuration` use to
  // avoid the seconds-roundtrip.
  if (phase.samples.length === 0) {
    return 0;
  }
  const totalMs = phase.endTime - phase.startTime;
  return Math.max(0, Math.round(totalMs - phase._totalHoldDuration));
}

/**
 * Return ROM in metres when the phase has samples, otherwise null. ROM is
 * the absolute position delta across the phase; we expose it on the rep
 * payload as a single value (concentric ROM is the canonical "lift
 * distance") so the model gets a single ROM number per rep.
 *
 * WA 2.0.0: `getPhaseRangeOfMotion` already returns metres, because
 * `WorkoutSample.position` is now fed in as metres at the bridge
 * (`event-bridge.ts`) — no post-hoc mm→m conversion needed here any more.
 */
function repRangeOfMotion(rep: Rep): number | null {
  if (rep.concentric.samples.length === 0) {
    return null;
  }
  return getPhaseRangeOfMotion(rep.concentric);
}

/**
 * Concentric impulse for a rep in pound-seconds (lb·s).
 *
 * `getRepConcentricImpulse` integrates `WorkoutSample.force` over time. The
 * bridge now builds `WorkoutSample.force` in pounds (the single tenths→lb
 * conversion happens at the frame choke point in `event-bridge.ts`), so the
 * helper's output is already in lb·s and needs no unit correction here. Null
 * when the concentric phase has no samples (matches `repRangeOfMotion`), so
 * the model distinguishes "no data" from a true 0.
 */
function repConcentricImpulseLbS(rep: Rep): number | null {
  if (rep.concentric.samples.length === 0) {
    return null;
  }
  return Number(getRepConcentricImpulse(rep).toFixed(3));
}

/**
 * Mean concentric power for a rep in pound-metres per second (lb·m/s).
 *
 * `getRepMeanConcentricPower` is work / concentric-time, where work is
 * `Σ force × |Δposition|`. Force arrives in pounds (converted once at the
 * bridge) and, as of WA 2.0.0, position arrives in metres (same bridge
 * conversion), so the helper's output is already lb·m/s with no unit
 * correction needed here. Null when the concentric phase has no samples.
 */
function repMeanConcentricPowerLbMps(rep: Rep): number | null {
  if (rep.concentric.samples.length === 0) {
    return null;
  }
  return Number(getRepMeanConcentricPower(rep).toFixed(3));
}

/**
 * Round a fractional percentage to one decimal place. Used for
 * velocity-drop, which workout-analytics returns as 0-100 already.
 */
function pctOneDecimal(pct: number): number {
  return Number(pct.toFixed(1));
}

/**
 * Round the 4-point velocity envelope from workout-analytics to the same
 * m/s precision as `peak_velocity` / `mean_velocity`. Preserves length and
 * order so consumers can read the entries positionally (25/50/75/100% of
 * the phase movement span).
 */
function envelopeMps(env: readonly number[]): [number, number, number, number] {
  return [
    roundMps(env[0] ?? 0),
    roundMps(env[1] ?? 0),
    roundMps(env[2] ?? 0),
    roundMps(env[3] ?? 0),
  ];
}

/**
 * Telemetry-derived per-phase enrichment fields (VMCP-02.29 follow-up).
 * Slotted into `rep.concentric` / `rep.eccentric` alongside the existing
 * peak / mean / duration block.
 *
 * Impulse + mean-power are rep-level (concentric) rather than per-phase, so
 * they live on the rep block (see `repConcentricImpulseLbS` /
 * `repMeanConcentricPowerLbMps`) not here. VMCP-02.46 added them by
 * correcting WA's tenths-of-lbs / mm inflation at the emit boundary instead
 * of rewriting the bridge's `WorkoutSample` passthrough.
 */
interface PhaseEnrichment {
  time_to_peak_velocity_ms: number;
  velocity_drop_pct: number;
  velocity_envelope_mps: [number, number, number, number];
}

function phaseEnrichment(phase: Rep['concentric']): PhaseEnrichment {
  return {
    time_to_peak_velocity_ms: getPhaseTimeToPeakVelocityMs(phase),
    velocity_drop_pct: pctOneDecimal(getPhaseVelocityDropPct(phase)),
    velocity_envelope_mps: envelopeMps(getPhaseVelocityEnvelope(phase)),
  };
}

/**
 * Build the meta + content for a `rep_finalized` channel event. Caller
 * supplies the finalized rep, the still-active set, the device snapshot,
 * and the count of reps already in `set.reps` (which includes the new
 * in-progress rep — the spec's `rep_count_so_far` excludes it).
 *
 * Numbers in `rep` are kept as JS `number` (not pre-rounded strings) so
 * the model can do math directly; meta values that the coach filters on
 * (`peak_concentric_velocity`, `weight_lbs`) are `toFixed`'d / `String()`'d
 * because XML attributes must be strings.
 */
export function buildRepFinalizedPayload(
  finalizedRep: Rep,
  finalizedIndex: number,
  set: ActiveSet,
  device: DeviceSnapshot,
  repsLengthIncludingInProgress: number,
): { meta: Record<string, string>; content: string } {
  const repNumber = finalizedIndex + 1;
  // Velocities are already m/s — the bridge converts once when it builds each
  // `WorkoutSample` (VW-160) — so the payload-field labels (`peak_velocity`,
  // `mean_velocity`, m/s by convention) match the values and this only rounds.
  const concPeak = roundMps(finalizedRep.concentric.peakVelocity);
  const eccPeak = roundMps(finalizedRep.eccentric.peakVelocity);
  const concMean = roundMps(getPhaseMeanVelocity(finalizedRep.concentric));
  const eccMean = roundMps(getPhaseMeanVelocity(finalizedRep.eccentric));

  const meta: Record<string, string> = {
    source: 'voltras',
    event_type: 'rep_finalized',
    set_id: set.setId,
    rep_count: String(repNumber),
  };
  if (concPeak > 0) {
    meta.peak_concentric_velocity = concPeak.toFixed(3);
  }
  if (eccPeak > 0) {
    meta.peak_eccentric_velocity = eccPeak.toFixed(3);
  }
  if (device.weightLbs !== undefined && device.weightLbs > 0) {
    meta.weight_lbs = String(device.weightLbs);
  }

  const summary = buildRepSummary(repNumber, concPeak, device.weightLbs);
  const content = JSON.stringify({
    summary,
    rep: {
      rep_number: repNumber,
      concentric: {
        peak_velocity: concPeak,
        mean_velocity: concMean,
        duration_ms: phaseMovementDurationMs(finalizedRep.concentric),
        ...phaseEnrichment(finalizedRep.concentric),
      },
      eccentric: {
        peak_velocity: eccPeak,
        mean_velocity: eccMean,
        duration_ms: phaseMovementDurationMs(finalizedRep.eccentric),
        ...phaseEnrichment(finalizedRep.eccentric),
      },
      peak_force: getRepPeakForce(finalizedRep),
      rom_m: repRangeOfMotion(finalizedRep),
      impulse_lb_s: repConcentricImpulseLbS(finalizedRep),
      mean_power_lb_mps: repMeanConcentricPowerLbMps(finalizedRep),
      tempo_ratio: Number(getRepTempoRatio(finalizedRep).toFixed(2)),
      hold_top_ms: getRepHoldTopMs(finalizedRep),
    },
    set_context: {
      weight_lbs: device.weightLbs ?? null,
      // VMCP-02.70: `active_mode` keys on the settings-update echo (the single reliable
      // mode signal), so it equals `requested_mode`. `training_mode` is kept as
      // a deprecated alias (= requested) for one release.
      requested_mode: device.trainingMode ?? null,
      active_mode: activeMode(device),
      training_mode: device.trainingMode ?? null,
      // The caller passes the current `set.reps.length`; the in-progress
      // new rep sits at the end of that array, so subtract one.
      rep_count_so_far: Math.max(0, repsLengthIncludingInProgress - 1),
    },
  });
  return { meta, content };
}

function buildRepSummary(repNumber: number, concPeak: number, weightLbs?: number): string {
  const peak = concPeak.toFixed(2);
  if (weightLbs !== undefined && weightLbs > 0) {
    return `Rep ${repNumber}: ${peak} m/s peak conc, ${weightLbs} lbs`;
  }
  return `Rep ${repNumber}: ${peak} m/s peak conc`;
}

/**
 * Compact summary of a previously-completed set for fatigue context on the
 * `set_started` event. Used when the new set begins and the prior set in
 * the same session has been persisted.
 */
export interface PreviousSetSummary {
  set_id: string;
  rep_count: number;
  /**
   * Header weight of the prior set, in pounds. Null when the set carries no
   * recorded weight: schema v6 stopped writing a `0` sentinel for a missing
   * device snapshot, so absence is expressible now — and it is not the same
   * claim as "the prior set was unloaded".
   */
  weight_lbs: number | null;
  /**
   * Mean concentric peak velocity across the prior set's reps, in m/s.
   * Null when none of the reps have any concentric samples (e.g., the
   * prior set was a partial-disconnect with no completed reps).
   */
  mean_concentric_velocity: number | null;
}

/**
 * Aggregate per-rep MEAN concentric velocities and return the simple mean in
 * m/s (VW-484: it averaged per-rep PEAKS under a name that says mean).
 * Returns null when no reps have any concentric movement (would otherwise be
 * 0 — and we want the model to distinguish "we don't know" from "it was a
 * zero set").
 */
export function meanConcentricVelocityOfSet(reps: readonly Rep[]): number | null {
  let total = 0;
  let count = 0;
  for (const rep of reps) {
    if (rep.concentric._movementSampleCount > 0) {
      total += getPhaseMeanVelocity(rep.concentric);
      count += 1;
    }
  }
  if (count === 0) {
    return null;
  }
  return roundMps(total / count);
}

/**
 * Build the previous-set summary from the most recent `StoredSet` in a session.
 *
 * Normalised on the way in (VW-160): `prev` came off disk and may predate the
 * bridge's mm/s→m/s conversion, and `mean_concentric_velocity` is an ABSOLUTE
 * velocity — the one field on this summary a stale scale would corrupt.
 */
export function summarizePreviousSet(prev: StoredSet): PreviousSetSummary {
  const normalised = normaliseVelocityToMps(prev);
  return {
    set_id: prev.id,
    rep_count: prev.reps.length,
    weight_lbs: prev.weightLbs ?? null,
    mean_concentric_velocity: meanConcentricVelocityOfSet(normalised.reps),
  };
}

/**
 * The set's stamped movement class, or `'unknown'` for a set that carries none
 * (unidentified exercise, or a set opened before VMCP-02.63 stamped one).
 */
function movementClassOfSet(set: ActiveSet): MovementClass {
  return set.movementClass ?? 'unknown';
}

/**
 * Build the meta + content for a `set_started` channel event. `ordinal` is
 * 1-indexed (this is set N of the session). `previous` is the most recent
 * persisted set in the session, or null when this is the session's first
 * set.
 *
 * `opts.autoArmed` marks a set the server opened on the lifter's first idle
 * rep rather than one a `set.start` call asked for (VW-164), so a coaching
 * consumer can tell "I armed this" from "the lifter just started".
 */
export function buildSetStartedPayload(
  set: ActiveSet,
  device: DeviceSnapshot,
  ordinal: number,
  previous: PreviousSetSummary | null,
  opts: { autoArmed?: boolean } = {},
): { meta: Record<string, string>; content: string } {
  const autoArmed = opts.autoArmed === true;
  const meta: Record<string, string> = {
    source: 'voltras',
    event_type: 'set_started',
    set_id: set.setId,
    session_id: set.sessionId,
    ...(autoArmed ? { auto_armed: 'true' } : {}),
    // VMCP-02.84. `is_warmup` is the deprecated alias, kept for one release so
    // an existing consumer keeps reading the boolean it already reads.
    set_purpose: setPurposeOf(set),
    is_warmup: String(set.isWarmup === true),
    // VMCP-02.63: the catalog movement class stamped at set start. Always
    // present, `unknown` when the set carries no identified exercise, so a
    // consumer never has to distinguish an absent key from an unclassified set.
    movement_class: movementClassOfSet(set),
    // VW-169: present ONLY when someone other than the owner is lifting, so a
    // consumer can read its absence as "the owner" without a second lookup.
    ...(set.lifter !== undefined ? { lifter: set.lifter } : {}),
  };
  if (device.weightLbs !== undefined && device.weightLbs > 0) {
    meta.weight_lbs = String(device.weightLbs);
  }
  // VMCP-02.70: `active_mode` keys on the settings-update echo (= requested_mode);
  // `training_mode` stays as a deprecated alias (= requested).
  if (device.trainingMode !== undefined) {
    meta.requested_mode = device.trainingMode;
    meta.training_mode = device.trainingMode;
  }
  const activeModeName = activeMode(device);
  if (activeModeName !== null) {
    meta.active_mode = activeModeName;
  }

  const summary = autoArmed
    ? `${buildSetStartedSummary(device, ordinal)} (auto-armed on your first rep)`
    : buildSetStartedSummary(device, ordinal);
  const content = JSON.stringify({
    summary,
    set: {
      set_id: set.setId,
      session_id: set.sessionId,
      weight_lbs: device.weightLbs ?? null,
      requested_mode: device.trainingMode ?? null,
      active_mode: activeModeName,
      training_mode: device.trainingMode ?? null,
      started_at: set.startedAt,
      auto_armed: autoArmed,
      set_purpose: setPurposeOf(set),
      is_warmup: set.isWarmup === true,
      movement_class: movementClassOfSet(set),
      lifter: set.lifter ?? null,
    },
    previous_set_summary: previous,
  });
  return { meta, content };
}

/**
 * Build the meta + content for a `set_updated` channel event (VW-180).
 *
 * Fires when `set.start` upgrades an auto-armed set in place: the set the
 * lifter is already performing gains the warm-up flag, the watch config and
 * possibly an exercise pointer. A separate event rather than a second
 * `set_started` — the set did not start twice, and a consumer that counts
 * `set_started` to number the sets of a session must not double-count.
 *
 * `reps` is the count already in the set at upgrade time, so the consumer
 * knows the watch attached mid-set and its rep-count triggers are measured
 * against a set that was already under way.
 */
export function buildSetUpdatedPayload(
  set: ActiveSet,
  device: DeviceSnapshot,
): { meta: Record<string, string>; content: string } {
  const notifyOn = set.watch?.notifyOn ?? [];
  const meta: Record<string, string> = {
    source: 'voltras',
    event_type: 'set_updated',
    set_id: set.setId,
    session_id: set.sessionId,
    upgraded: 'true',
    reps: String(set.reps.length),
    set_purpose: setPurposeOf(set),
    is_warmup: String(set.isWarmup === true),
  };
  const warmupNote = set.isWarmup === true ? 'warm-up, ' : '';
  const content = JSON.stringify({
    summary:
      `Set updated: ${warmupNote}${notifyOn.length} watch trigger(s) attached to the ` +
      `set already in progress (${set.reps.length} rep(s) so far)`,
    set: {
      set_id: set.setId,
      session_id: set.sessionId,
      weight_lbs: device.weightLbs ?? null,
      started_at: set.startedAt,
      auto_armed: set.autoCreatedBy === 'idle_rep',
      upgraded: true,
      set_purpose: setPurposeOf(set),
      is_warmup: set.isWarmup === true,
      exercise_id: set.exerciseId ?? null,
      reps_so_far: set.reps.length,
      watch: {
        notify_on: notifyOn,
        inactivity_timeout_ms: set.watch?.inactivityTimeoutMs ?? null,
      },
    },
  });
  return { meta, content };
}

/**
 * Build the meta + content for a `session_exercise_changed` channel event
 * (VMCP-01.72b). Fires from `session.set_exercise` so a channel-subscribed
 * host learns of a mid-session exercise switch without polling `session.get`
 * — mirrors `set_started`'s push-not-poll convention. `previousExerciseId`/
 * `previousExerciseName` are the session's pointer values immediately before
 * this call (both `null` for the session's first exercise, since
 * `session.start` doesn't emit this event).
 */
export function buildSessionExerciseChangedPayload(
  sessionId: string,
  next: { exerciseId?: string; exerciseName?: string },
  previous: { exerciseId?: string; exerciseName?: string },
): { meta: Record<string, string>; content: string } {
  const meta: Record<string, string> = {
    source: 'voltras',
    event_type: 'session_exercise_changed',
    session_id: sessionId,
  };
  if (next.exerciseId !== undefined) meta.exercise_id = next.exerciseId;
  if (next.exerciseName !== undefined) meta.exercise_name = next.exerciseName;
  const summary =
    next.exerciseId !== undefined
      ? `Session exercise changed to ${next.exerciseId}`
      : `Session exercise changed to "${next.exerciseName ?? ''}"`;
  const content = JSON.stringify({
    summary,
    session_id: sessionId,
    exercise_id: next.exerciseId ?? null,
    exercise_name: next.exerciseName ?? null,
    previous_exercise_id: previous.exerciseId ?? null,
    previous_exercise_name: previous.exerciseName ?? null,
  });
  return { meta, content };
}

function buildSetStartedSummary(device: DeviceSnapshot, ordinal: number): string {
  const parts: string[] = ['Set started:'];
  if (device.weightLbs !== undefined && device.weightLbs > 0) {
    parts.push(`${device.weightLbs} lbs`);
  }
  if (device.trainingMode !== undefined) {
    parts.push(device.trainingMode);
  }
  parts.push(`(set ${ordinal} of session)`);
  return parts.join(' ');
}

/**
 * Cause of a `set_ended` channel emission. `'tool'` covers tool-driven
 * closes (explicit `set.end`, inactivity-watchdog finalize, guided-load
 * reap); `'device_signal'` is the bridge's autonomous finalize triggered
 * by the firmware emitting its per-set summary on user disengage —
 * the device has no Stop button.
 *
 * F14/F15 rewrite: the two emissions previously diverged on `event_type`
 * (`set_ended` vs `set_ended_by_device`). They're now unified to a single
 * `event_type: 'set_ended'` with a `meta.closed_by` discriminator. PT
 * Claude reads one schema, filters on `closed_by` if it cares which path
 * fired. Summary text retains the "ended automatically" tail for
 * device-signal closes so the voice surface still distinguishes them.
 */
export type SetEndedCause = 'tool' | 'device_signal';

/**
 * Device-asserted end-of-set summary metadata, harvested from the SDK's
 * `onSummary` vendor frame via `LiveState.consumeLatestSummary`. Threaded
 * onto the `set_ended*` payload so PT Claude can cross-reference the
 * device's canonical rep count + schema version against the analytics-set
 * count without an extra retrieval. Optional — sets that ended without
 * ever receiving an `onSummary` (mid-set disconnect, abrupt close) omit
 * the block entirely.
 *
 * Note: the `onSummary` report only fires at workout-end / post-STOP and
 * may not fire at all in WT/RB/Damper. Per-set device close in those
 * modes is captured via `DeviceSetSummaryBlock` below.
 */
export interface DeviceSummaryBlock {
  repCount: number;
  schemaVersion: number;
}

/**
 * Device-asserted per-set summary metadata, harvested from the SDK's
 * `onSetSummary` vendor report via
 * `LiveState.consumeLatestSetSummary`. The canonical per-set close marker
 * in WT/RB/Damper modes — fires after all reps complete with the final
 * rep count. Threaded onto `set_ended_by_device` payloads when present.
 */
export interface DeviceSetSummaryBlock {
  repCount: number;
  /** The whole set's pull moving time, not one rep's duration. */
  totalPullMovingTimeMs: number;
  targetWeightTenths: number;
  schemaVersion: number;
  /** Firmware peak force for the set, in tenths of a pound. */
  peakForceTenths?: number;
  /** Firmware peak power for the set, raw. Units UNVERIFIED — never watts. */
  peakPowerRaw?: number;
}

/**
 * Build the meta + content for a `set_ended` channel event. Carries the
 * full per-rep array plus a pre-computed VBT summary so the model can skip
 * the `set.get` + `metrics.compute vbt.set` follow-up calls that almost
 * every set close currently triggers.
 *
 * F14/F15 rewrite: the previously-distinct `set_ended_by_device` event
 * type has been folded into a unified `set_ended`. The `meta.closed_by`
 * discriminator carries the close cause:
 *   * `'device'`             — autonomous device-signalled close (`cause='device_signal'`).
 *   * `'inactivity_timeout'` — bridge watchdog tripped after no activity.
 *   * `'disconnect'`         — connection loss cascade.
 *   * `'session_end'`        — explicit `session.end` cascade.
 *   * `'guided_load_exited'` — `device.exit_guided_load` reap path.
 *   * `'tool'`               — explicit `set.end` MCP-tool path.
 *
 * The optional `deviceSummary` carries the device-asserted rep count +
 * schema version harvested from the SDK's `onSummary` frame at finalize
 * time. When supplied, meta gains `device_rep_count` + `device_schema_version`
 * and content gains a `device_summary` block. When absent (mid-set
 * disconnect, no graceful close, no summary frame received) the payload
 * omits both.
 *
 * Content also gains a `rep_count_disagreement` block whenever two of this
 * set's rep counts differ (VMCP-02.59). It names each count and its
 * provenance and reports the gaps; it never says which count is right. A set
 * whose counts agree carries no such block.
 *
 * Content also gains a `load_drift` block whenever `loadDrift` is supplied
 * non-null (VW-300): this WORKING set, performed at the exercise's programmed
 * absolute load, implies a %1RM that has drifted materially from the
 * programmed one per the lifter's own load-velocity profile. The caller
 * (`tools/set-tools.ts`) resolves it — this builder only serializes it — so a
 * set with no exercise, no plan match, or too little profile history carries
 * no block at all rather than a noisy null.
 */
export function buildSetEndedPayload(
  stored: StoredSet,
  cause: SetEndedCause = 'tool',
  deviceSummary?: DeviceSummaryBlock,
  deviceSetSummary?: DeviceSetSummaryBlock,
  firmwareReconciledTotal?: number,
  loadDrift?: LoadDriftFlag | null,
): {
  meta: Record<string, string>;
  content: string;
} {
  const startedMs = Date.parse(stored.startedAt);
  const endedMs = Date.parse(stored.endedAt);
  const durationMs =
    Number.isFinite(startedMs) && Number.isFinite(endedMs) ? endedMs - startedMs : 0;
  const safeDurationMs = Math.max(0, durationMs);
  const closedBy = closedByFor(cause, stored.partialReason);

  const meta: Record<string, string> = {
    source: 'voltras',
    event_type: 'set_ended',
    set_id: stored.id,
    session_id: stored.sessionId,
    // VW-1084: the device's count when it sent one; the server's own beside it.
    rep_count: String(countedReps(stored)),
    server_rep_count: String(stored.reps.length),
    duration_ms: String(safeDurationMs),
    closed_by: closedBy,
  };
  if (stored.partial && stored.partialReason !== undefined) {
    meta.partial_reason = stored.partialReason;
  }
  // VW-169: present ONLY when someone other than the owner performed the set,
  // matching `set_started`. Its absence is the owner, not a gap.
  if (stored.lifter !== undefined) {
    meta.lifter = stored.lifter;
  }
  if (deviceSummary !== undefined) {
    // Device-asserted canonical counts harvested from the SDK's `onSummary`
    // vendor frame. Carried alongside the analytics-derived `rep_count` so
    // the model can spot a mismatch (e.g., device-side counter desync) at
    // a glance without parsing content. Prefer the firmware-parity
    // reconstructed total when available (see `firmwareReconciledTotal`).
    meta.device_rep_count = String(firmwareReconciledTotal ?? deviceSummary.repCount);
    meta.device_schema_version = String(deviceSummary.schemaVersion);
  }
  if (deviceSetSummary !== undefined) {
    // Per-set device summary from the device's set-close frame. Distinct
    // from `onSummary` above which is workout-end-only. Surfaced in meta
    // for fast scanning + mismatch detection. Wins over `device_summary`
    // when both happen to be present (rare; would require both frames in
    // the same set's lifetime).
    //
    // Prefer `firmwareReconciledTotal` — the firmware-parity pipeline's
    // reconstructed total — over the raw frame count: when a set auto-ends
    // on its final rep, that rep never fires its own `onPerRep` 'return', so
    // the set-close frame's `repCount` omits it (bench 2026-07-01: frame said
    // 4 for a 5-rep set). The reconstructed total restores it. The raw frame
    // count is still echoed verbatim in `content.device_set_summary.rep_count`.
    meta.device_rep_count = String(firmwareReconciledTotal ?? deviceSetSummary.repCount);
    meta.device_set_pull_moving_time_ms = String(deviceSetSummary.totalPullMovingTimeMs);
    meta.device_schema_version = String(deviceSetSummary.schemaVersion);
  }

  // VMCP-02.59: every count this set produced, named and compared, whenever
  // two of them disagree. Derived here from the same numbers the payload
  // already carries, so the report cannot describe a count the reader cannot
  // also see. `device_total` reads `stored.firmwareRepCount` rather than the
  // `firmwareReconciledTotal` argument so the channel report and the `set.get`
  // report are derived from one field, not two copies of it.
  const repCountDisagreement = deriveRepCountDisagreement({
    analytics_reps: stored.reps.length,
    device_total: stored.firmwareRepCount,
    device_rep_list: countDeviceRepList(stored.firmwareRepsJson),
    device_set_summary: deviceSetSummary?.repCount,
    device_summary: deviceSummary?.repCount,
  });

  const reps = stored.reps.map(serializeRepForPayload);
  const vbt = computeVbtSummary(stored.reps);
  const summary = buildSetEndedSummary(
    countedReps(stored),
    safeDurationMs,
    vbt.velocity_loss_pct,
    cause,
  );

  const content = JSON.stringify({
    summary,
    set: {
      set_id: stored.id,
      session_id: stored.sessionId,
      weight_lbs: stored.weightLbs,
      // VMCP-02.09/02.70: requested mode captured at set start (= active_mode,
      // which now keys on the same settings-update echo). A closed/persisted set has no
      // live device mode to re-derive, so active_mode stays null on the
      // historical set_ended event (it is live on set_started / rep_finalized /
      // get_state). training_mode retained as a deprecated alias (= requested).
      requested_mode: stored.trainingMode,
      active_mode: null,
      training_mode: stored.trainingMode,
      started_at: stored.startedAt,
      ended_at: stored.endedAt,
      partial_reason: stored.partialReason ?? null,
      closed_by: closedBy,
      lifter: stored.lifter ?? null,
    },
    reps,
    vbt_summary: vbt,
    ...(deviceSummary !== undefined
      ? {
          device_summary: {
            rep_count: deviceSummary.repCount,
            schema_version: deviceSummary.schemaVersion,
          },
        }
      : {}),
    ...(repCountDisagreement !== undefined ? { rep_count_disagreement: repCountDisagreement } : {}),
    ...(loadDrift !== null && loadDrift !== undefined
      ? {
          load_drift: {
            programmed_pct: loadDrift.programmedPct,
            implied_pct: loadDrift.impliedPct,
            delta_pct: loadDrift.deltaPct,
            reason: loadDrift.reason,
          },
        }
      : {}),
    ...(deviceSetSummary !== undefined
      ? {
          device_set_summary: {
            rep_count: deviceSetSummary.repCount,
            total_pull_moving_time_ms: deviceSetSummary.totalPullMovingTimeMs,
            target_weight_tenths: deviceSetSummary.targetWeightTenths,
            schema_version: deviceSetSummary.schemaVersion,
            // Force is published in lb; power is published raw because its
            // unit is unverified. Both omitted when the frame carried none.
            ...(deviceSetSummary.peakForceTenths !== undefined
              ? { peak_force_lbs: deviceSetSummary.peakForceTenths / 10 }
              : {}),
            ...(deviceSetSummary.peakPowerRaw !== undefined
              ? { peak_power_raw: deviceSetSummary.peakPowerRaw }
              : {}),
          },
        }
      : {}),
  });
  return { meta, content };
}

/**
 * Possible `closed_by` discriminators on a unified `set_ended` payload.
 */
export type SetClosedBy =
  | 'device'
  | 'tool'
  | 'inactivity_timeout'
  | 'disconnect'
  | 'session_end'
  | 'guided_load_exited';

/**
 * Map a finalize `cause` + `partialReason` to the unified `closed_by`
 * discriminator. Device-signal close maps to `'device'`; otherwise we
 * prefer the partial reason (it's more specific than the generic tool
 * path); otherwise `'tool'` (graceful explicit close).
 */
export function closedByFor(cause: SetEndedCause, partialReason: string | undefined): SetClosedBy {
  if (cause === 'device_signal') {
    return 'device';
  }
  if (partialReason === 'inactivity_timeout') return 'inactivity_timeout';
  if (partialReason === 'disconnect') return 'disconnect';
  if (partialReason === 'session_end') return 'session_end';
  if (partialReason === 'guided_load_exited') return 'guided_load_exited';
  return 'tool';
}

/**
 * Map a single Rep into the channel-payload shape — peak/mean per phase
 * plus single ROM scalar. Shared between `buildSetEndedPayload` and the
 * trigger payloads' `set_so_far` block so the model parses the same
 * structure on every set-level event.
 */
export function serializeRepForPayload(rep: Rep): StoredRepVbt {
  return {
    rep_number: rep.repNumber,
    concentric: {
      peak_velocity: roundMps(rep.concentric.peakVelocity),
      mean_velocity: roundMps(getPhaseMeanVelocity(rep.concentric)),
      ...phaseEnrichment(rep.concentric),
    },
    eccentric: {
      peak_velocity: roundMps(rep.eccentric.peakVelocity),
      mean_velocity: roundMps(getPhaseMeanVelocity(rep.eccentric)),
      ...phaseEnrichment(rep.eccentric),
    },
    rom_m: repRangeOfMotion(rep),
    impulse_lb_s: repConcentricImpulseLbS(rep),
    mean_power_lb_mps: repMeanConcentricPowerLbMps(rep),
    tempo_ratio: Number(getRepTempoRatio(rep).toFixed(2)),
    hold_top_ms: getRepHoldTopMs(rep),
  };
}

/**
 * Highest PEAK concentric velocity across a rep array. Read only by the
 * progression hold (`plan-tools.ts`), which VW-484 deliberately left on peaks:
 * moving it changes load suggestions, which is a separate question from when a
 * live set stops. Its own task tracks the move.
 */
export function peakConcentricBaseline(reps: readonly Rep[]): number {
  let max = 0;
  for (const rep of reps) {
    if (rep.concentric.peakVelocity > max) {
      max = rep.concentric.peakVelocity;
    }
  }
  return max;
}

/**
 * Highest MEAN concentric velocity across a rep array. Returns 0 when the
 * array is empty or no rep moved. This is the canonical VBT fatigue baseline —
 * measuring loss from the athlete's best rep, not the first rep (rep 1 is
 * routinely a cable-engagement artifact with a tiny ROM and a meaninglessly
 * low velocity; VMCP-02.24).
 *
 * MEAN, not peak (VW-484). The thresholds this baseline is compared against
 * come from studies that measure mean or mean-propulsive velocity, and every
 * other velocity-loss surface — the wall, the analytics library, the fitted
 * RIR curve — already reads the mean.
 */
export function meanConcentricBaseline(reps: readonly Rep[]): number {
  let max = 0;
  for (const rep of reps) {
    const velocity = getPhaseMeanVelocity(rep.concentric);
    if (velocity > max) {
      max = velocity;
    }
  }
  return max;
}

/**
 * Rep number (1-indexed) at which the velocity baseline was set — the rep
 * with the highest mean concentric velocity. Ties prefer the earlier rep so
 * the model can reason "baseline came from rep 1, current from rep 8"
 * without ambiguity.
 */
/**
 * The velocity-loss baseline for a window of finalized reps, over ELIGIBLE
 * reps only (VW-168).
 *
 * The 2026-09-07 positioning pull was the fastest "rep" of most sets, so the
 * unfiltered peak made it the baseline and `velocity_loss_exceeded` fired on
 * rep 2 of every set. The trigger, the `set_ended` VBT summary and `vbt.rir`
 * all read the baseline from here, so a rep the rule excludes cannot be the
 * baseline in one surface and not in another.
 *
 * `repNumber` names the rep the baseline came from in the set's own numbering,
 * which survives the filter because it lives on the rep.
 */
export function velocityLossBaseline(reps: readonly Rep[]): {
  velocity: number;
  repNumber: number;
} {
  const eligible = selectEligibleReps(reps);
  return {
    velocity: meanConcentricBaseline(eligible),
    repNumber: baselineRepNumberFor(eligible),
  };
}

function baselineRepNumberFor(reps: readonly Rep[]): number {
  let best = 0;
  let idx = 0;
  for (let i = 0; i < reps.length; i++) {
    const velocity = getPhaseMeanVelocity(reps[i].concentric);
    if (velocity > best) {
      best = velocity;
      idx = i;
    }
  }
  // repNumber is canonical when present; fall back to 1-indexed array
  // position for analytics' immutable rep shape.
  return reps[idx]?.repNumber ?? idx + 1;
}

interface VbtSummary {
  /** Every velocity below is MEAN concentric, m/s (VW-484). */
  velocity_measure: 'mean_concentric';
  first_rep_v: number | null;
  /** Baseline velocity: the highest mean concentric velocity across the set. */
  baseline_rep_v: number | null;
  /** 1-indexed rep number where the baseline was set. */
  baseline_rep_number: number | null;
  last_rep_v: number | null;
  /**
   * `(baseline - last) / baseline × 100`. Canonical VBT velocity loss: how far
   * the final rep slowed from the set's fastest rep. Always ≥ 0 (the last rep
   * can be at most the baseline). Matches the `velocity_loss_exceeded` trigger
   * event's convention — both measure loss from the same baseline, on the same
   * measure, not from a contaminated rep-1 baseline (VMCP-02.12, .24).
   */
  velocity_loss_pct: number | null;
  mean_velocity: number | null;
}

function computeVbtSummary(reps: readonly Rep[]): VbtSummary {
  if (reps.length === 0) {
    return {
      velocity_measure: 'mean_concentric',
      first_rep_v: null,
      baseline_rep_v: null,
      baseline_rep_number: null,
      last_rep_v: null,
      velocity_loss_pct: null,
      mean_velocity: null,
    };
  }
  // Loss% is a ratio and therefore unit-invariant; the velocity values are
  // already m/s and only get rounded for the payload.
  //
  // VW-168: first / peak / mean read the ELIGIBLE reps so the summary agrees
  // with the `velocity_loss_exceeded` trigger and `vbt.rir` about which reps
  // were work. `last_rep_v` stays the set's actual final rep: it answers "how
  // did you finish", and a short or slow last rep is the fatigue signal
  // itself, not an artifact to filter out.
  const eligible = selectEligibleReps(reps);
  const firstRaw = getPhaseMeanVelocity(eligible[0].concentric);
  const lastRaw = getPhaseMeanVelocity(reps[reps.length - 1].concentric);
  const { velocity: baselineRaw, repNumber } = velocityLossBaseline(reps);
  const lossPct =
    reps.length < 2 || baselineRaw <= 0
      ? null
      : Number((100 * ((baselineRaw - lastRaw) / baselineRaw)).toFixed(1));
  return {
    velocity_measure: 'mean_concentric',
    first_rep_v: roundMps(firstRaw),
    baseline_rep_v: roundMps(baselineRaw),
    baseline_rep_number: repNumber,
    last_rep_v: roundMps(lastRaw),
    velocity_loss_pct: lossPct,
    mean_velocity: meanConcentricVelocityOfSet(eligible),
  };
}

function buildSetEndedSummary(
  repCount: number,
  durationMs: number,
  lossPct: number | null,
  cause: SetEndedCause,
): string {
  const seconds = Math.round(durationMs / 1000);
  const headline = cause === 'device_signal' ? 'Set ended by device' : 'Set ended';
  const base = `${headline}: ${repCount} reps in ${seconds}s`;
  // `lossPct` is peak-to-last velocity loss and is always ≥ 0 — the last rep
  // can be at most the set's fastest rep. Phrase any positive loss as the
  // fatigue signal it is; omit the qualifier when the last rep WAS the peak
  // (zero loss) so we don't tack on a noisy "0.0% velocity loss".
  const withLoss =
    lossPct === null || lossPct === 0
      ? base
      : `${base}, ${lossPct.toFixed(1)}% velocity loss (peak-to-last)`;
  return cause === 'device_signal' ? `${withLoss} (set ended automatically)` : withLoss;
}

// VMCP-02.73: `buildSetPreSummaryPayload` / the `set_pre_summary` channel
// event were removed. The event derived from the same `onSetSummary` report in the
// same handler tick as `set_ended`, carried no unique data (the reconciled
// count, final-rep duration, and schema version are all on `set_ended`), and
// was a second reconciliation surface. No consumer read it by name. `set_ended`
// (`buildSetEndedPayload`) is now the single per-set close event.

/**
 * Compact mid-set summary used in the trigger DSL channel events
 * (`set_target_reached`, `velocity_loss_exceeded`, `idle_timeout`). Same
 * structural shape as the `set_ended` payload's `{set, reps, vbt_summary}`,
 * minus the persistence-only fields (no ended_at). Built directly from the
 * still-active `ActiveSet` plus the device snapshot — the set has not been
 * persisted yet at trigger-fire time.
 */
export interface SetSoFar {
  set: {
    set_id: string;
    session_id: string;
    weight_lbs: number | null;
    // VMCP-02.70: active_mode keys on the settings-update echo (= requested_mode);
    // training_mode retained as a deprecated alias (= requested).
    requested_mode: string | null;
    active_mode: string | null;
    training_mode: string | null;
    started_at: string;
  };
  reps: ReturnType<typeof serializeRepForPayload>[];
  vbt_summary: ReturnType<typeof computeVbtSummary>;
}

/**
 * Snapshot the active set into the `set_so_far` block embedded on every
 * trigger-fire channel event. DRY'd up with `buildSetEndedPayload` via the
 * shared `serializeRepForPayload` + `computeVbtSummary` helpers so PT Claude
 * can parse mid-set and end-of-set rep arrays with the same schema.
 *
 * NOTE: `partial_reason` is intentionally absent — the set is in-progress
 * when a trigger fires (even one that auto-stops, since the trigger event
 * publishes BEFORE `finalizeSet` so the model sees the trigger first).
 *
 * VMCP-05.13: the in-flight rep is excluded. A trigger fires from the
 * `rep_finalized` path, and the analytics set has ALREADY opened the next rep
 * by then — a single partial concentric sample with ROM 0 and an all-zero
 * velocity envelope. Summarising over it made that stub the set's `last_rep_v`
 * and produced 60.4% velocity loss on a bench set that was still accelerating
 * (1.62 → 2.27 m/s over 8 reps), where the same set's `set_ended` payload read
 * 8.9%. `evaluateRepTriggers` already slices the in-flight rep off before
 * computing the trigger's own baseline; this makes the embedded summary agree.
 *
 * Only a PROVABLY in-flight trailing rep is dropped (eccentric never started),
 * via the same predicate the force-close path uses. A rep we cannot show to be
 * unfinished is left in.
 */
export function summarizeSetForTrigger(set: ActiveSet, device: DeviceSnapshot): SetSoFar {
  const reps = isTrailingRepIncomplete(set.reps) ? set.reps.slice(0, -1) : set.reps;
  return {
    set: {
      set_id: set.setId,
      session_id: set.sessionId,
      weight_lbs: device.weightLbs ?? null,
      requested_mode: device.trainingMode ?? null,
      active_mode: activeMode(device),
      training_mode: device.trainingMode ?? null,
      started_at: set.startedAt,
    },
    reps: reps.map(serializeRepForPayload),
    vbt_summary: computeVbtSummary(reps),
  };
}

/**
 * Build the meta + content for a `set_target_reached` channel event
 * (`rep_count_reached` trigger match). `target` is the configured rep
 * count; `actualReps` is the just-finalized rep number (1-indexed).
 * Advisory cue only — the set keeps running.
 */
export function buildSetTargetReachedPayload(
  set: ActiveSet,
  device: DeviceSnapshot,
  target: number,
  actualReps: number,
): { meta: Record<string, string>; content: string } {
  const setIdShort = set.setId.slice(0, 8);
  const meta: Record<string, string> = {
    source: 'voltras',
    event_type: 'set_target_reached',
    set_id: set.setId,
    session_id: set.sessionId,
    target_rep_count: String(target),
    actual_rep_count: String(actualReps),
  };
  const summary = `Target reached: ${actualReps}/${target} reps on set ${setIdShort}.`;
  const content = JSON.stringify({
    summary,
    trigger: {
      type: 'rep_count_reached',
      target,
      actual: actualReps,
    },
    set_so_far: summarizeSetForTrigger(set, device),
  });
  return { meta, content };
}

/**
 * Build the meta + content for an `effort_target_reached` channel event (VW-544): the
 * effort resolver's cue fired on its effort condition. Typed fields only, and no summary
 * line: the wording a lifter hears for this event is the owner's, and it lands in slice 8.
 */
export function buildEffortTargetReachedPayload(
  set: ActiveSet,
  effort: SetEffort,
  rep: EffortRep,
  marker: EffortMarker,
): { meta: Record<string, string>; content: string } {
  const meta: Record<string, string> = {
    source: 'voltras',
    event_type: 'effort_target_reached',
    set_id: set.setId,
    session_id: set.sessionId,
    goal_kind: effort.goal?.kind ?? 'none',
    cue_reason: 'effort',
    rep_count_at_target: String(rep.repNumber),
    ...(marker.targetRpe !== null ? { target_rpe: String(marker.targetRpe) } : {}),
    ...(rep.rpe !== null ? { rpe: rep.rpe.toFixed(1) } : {}),
  };
  const content = JSON.stringify({
    effort: {
      basis: effort.basis,
      policy_id: effort.policyId,
      policy_version: effort.policyVersion,
      goal: effort.goal,
      marker,
      rep: { rep_number: rep.repNumber, rir: rep.rir, rir_range: rep.rirRange, rpe: rep.rpe },
    },
  });
  return { meta, content };
}

/**
 * Build the meta + content for a `velocity_loss_exceeded` channel event.
 * Baseline = highest MEAN concentric velocity seen so far in the set;
 * `current` = mean concentric velocity of the just-finalized rep (VW-484). The
 * `baselineRepNumber` gives PT Claude the rep at which the baseline was
 * established (sidesteps "is this baseline rep 1's setup pause artifact?").
 *
 * `exclusion` states which reps the figures were NOT taken over (VW-268). A
 * consumer that reads a loss figure without it would attribute an eccentric-
 * overload set's opening reps to fatigue, which is the whole reason they are
 * out.
 */
export function buildVelocityLossExceededPayload(
  set: ActiveSet,
  device: DeviceSnapshot,
  spec: ResolvedVelocityLossSpec,
  pct: number,
  baseline: number,
  current: number,
  baselineRepNumber: number,
  actualReps: number,
  exclusion: VelocityLossExclusion,
): { meta: Record<string, string>; content: string } {
  // `baseline` and `current` arrive in m/s (converted once at the bridge) and
  // are only rounded here so the labels (`baseline_velocity`,
  // `current_velocity`, m/s in the summary) match the values. Loss% is
  // unit-invariant so the caller's pre-computed `pct` is passed through.
  const baselineMps = roundMps(baseline);
  const currentMps = roundMps(current);
  const threshold = spec.pct;
  const meta: Record<string, string> = {
    source: 'voltras',
    event_type: 'velocity_loss_exceeded',
    set_id: set.setId,
    session_id: set.sessionId,
    velocity_loss_pct: pct.toFixed(1),
    threshold_pct: String(threshold),
    // VW-266: where the threshold came from. `explicit` with no
    // `training_intent` is the pre-VW-266 path — a number the caller typed,
    // with no goal behind it.
    threshold_source: spec.thresholdSource ?? 'explicit',
    ...(spec.intent !== undefined ? { training_intent: spec.intent } : {}),
    baseline_velocity: baselineMps.toFixed(3),
    current_velocity: currentMps.toFixed(3),
    velocity_measure: 'mean_concentric',
    rep_count_at_threshold: String(actualReps),
    // VMCP-02.63: the class the gate let through. A consumer reading
    // `movement_class: 'pull'` here is looking at a set that opted back in via
    // `watch.velocityLoss.force`.
    movement_class: movementClassOfSet(set),
    excluded_lead_in_reps: String(exclusion.leadInReps),
    ...(exclusion.reason === null ? {} : { exclusion_reason: exclusion.reason }),
  };
  const summary =
    `Velocity dropped ${pct.toFixed(1)}% (${baselineMps.toFixed(2)} -> ` +
    `${currentMps.toFixed(2)} m/s) on rep ${actualReps}. Threshold: ${threshold}%` +
    `${describeThresholdProvenance(spec)}.` +
    describeVelocityLossExclusion(exclusion);
  const content = JSON.stringify({
    summary,
    trigger: {
      type: 'velocity_loss_exceeded',
      threshold_pct: threshold,
      actual_pct: Number(pct.toFixed(1)),
      baseline_velocity: baselineMps,
      current_velocity: currentMps,
      baseline_rep_number: baselineRepNumber,
      excluded_lead_in_reps: exclusion.leadInReps,
      exclusion_reason: exclusion.reason,
      threshold_source: spec.thresholdSource ?? 'explicit',
      training_intent: spec.intent ?? null,
    },
    set_so_far: summarizeSetForTrigger(set, device),
  });
  return { meta, content };
}

/**
 * How the threshold in a velocity-loss summary was arrived at (VW-266).
 *
 * An assumed default says so (VW-719), so no reader takes it as the lifter's goal.
 *
 * EMPTY FOR AN EXPLICIT THRESHOLD, which is every pre-VW-266 caller: the number
 * came from whoever asked for it, the summary said so by quoting it, and adding
 * prose to that sentence would change the text every existing consumer already
 * reads. `meta.threshold_source` carries the fact for anyone who needs it.
 *
 * The volume-dial band rides with the intent-derived cases only, because those
 * are the ones whose copy names a GOAL. A reader who sees "hypertrophy intent"
 * is being told the stop is a volume decision and will otherwise read it as
 * proximity to failure. Velocity loss is a poor proximity estimate: reps
 * completed to a fixed threshold vary by roughly +/-5 across sessions
 * (Jukic 2023).
 */
function describeThresholdProvenance(spec: ResolvedVelocityLossSpec): string {
  if (spec.thresholdSource === 'default') {
    return ' (an assumed default: no plan or agent named a goal for this auto-armed set)';
  }
  if (spec.thresholdSource !== 'set_intent' && spec.thresholdSource !== 'plan_intent') {
    return '';
  }
  const where = spec.thresholdSource === 'plan_intent' ? "the plan's" : 'the stated';
  return (
    ` (${where} ${spec.intent ?? 'unknown'} intent; a volume dial, not a reps-in-reserve ` +
    'estimate — reps to a fixed threshold vary about +/-5 between sessions)'
  );
}

/**
 * The sentence appended to a velocity-loss summary when reps were excluded.
 * Empty for an ordinary set, so the common summary reads exactly as before.
 */
function describeVelocityLossExclusion(exclusion: VelocityLossExclusion): string {
  if (exclusion.reason !== 'eccentric_overload') return '';
  return (
    ` Baseline and comparison exclude the first ${exclusion.leadInReps} reps: ` +
    'this set ran with the eccentric loaded above the concentric, which slows the ' +
    'opening concentrics mechanically rather than through fatigue.'
  );
}

/**
 * Build the meta + content for a `velocity_loss_watch_suppressed` channel event
 * (VMCP-02.63). Published ONCE, at set start, on a set that registered a
 * `velocity_loss_exceeded` trigger the movement-class gate will never let fire.
 *
 * Advisory and informational only: it reports that one inference is unavailable
 * for this movement, and names the opt-in that restores it. It carries no
 * threshold, no verdict about the set, and never precedes a stop.
 */
export function buildVelocityLossWatchSuppressedPayload(
  set: ActiveSet,
  device: DeviceSnapshot,
  reason: 'ballistic_pull',
): { meta: Record<string, string>; content: string } {
  const thresholds = (set.watch?.notifyOn ?? [])
    .filter((spec) => spec.type === 'velocity_loss_exceeded')
    .map((spec) => spec.pct);
  const meta: Record<string, string> = {
    source: 'voltras',
    event_type: 'velocity_loss_watch_suppressed',
    set_id: set.setId,
    session_id: set.sessionId,
    reason,
    movement_class: movementClassOfSet(set),
  };
  const summary =
    'Velocity-loss watch is off for this set: peak concentric velocity does not ' +
    'decay with fatigue on a ballistic pull, so the loss figure is not a fatigue ' +
    'signal here. Judge effort by load, full-ROM failure and RPE instead. Pass ' +
    'watch.velocityLoss.force to re-enable it.';
  const content = JSON.stringify({
    summary,
    suppression: {
      reason,
      movement_class: movementClassOfSet(set),
      suppressed_thresholds_pct: thresholds,
      override: 'watch.velocityLoss.force',
    },
    set: {
      set_id: set.setId,
      session_id: set.sessionId,
      exercise_id: set.exerciseId ?? null,
      weight_lbs: device.weightLbs ?? null,
      started_at: set.startedAt,
    },
  });
  return { meta, content };
}

/**
 * Build the meta + content for an `idle_timeout` channel event. `set` is
 * the active set when the watchdog fires; `device` snapshot lets the
 * payload carry weight/mode for context. `set` may have zero reps (the
 * watchdog can fire before any rep finalizes), in which case `set_so_far`
 * is null — the model can't compute a velocity-loss baseline yet, but the
 * coach still needs to know the user has gone idle.
 *
 * `lastRepAt` is the ISO timestamp of the most recent finalized rep, or
 * the set's `startedAt` when no reps have closed (the watchdog uses
 * startedAt as its zero reference).
 */
export function buildIdleTimeoutPayload(
  set: ActiveSet,
  device: DeviceSnapshot,
  thresholdMs: number,
  actualIdleMs: number,
  lastRepAt: string,
): { meta: Record<string, string>; content: string } {
  const setIdShort = set.setId.slice(0, 8);
  const lastRepCount = set.reps.length;
  const meta: Record<string, string> = {
    source: 'voltras',
    event_type: 'idle_timeout',
    set_id: set.setId,
    session_id: set.sessionId,
    idle_ms: String(Math.round(actualIdleMs)),
    threshold_ms: String(thresholdMs),
    last_rep_count: String(lastRepCount),
  };
  const summary =
    `No reps for ${(actualIdleMs / 1000).toFixed(0)}s on set ${setIdShort} ` +
    `(threshold ${thresholdMs / 1000}s) — auto-stopping.`;
  const content = JSON.stringify({
    summary,
    trigger: {
      type: 'idle_timeout_ms',
      threshold_ms: thresholdMs,
      actual_idle_ms: Math.round(actualIdleMs),
      last_rep_at: lastRepAt,
      last_rep_count: lastRepCount,
    },
    set_so_far: lastRepCount === 0 ? null : summarizeSetForTrigger(set, device),
  });
  return { meta, content };
}

/**
 * Guided-load phase machine, mirrored locally so this module doesn't pull in
 * the SDK type (matches the `ConnectionState` mirroring below). The SDK's
 * `GuidedLoadPhase` union is `idle | armed | countdown | engaging | active |
 * exited | timeout`.
 *
 * VMCP-02.89 — two of these names promise more than they deliver, and the
 * names are the SDK's, so this is where the caveat lives rather than a rename:
 *
 *   * `timeout` is the SDK's OWN poll window closing without an engagement
 *     report. The device never said anything failed; we stopped listening.
 *     Nothing here may describe it as a device-reported failure.
 *   * `active` is derived from the device's own status report. Whether that
 *     report coincides with the cable mechanically engaging, or merely with
 *     the device entering the mode, is unverified — one of the four things the
 *     mock cannot answer (the full list is in `guided-load-readback.ts`) and no
 *     hardware measurement exists. A bench sitting settles it.
 *
 * `idle`, `armed`, `exited` and `timeout` are synthesised by the SDK with no
 * device involvement; `countdown`, `engaging` and `active` are decoded from a
 * status response. `armed` is reachable BOTH ways, which is why
 * `guided-load-readback.ts` refuses to treat it as a confirmation.
 */
export type GuidedLoadPhase =
  | 'idle'
  | 'armed'
  | 'countdown'
  | 'engaging'
  | 'active'
  | 'exited'
  | 'timeout';

/**
 * Branchable summary of where the guided-load flow stands. The key ergonomic
 * add of VMCP-02.03: agents branch on `outcome` (`unconfirmed` / `engaged`)
 * instead of memorizing the phase enum. `pending` covers the in-progress phases
 * (armed/countdown/engaging); `engaged` = active; `ended` = exited (clean
 * teardown); `unconfirmed` = timeout — the SDK's poll window closing with no
 * engagement reported, which is a silence rather than a device-reported
 * failure (VMCP-02.89). The unit can engage after that window, so the cable
 * may be loaded (VW-998); it was called `failed` before, which read as safe.
 */
export type GuidedLoadOutcome = 'pending' | 'engaged' | 'ended' | 'unconfirmed';

/** Pure phase → outcome map. `idle` collapses to `pending` (not yet engaged). */
export function guidedLoadPhaseToOutcome(phase: GuidedLoadPhase): GuidedLoadOutcome {
  switch (phase) {
    case 'active':
      return 'engaged';
    case 'exited':
      return 'ended';
    case 'timeout':
      return 'unconfirmed';
    default:
      return 'pending';
  }
}

function guidedLoadSummary(
  phase: GuidedLoadPhase,
  countdownRemainingMs: number | null,
  requestedTargetLbs: number | undefined,
  motorState: string | undefined,
): string {
  const at = requestedTargetLbs !== undefined ? ` at ${requestedTargetLbs} lbs` : '';
  switch (phase) {
    case 'armed':
      return `Guided load armed${at} — waiting for the unload ceremony.`;
    case 'countdown':
      return countdownRemainingMs !== null
        ? `Guided load countdown: ${countdownRemainingMs} ms remaining.`
        : 'Guided load countdown in progress.';
    case 'engaging':
      return `Guided load engaging${at}.`;
    case 'active':
      return `Guided load engaged${at}.`;
    case 'exited':
      return 'Guided load exited.';
    case 'timeout':
      return (
        `Guided load poll window closed${at} without the device reporting ` +
        `engagement — that window is this server's, not the device's, so the ` +
        `unit may engage after it and the cable may be loaded. Motor state read ` +
        `back: ${motorState ?? 'unknown'} (an "unloaded" here can predate the load). ` +
        `Call device.unload (or say "stop") before anyone touches the cable; ` +
        `device.get_state reads load_state "unknown" until the device reports the release.`
      );
    case 'idle':
      return 'Guided load idle.';
  }
}

export interface GuidedLoadStatePayloadInput {
  phase: GuidedLoadPhase;
  countdownRemainingMs: number | null;
  /** Requested target weight (lbs) stashed by `device.start_guided_load`. */
  requestedTargetLbs?: number | undefined;
  /** Auto-created (or reused) guided-load set/session, when present. */
  setId?: string | undefined;
  sessionId?: string | undefined;
  /** The SDK's last motor report, named on `timeout` so the reader sees what it rests on. */
  motorState?: string | undefined;
}

/**
 * Build the meta + content for a first-class `guided_load_state` channel
 * event (VMCP-02.03). Promotes the previously debug-only phase machine to the
 * regular channel stream so PT Claude can react to engagement/failure without
 * polling `debug.recent_events`.
 *
 * Confidentiality: deliberately omits `fitnessModeRaw` (the decoded firmware mode byte) —
 * the phase/outcome pair expresses the state semantically. The debug event
 * retains `fitnessModeRaw` for diagnostics; the customer-facing channel must
 * not surface firmware mode bytes.
 *
 * `countdown_remaining_ms` is present only on the `countdown` phase (per the
 * ticket); `requested_target_lbs` and the set-context keys are omitted when
 * unavailable (e.g. a unit-direct guided load with no tool stash).
 */
export function buildGuidedLoadStatePayload(input: GuidedLoadStatePayloadInput): {
  meta: Record<string, string>;
  content: string;
} {
  const outcome = guidedLoadPhaseToOutcome(input.phase);
  const showCountdown = input.phase === 'countdown' && input.countdownRemainingMs !== null;
  const meta: Record<string, string> = {
    source: 'voltras',
    event_type: 'guided_load_state',
    phase: input.phase,
    outcome,
  };
  if (showCountdown) {
    meta.countdown_remaining_ms = String(input.countdownRemainingMs);
  }
  if (input.requestedTargetLbs !== undefined) {
    meta.requested_target_lbs = String(input.requestedTargetLbs);
  }
  if (input.setId !== undefined) {
    meta.set_id = input.setId;
  }
  if (input.sessionId !== undefined) {
    meta.session_id = input.sessionId;
  }
  const content = JSON.stringify({
    summary: guidedLoadSummary(
      input.phase,
      input.countdownRemainingMs,
      input.requestedTargetLbs,
      input.motorState,
    ),
    guided_load: {
      phase: input.phase,
      outcome,
      countdown_remaining_ms: showCountdown ? input.countdownRemainingMs : null,
      requested_target_lbs: input.requestedTargetLbs ?? null,
      ...(input.phase === 'timeout'
        ? { load_state: 'unknown', motor_state_read_back: input.motorState ?? 'unknown' }
        : {}),
    },
    set_context:
      input.setId !== undefined
        ? { set_id: input.setId, session_id: input.sessionId ?? null }
        : null,
  });
  return { meta, content };
}

// VMCP-02.70: `buildModeDivergedPayload` / the `mode_diverged` channel event
// were removed. The watch compared the settings-update echo (requested)
// against a state-dump field (treated as "applied"), but the 2026-07-07 bench
// proved that field reports engagement, not a mode — it can't represent Damper
// and goes transiently unset on every switch, so the comparison produced
// false positives. There is one reliable mode signal (the echo), so
// requested and active no longer diverge. No external consumer read the event.
// The real mode-clobber it was meant to catch (Bug B) is fixed at the SDK
// (SDK-01.13).

/**
 * Compute the dedupe key for a trigger spec. Used by the bridge's
 * `tryFireTrigger` ledger so identical specs in `notifyOn` collapse to
 * one event while distinct thresholds fire independently.
 */
export function triggerDedupeKey(spec: ResolvedTriggerSpec): string {
  switch (spec.type) {
    case 'rep_count_reached':
      return `${spec.type}:${spec.value}`;
    case 'velocity_loss_exceeded':
      return `${spec.type}:${spec.pct}`;
  }
}

/**
 * SDK connection-state values, mirrored locally so this module doesn't pull
 * in the SDK type. Matches `@voltras/node-sdk`'s connection-state union.
 */
export type ConnectionState =
  | 'connected'
  | 'disconnected'
  | 'connecting'
  | 'authenticating'
  | 'awaitingAcceptance';

/**
 * Compact summary of the active set at the moment a disconnect lands. Used
 * only on the `connection_changed` event when `state === 'disconnected'`
 * and a set was active. PT Claude reads this to decide whether to surface
 * a "you got disconnected mid-rep" prompt to the user.
 */
export interface ActiveSetAtDisconnect {
  set_id: string;
  rep_count_so_far: number;
  weight_lbs: number | null;
  training_mode: string | null;
}

/**
 * Build the meta + content for a `connection_changed` channel event. Fires
 * on every state transition (connected / disconnected / connecting /
 * authenticating / awaitingAcceptance). The `device` snapshot should reflect post-transition
 * state — for the disconnect case that means after `markDisconnected`, so
 * `device.disconnectedAt` is populated. The `activeSet` snapshot, on the
 * other hand, is taken from BEFORE any disconnect cascade so the payload
 * still carries the mid-set context the model can reason over.
 *
 * `device.connected` is forwarded as the boolean `connected` flag in the
 * content body — separate from the five-state `state` so the model can
 * filter on either axis without parsing.
 */
export function buildConnectionChangedPayload(
  state: ConnectionState,
  device: DeviceSnapshot,
  activeSet: ActiveSetAtDisconnect | null,
): { meta: Record<string, string>; content: string } {
  const meta: Record<string, string> = {
    source: 'voltras',
    event_type: 'connection_changed',
    state,
  };
  if (state === 'disconnected') {
    if (device.disconnectedAt !== undefined) {
      meta.disconnected_at = device.disconnectedAt;
    }
    if (activeSet !== null) {
      meta.mid_set = 'true';
    }
  }
  if (state === 'connected' && !device.isStale) {
    // Tag fresh-data events: any 'connected' connection_changed where the
    // LiveState is non-stale represents either the original connect (no
    // prior disconnect) or the first push after a soft-reset reconnect
    // cleared the staleness flag.
    meta.refreshed = 'true';
  }

  const summary = buildConnectionChangedSummary(state, device, activeSet);
  const content = JSON.stringify({
    summary,
    device: {
      connected: device.connected,
      battery_percent: device.batteryPercent ?? null,
      weight_lbs: device.weightLbs ?? null,
      // VMCP-02.70: active_mode keys on the settings-update echo (= requested_mode);
      // training_mode retained as a deprecated alias (= requested).
      requested_mode: device.trainingMode ?? null,
      active_mode: activeMode(device),
      training_mode: device.trainingMode ?? null,
      damper_level: device.damperLevel ?? null,
      stale_since_disconnect: device.staleSinceDisconnect ?? null,
    },
    active_set_at_disconnect: state === 'disconnected' ? activeSet : null,
  });
  return { meta, content };
}

/**
 * Advisory attached to `device.get_state` / `bilateral.cascade` returns to
 * explain the delayed disconnect notice the agent is about to read.
 */
const DISCONNECT_NOTICE_TEXT =
  'Slot disconnected while idle since your last tool call. Surfacing the drop ' +
  'here because push channels were off. Verify the connection before loading ' +
  'the cable; this notice is delivered once.';

/**
 * Build the one-shot {@link PendingDisconnectNotice} the bridge stashes on a
 * disconnect while channels are off (VMCP-02.32). Reuses the same `device`
 * snapshot and pre-cascade `activeSet` inputs as
 * {@link buildConnectionChangedPayload} so the drained advisory mirrors the
 * `connection_changed` channel event's disconnect shape (state,
 * disconnected_at, mid-set context). Advisory only — no motor action.
 */
export function buildPendingDisconnectNotice(
  device: DeviceSnapshot,
  activeSet: ActiveSetAtDisconnect | null,
): PendingDisconnectNotice {
  return {
    event_type: 'connection_changed',
    state: 'disconnected',
    disconnected_at: device.disconnectedAt ?? null,
    mid_set: activeSet !== null,
    active_set_at_disconnect: activeSet,
    note: DISCONNECT_NOTICE_TEXT,
  };
}

/**
 * Build the meta + content for a `set_aborted_by_mode_revert` channel event
 * (Bug 22). Fired when the user requested a training mode (e.g., Rowing)
 * via session.start / set.start and the device autonomously reverted to a
 * different mode within the detection window. The bridge raises this
 * BEFORE it would otherwise call `client.startRecording()`, so the motor
 * never engages — the model can explain the safety abort to the user
 * without an unexpected load on the cable.
 *
 * `requested` and `actual` are the canonical TrainingMode names (the same
 * lookup `settingsToSnapshot` uses) so PT Claude's surface text reads
 * naturally without re-mapping enum values.
 */
export function buildSetAbortedByModeRevertPayload(
  requested: string,
  actual: string,
  timestampMs: number,
  sessionId: string | null,
): { meta: Record<string, string>; content: string } {
  const meta: Record<string, string> = {
    source: 'voltras',
    event_type: 'set_aborted_by_mode_revert',
    requested_mode: requested,
    actual_mode: actual,
    timestamp_ms: String(timestampMs),
  };
  if (sessionId !== null) {
    meta.session_id = sessionId;
  }
  const summary =
    `Set aborted: device reverted from ${requested} to ${actual}. ` +
    `Motor not engaged. Re-select ${requested} on the unit and retry.`;
  const content = JSON.stringify({
    summary,
    abort: {
      reason: 'mode_revert',
      requested_mode: requested,
      actual_mode: actual,
      timestamp_ms: timestampMs,
    },
    session_id: sessionId,
  });
  return { meta, content };
}

/**
 * Build the meta + content for a synthetic `settings_update` channel event.
 * Fires when the bridge observes a transition in a monitored device-setting
 * field (`damperLevel` from the settings-update echo; assist mode + chains
 * activity from the state dump).
 *
 * The content body carries a `__all` block snapshotting every known field
 * at emission time so consumers don't have to merge against a prior
 * settings_update — the same shape A4's runbook expected when filing
 * Bug 27.
 */
export interface SettingsUpdateAll {
  weightLbs?: number;
  trainingMode?: string;
  batteryPercent?: number;
  damperLevel?: number;
  assistMode?: number;
  /**
   * Active training-mode raw value from the last state dump. The bridge drops
   * transitional state dumps, so this field never carries a mid-mode-switch
   * value in a published payload.
   */
  trainingModeRaw?: number;
  /**
   * Effective chain target force at the cable in tenths of pounds, decoded by
   * the SDK from the state dump. Equals `min(chains, weight) × 10` (the device
   * caps chains at weight). For the user's chains setting in lbs prefer
   * `chainSettingLbs`.
   */
  chainTargetForceTenths?: number;
  /** Active weight in tenths of pounds from the state dump (mirrors `baseWeight × 10`). */
  weightLbsTenths?: number;
  /** Eccentric overload in tenths of percent from the state dump. */
  eccentricPercentTenths?: number;
  /**
   * User's chains setting in pounds (= what `set_chains` wrote, after the
   * firmware's silent chains≤weight cap), sourced from the settings-update
   * echo's `chains` field. On-device testing 2026-05-07 confirmed this
   * is reliable.
   */
  chainSettingLbs?: number;
  /**
   * User's inverse-chains setting in pounds, from the same settings-update echo
   * as `chainSettingLbs`. A WEIGHT, NOT A FLAG: inverse chains subtract
   * resistance through the concentric and add it through the eccentric, so a
   * set at 20 lbs of inverse chains is a different configuration from one at
   * 5 lbs, and both are the mechanical opposite of `chainSettingLbs`.
   */
  inverseChainSettingLbs?: number;
}

export type SettingsUpdateField =
  | 'damperLevel'
  | 'assistMode'
  | 'trainingModeRaw'
  // VMCP-02.40: chain + weight transitions now publish from the
  // settings-update echo under the user-facing field names. The state-dump-derived
  // `chainTargetForceTenths` / `weightLbsTenths` no longer emit per-field
  // settings_update channel events (they remain in the `__all` payload for
  // diagnostic context) — they're the firmware's lazily-computed
  // effective-force values and false-positive on mode-bounce transients.
  | 'chainSettingLbs'
  | 'weightLbs'
  | 'eccentricPercentTenths';

export function buildSettingsUpdatePayload(
  changedField: SettingsUpdateField,
  changedValue: number,
  all: SettingsUpdateAll,
): { meta: Record<string, string>; content: string } {
  const meta: Record<string, string> = {
    source: 'voltras',
    event_type: 'settings_update',
    changed_field: changedField,
    changed_value: String(changedValue),
  };
  if (all.damperLevel !== undefined) {
    meta.damper_level = String(all.damperLevel);
  }
  if (all.assistMode !== undefined) {
    meta.assist_mode = String(all.assistMode);
  }
  if (all.trainingModeRaw !== undefined) {
    meta.training_mode_raw = String(all.trainingModeRaw);
  }
  const summary = `${changedField} changed to ${changedValue}.`;
  const content = JSON.stringify({
    summary,
    changed: { field: changedField, value: changedValue },
    __all: {
      weight_lbs: all.weightLbs ?? null,
      training_mode: all.trainingMode ?? null,
      battery_percent: all.batteryPercent ?? null,
      damper_level: all.damperLevel ?? null,
      assist_mode: all.assistMode ?? null,
      training_mode_raw: all.trainingModeRaw ?? null,
      chain_target_force_tenths: all.chainTargetForceTenths ?? null,
      weight_lbs_tenths: all.weightLbsTenths ?? null,
      eccentric_percent_tenths: all.eccentricPercentTenths ?? null,
      chain_setting_lbs: all.chainSettingLbs ?? null,
      inverse_chain_setting_lbs: all.inverseChainSettingLbs ?? null,
    },
  });
  return { meta, content };
}

function buildConnectionChangedSummary(
  state: ConnectionState,
  _device: DeviceSnapshot,
  activeSet: ActiveSetAtDisconnect | null,
): string {
  if (state === 'connected') {
    return 'Voltra connected.';
  }
  if (state === 'disconnected') {
    if (activeSet === null) {
      return 'Voltra disconnected.';
    }
    const setIdShort = activeSet.set_id.slice(0, 8);
    const weight = activeSet.weight_lbs ?? 0;
    return `Voltra disconnected mid-set (rep ${activeSet.rep_count_so_far} of set ${setIdShort}, ${weight} lbs).`;
  }
  if (state === 'awaitingAcceptance') {
    return 'Voltra is waiting for the device to accept the connection; accept it on the device if it asks.';
  }
  return `Voltra ${state}.`;
}

/**
 * Build the meta + content for a `setting_coerced` channel event (F2+F3).
 *
 * Fires when the bridge correlates a recent setter return against a
 * subsequent state-dump / settings-update field value whose device value
 * differs from the user-requested value. The payload is advisory only —
 * per memory rule `feedback_no_force_stop_set_close.md` the bridge does
 * NOT retry the setter, disconnect, or otherwise auto-recover. It informs
 * PT Claude that the device silently rewrote a setting so the model can
 * explain the coercion to the user.
 *
 * Meta keys are XML attributes (strings only). Content JSON carries the
 * structured detail. `summary` is field-specific where helpful (see
 * `coercionSummaryFor`); unknown fields fall back to a generic phrasing.
 */
export interface CoercionSetContext {
  /**
   * Slot the coercion was observed on. The slot-scoped publisher already
   * folds this into the outgoing channel meta as `slot`, so the
   * payload-builder echoes the value into the content JSON's
   * `set_context.slot_id` (and into meta as `slot_id` for parity with the
   * other set/session id keys) so JSON-only consumers don't have to read
   * the wrapper attribute to attribute the event.
   */
  slotId: string;
  setId: string | null;
  sessionId: string | null;
}

export function buildSettingCoercedPayload(
  check: PendingCoercionCheck,
  deviceValue: number,
  now: number,
  device: DeviceSnapshot,
  context: CoercionSetContext,
): { meta: Record<string, string>; content: string } {
  const coercionDelta = deviceValue - check.requested;
  const coercionWindowMs = now - check.setterReturnedAt;
  const meta: Record<string, string> = {
    source: 'voltras',
    event_type: 'setting_coerced',
    field: check.field,
    requested_value: String(check.requested),
    device_value: String(deviceValue),
    source_setter: check.setterName,
    coercion_delta: String(coercionDelta),
    coercion_window_ms: String(coercionWindowMs),
    slot_id: context.slotId,
  };
  if (context.setId !== null) {
    meta.set_id = context.setId;
  }
  if (context.sessionId !== null) {
    meta.session_id = context.sessionId;
  }
  const summary = coercionSummaryFor(check, deviceValue, device);
  const content = JSON.stringify({
    summary,
    field: check.field,
    requested: check.requested,
    device: deviceValue,
    delta: coercionDelta,
    source_setter: check.setterName,
    coercion_window_ms: coercionWindowMs,
    set_context: {
      slot_id: context.slotId,
      set_id: context.setId,
      session_id: context.sessionId,
      weight_lbs: device.weightLbs ?? null,
      // VMCP-02.70: active_mode keys on the settings-update echo (= requested_mode);
      // training_mode retained as a deprecated alias (= requested).
      requested_mode: device.trainingMode ?? null,
      active_mode: activeMode(device),
      training_mode: device.trainingMode ?? null,
    },
  });
  return { meta, content };
}

/**
 * Pick a field-specific phrasing for the summary line. The eccentric +
 * assist + chains + weight branches name the safety constraint or behavior
 * the model can explain to the user; everything else falls back to the
 * generic phrasing per the design doc.
 */
function coercionSummaryFor(
  check: PendingCoercionCheck,
  deviceValue: number,
  device: DeviceSnapshot,
): string {
  switch (check.field) {
    case 'eccentricPercentTenths':
      return eccCoercionSummary(check, deviceValue, device);
    case 'chainTargetForceTenths':
      return chainsCoercionSummary(check, deviceValue, device);
    case 'weightLbsTenths':
      return `Device coerced weight ${tenthsToLbs(check.requested)} -> ${tenthsToLbs(deviceValue)} lbs after ${check.setterName}.`;
    case 'assistMode':
      return `Device coerced assist mode ${check.requested} -> ${deviceValue} after ${check.setterName}.`;
    case 'damperLevel':
      return `Device coerced damper level ${check.requested} -> ${deviceValue} after ${check.setterName}.`;
    default:
      return `Device coerced ${check.field} ${check.requested} -> ${deviceValue} after ${check.setterName}.`;
  }
}

function eccCoercionSummary(
  check: PendingCoercionCheck,
  deviceValue: number,
  _device: DeviceSnapshot,
): string {
  // Original 2026-05-11 capture hypothesized "assistMode=on enforces a
  // non-zero ecc floor" and we appended that to the summary when
  // device.assistMode === 2. Hardware re-validation 2026-05-11 evening
  // disproved this — vendor docs confirm assist mode is a mid-rep
  // automated spotter, unrelated to the ecc setpoint, and the original
  // 320 reading was a transient mid-cascade observation rather than a
  // sticky floor. We no longer claim a cause in the summary.
  const reqPct = check.requested / 10;
  const devPct = deviceValue / 10;
  return `Device coerced ecc ${reqPct}% -> ${devPct}% after ${check.setterName}.`;
}

function chainsCoercionSummary(
  check: PendingCoercionCheck,
  deviceValue: number,
  _device: DeviceSnapshot,
): string {
  return `Device coerced chains ${tenthsToLbs(check.requested)} -> ${tenthsToLbs(deviceValue)} lbs after ${check.setterName}.`;
}

function tenthsToLbs(tenths: number): number {
  return Number((tenths / 10).toFixed(1));
}

function round1(value: number): number {
  return Number(value.toFixed(1));
}

/**
 * Build the meta + content for a `weight_implied_mismatch` channel event
 * (VMCP-02.68). Fired at set finalize when the force-implied weight (median
 * concentric peak force ÷ the calibration constant) disagrees with the logged
 * header weight by more than the configured ratio. Advisory only — mirrors the
 * `setting_coerced` shape (no coercion, no rewrite of the stored weight). The
 * `calibration_note` flags that the implied weight rests on a single-session
 * force/lb constant so the model qualifies the claim to the user.
 */
export function buildWeightImpliedMismatchPayload(
  stored: StoredSet,
  result: WeightImpliedResult,
  slotId: string,
): { meta: Record<string, string>; content: string } {
  const impliedLbs = round1(result.impliedWeightLbs);
  const mismatchPct = round1(result.ratio * 100);
  const meta: Record<string, string> = {
    source: 'voltras',
    event_type: 'weight_implied_mismatch',
    set_id: stored.id,
    session_id: stored.sessionId,
    slot_id: slotId,
    header_weight_lbs: String(stored.weightLbs),
    implied_weight_lbs: String(impliedLbs),
    mismatch_pct: String(mismatchPct),
  };
  const content = JSON.stringify({
    summary: `Force-implied weight ${impliedLbs} lb disagrees with the logged header weight ${stored.weightLbs} lb by ${mismatchPct}% for set ${stored.id.slice(0, 8)}.`,
    header_weight_lbs: stored.weightLbs,
    implied_weight_lbs: impliedLbs,
    median_concentric_peak_force: round1(result.medianConcentricPeakForce),
    mismatch_pct: mismatchPct,
    rep_count: stored.reps.length,
    calibration_note:
      'Implied weight uses a single-cable-session force/lb constant; treat as advisory and re-calibrate per device / movement.',
    set_context: { slot_id: slotId, set_id: stored.id, session_id: stored.sessionId },
  });
  return { meta, content };
}

/**
 * Build the meta + content for a `bilateral_divergence` channel event
 * (VMCP-02.67). Fired when the reconciler pairs two opposite-slot set closes
 * whose rep counts differ by one or more. Scoped to the closing slot (`slot`
 * equals `slot_id`); `partner_slot_id` names the other side, and both sides'
 * session / set ids and counts ride along. `delta` is
 * `a.rep_count − b.rep_count` (signed).
 */
export function buildBilateralDivergencePayload(divergence: BilateralDivergence): {
  meta: Record<string, string>;
  content: string;
} {
  const { a, b, delta } = divergence;
  const meta: Record<string, string> = {
    source: 'voltras',
    event_type: 'bilateral_divergence',
    slot_id: a.slotId,
    partner_slot_id: b.slotId,
    session_id: a.sessionId,
    partner_session_id: b.sessionId,
    set_id: a.setId,
    partner_set_id: b.setId,
    rep_count: String(a.repCount),
    partner_rep_count: String(b.repCount),
    rep_count_delta: String(delta),
    weight_lbs: String(a.weightLbs),
  };
  const content = JSON.stringify({
    summary: `Bilateral rep-count mismatch at ${a.weightLbs} lb: slot ${a.slotId} logged ${a.repCount} reps vs slot ${b.slotId} ${b.repCount} (delta ${delta}).`,
    delta,
    weight_lbs: a.weightLbs,
    sides: [
      {
        slot_id: a.slotId,
        session_id: a.sessionId,
        set_id: a.setId,
        rep_count: a.repCount,
      },
      {
        slot_id: b.slotId,
        session_id: b.sessionId,
        set_id: b.setId,
        rep_count: b.repCount,
      },
    ],
  });
  return { meta, content };
}

/**
 * Build the meta + content for a `voice_input` channel event. Fired by the
 * voice listener after whisper.cpp returns a transcript for a detected
 * utterance. This is the primary signal PT Claude reads — the model
 * should treat the `transcript` body as a user utterance and decide whether
 * to act (mode change, weight change, set start) or simply respond verbally.
 *
 * `latencyMs` is wake-word-fire → transcript-resolved end-to-end. The
 * listener targets <2 s on Apple Silicon for `base.en`.
 */
export function buildVoiceInputPayload(
  transcript: string,
  latencyMs: number,
  sttModel: string,
  audioDurationMs: number,
): { meta: Record<string, string>; content: string } {
  const meta: Record<string, string> = {
    source: 'voltras',
    event_type: 'voice_input',
    latency_ms: String(latencyMs),
    stt_model: sttModel,
    audio_duration_ms: String(audioDurationMs),
  };
  const summary = `User said: "${transcript}"`;
  const content = JSON.stringify({
    summary,
    transcript,
    latency_ms: latencyMs,
    stt_model: sttModel,
    audio_duration_ms: audioDurationMs,
  });
  return { meta, content };
}

/** Which spoken form drove a local weight change. */
export type VoiceCommandKind = 'absolute' | 'relative' | 'undo';

/**
 * Build the meta + content for a `voice_command_applied` channel event
 * (VMCP-02.87). Fired when the listener recognized a weight command and wrote
 * it to the cable itself, with no model turn in between.
 *
 * The model must read this as "already done": re-issuing `device.set_weight`
 * would fight the athlete's voice. `previousLbs` is what the slot carried
 * before the write — the value a subsequent "cancel" reverts to. `clamped` is
 * true when a relative step ran into the 5-200 lb bound and was pinned to it.
 * `weightChangeWarning` carries the VW-170 under-tension caveat when the
 * change was made with the cable hot, and is null otherwise.
 */
export function buildVoiceCommandAppliedPayload(args: {
  slot: string;
  kind: VoiceCommandKind;
  lbs: number;
  previousLbs: number | null;
  transcript: string;
  clamped?: boolean;
  weightChangeWarning?: string | null;
}): { meta: Record<string, string>; content: string } {
  const { slot, kind, lbs, previousLbs, transcript, clamped = false } = args;
  const weightChangeWarning = args.weightChangeWarning ?? null;
  const meta: Record<string, string> = {
    source: 'voltras',
    event_type: 'voice_command_applied',
    slot,
    command: kind,
    weight_lbs: String(lbs),
    applied: 'true',
  };
  if (clamped) meta.clamped = 'true';
  const from = previousLbs === null ? '' : ` (from ${previousLbs} lb)`;
  const caveat = weightChangeWarning === null ? '' : ` ${weightChangeWarning}`;
  const summary =
    `Voice fast-path already set slot ${slot} to ${lbs} lb${from} on "${transcript}" — ` +
    `do NOT call device.set_weight for this.${caveat}`;
  const content = JSON.stringify({
    summary,
    slot,
    command: kind,
    weight_lbs: lbs,
    previous_lbs: previousLbs,
    transcript,
    clamped,
    applied: true,
    weightChangeWarning,
  });
  return { meta, content };
}

/** Why a recognized weight command changed nothing. */
export type VoiceCommandRejectReason =
  | 'no_weight_context'
  | 'no_connected_slot'
  | 'ambiguous_slot'
  | 'slot_not_connected'
  | 'out_of_range'
  | 'unknown_current_weight'
  | 'nothing_to_undo'
  | 'set_failed';

const COMMAND_REJECT_DETAIL: Record<VoiceCommandRejectReason, string> = {
  no_weight_context: 'the local weight fast-path is not wired in this server',
  no_connected_slot: 'no device is connected to any slot',
  ambiguous_slot: 'two slots are connected and the phrase named no side',
  slot_not_connected: 'the named side has no connected device',
  out_of_range: 'the requested weight is outside the device range (5-200 lb)',
  unknown_current_weight: 'the slot has not reported a weight yet, so a relative step has no base',
  nothing_to_undo: 'no local voice weight change has been made to revert',
  set_failed: 'the weight write to the device failed',
};

/**
 * Build the meta + content for a `voice_command_rejected` channel event
 * (VMCP-02.87). Fired when the parser recognized a weight command but the
 * fast-path declined to act. The transcript is ALSO published as an ordinary
 * `voice_input` alongside this, so the model can still handle the request —
 * this event exists so a declined command never looks like plain conversation
 * (the failure mode `deterministic_stop_unavailable` was added to close).
 */
export function buildVoiceCommandRejectedPayload(args: {
  transcript: string;
  reason: VoiceCommandRejectReason;
  slot?: string | undefined;
  detail?: string | undefined;
}): { meta: Record<string, string>; content: string } {
  const { transcript, reason, slot, detail } = args;
  const meta: Record<string, string> = {
    source: 'voltras',
    event_type: 'voice_command_rejected',
    reason,
    applied: 'false',
  };
  if (slot !== undefined) meta.slot = slot;
  const summary =
    `Voice weight command "${transcript}" was NOT applied — ${COMMAND_REJECT_DETAIL[reason]}. ` +
    'Handle it yourself if the athlete meant it.';
  const content = JSON.stringify({
    summary,
    transcript,
    reason,
    slot: slot ?? null,
    detail: detail ?? null,
    applied: false,
  });
  return { meta, content };
}

/**
 * Build the meta + content for an `idle_rep` channel event. Fires when the
 * bridge detects a rep boundary from the frame stream while no MCP set is
 * armed — i.e., the user completed a rep between two `set.start` calls.
 *
 * `entry` is the `IdleRep` just recorded on `LiveState`. `idleRepCount` is
 * the monotonic counter AFTER this rep (so `idleRepCount === 1` for the first
 * idle rep in a session window). The PT skill can compare `idleRepCount` to
 * `idleReps.length` from the session resource to detect buffer overflow.
 *
 * `vCon` and `rom` are null when the concentric phase had no movement samples
 * (unusual — typically means the rep boundary fired on a very short burst with
 * insufficient frames). The meta only includes them when non-null to avoid
 * "null" strings in attribute filtering.
 */
/**
 * Build the meta + content for an `idle_rep_summary` channel event (VMCP-02.11).
 * Replaces the per-occurrence `idle_rep` stream by default so the channel
 * doesn't drown in noise when the user rests between real sets.
 *
 * Emitted once per 5s window when at least one idle rep was observed during
 * the window. Empty windows are skipped (no zero-count summaries). The
 * verbose path (`session.start { verboseIdleReps: true }`) suppresses
 * summaries entirely.
 *
 * `count` is the number of idle reps detected in this window. `idleRepCount`
 * is the session-monotonic total AFTER this window (matches the resource
 * counter). `sinceMs` / `untilMs` bound the window in wall-clock ms; the
 * model can use them to attribute the count to a specific rest interval.
 * `windowMs` is the configured cadence (5000ms today; documented so a future
 * tuning is observable from the wire).
 */
export function buildIdleRepSummaryPayload(args: {
  slot: string;
  count: number;
  idleRepCount: number;
  sinceMs: number;
  untilMs: number;
  windowMs: number;
}): { meta: Record<string, string>; content: string } {
  const { slot, count, idleRepCount, sinceMs, untilMs, windowMs } = args;
  const meta: Record<string, string> = {
    source: 'voltras',
    event_type: 'idle_rep_summary',
    slot,
    count: String(count),
    idle_rep_count: String(idleRepCount),
  };
  const summary = `${count} idle rep${count === 1 ? '' : 's'} in last ${Math.round(windowMs / 1000)}s (no set armed). Session total idle: ${idleRepCount}.`;
  const content = JSON.stringify({
    summary,
    idle_rep_summary: {
      count,
      since_ms: sinceMs,
      until_ms: untilMs,
      window_ms: windowMs,
      slot,
    },
    idle_rep_count: idleRepCount,
  });
  return { meta, content };
}

/**
 * Build the meta + content for an `idle_rep_reclaimed` channel event (VW-185).
 *
 * Auto-arm adopts the reps that triggered it, which retroactively makes them
 * set work rather than idle work. When their `idle_rep_summary` (or verbose
 * `idle_rep`) has NOT gone out yet the bridge simply drops them from the
 * pending batch and the consumer never hears about them. When it has, the
 * count on the wire is already wrong and only a correcting event can fix it.
 *
 * `count` is how many previously-reported idle reps set `setId` adopted; the
 * consumer subtracts it from the idle total it accumulated for this session.
 * `idleRepCount` is the session-monotonic total AFTER the reclaim, so a
 * consumer can also just resynchronize to it.
 */
export function buildIdleRepReclaimedPayload(args: {
  slot: string;
  count: number;
  setId: string;
  idleRepCount: number;
}): { meta: Record<string, string>; content: string } {
  const { slot, count, setId, idleRepCount } = args;
  const meta: Record<string, string> = {
    source: 'voltras',
    event_type: 'idle_rep_reclaimed',
    slot,
    set_id: setId,
    count: String(count),
    idle_rep_count: String(idleRepCount),
  };
  const reps = `${count} idle rep${count === 1 ? '' : 's'}`;
  const summary = `${reps} already reported as idle now belong${count === 1 ? 's' : ''} to set ${setId.slice(0, 8)} (auto-armed). Session total idle: ${idleRepCount}.`;
  const content = JSON.stringify({
    summary,
    idle_rep_reclaimed: {
      count,
      set_id: setId,
      slot,
    },
    idle_rep_count: idleRepCount,
  });
  return { meta, content };
}

/**
 * Build the meta + content for a passive `rest_status` channel event
 * (VMCP-02.08). Emitted on a 15s cadence after `set_ended` (capped at
 * 5 minutes) so the PT skill can observe elapsed rest time without
 * blocking on `timer.wait` or polling.
 *
 * `elapsedSeconds` is the seconds since the originating `set_ended`
 * (0 on the initial emit, then 15, 30, ... up to `capSeconds`).
 * `setId` is the id of the set that just ended; the model uses it to
 * attribute the rest period to a specific set. `final` is `true` only
 * on the terminal emit at the cap — the skill can use it to surface
 * "long rest" coaching or simply stop expecting more rest_status events.
 */
export function buildRestStatusPayload(args: {
  slotId: string;
  setId: string;
  elapsedSeconds: number;
  capSeconds: number;
  final: boolean;
}): { meta: Record<string, string>; content: string } {
  const { slotId, setId, elapsedSeconds, capSeconds, final } = args;
  const meta: Record<string, string> = {
    source: 'voltras',
    event_type: 'rest_status',
    slot: slotId,
    set_id: setId,
    elapsed_seconds: String(elapsedSeconds),
  };
  if (final) {
    meta.final = 'true';
  }
  const summary = final
    ? `Rest reached cap (${capSeconds}s elapsed since set ${setId.slice(0, 8)}). No further rest_status events for this set.`
    : `Resting: ${elapsedSeconds}s elapsed since set ${setId.slice(0, 8)}.`;
  const content = JSON.stringify({
    summary,
    rest_status: {
      slot: slotId,
      set_id: setId,
      elapsed_seconds: elapsedSeconds,
      cap_seconds: capSeconds,
      final,
    },
  });
  return { meta, content };
}

export function buildIdleRepPayload(
  entry: IdleRep,
  idleRepCount: number,
): { meta: Record<string, string>; content: string } {
  // `vCon` and `rom` are both already in fitness units — WA returns m/s and
  // metres now that the bridge converts `WorkoutSample.velocity` and
  // `.position` once (VW-160 / WA 2.0.0) — so this only rounds.
  const vConMps = entry.vCon !== null ? roundMps(entry.vCon) : null;
  const romM = entry.rom;
  const meta: Record<string, string> = {
    source: 'voltras',
    event_type: 'idle_rep',
    slot: entry.slot,
    idle_rep_count: String(idleRepCount),
  };
  if (vConMps !== null) {
    meta.v_con = vConMps.toFixed(3);
  }
  const summary =
    vConMps !== null
      ? `Idle rep detected (no set armed): ${vConMps.toFixed(2)} m/s mean conc. Total idle: ${idleRepCount}.`
      : `Idle rep detected (no set armed): no velocity data. Total idle: ${idleRepCount}.`;
  const content = JSON.stringify({
    summary,
    idle_rep: {
      ts: entry.ts,
      v_con: vConMps,
      rom: romM,
      slot: entry.slot,
    },
    idle_rep_count: idleRepCount,
  });
  return { meta, content };
}

/**
 * Build the meta + content for a `voltras_available` channel event
 * (VMCP-02.19). Fires from the passive scanner when one or more Voltras
 * appear in the BLE scan results that weren't there on the prior tick.
 * Advisory only — the agent decides whether to call `device.connect`.
 *
 * Meta keys are XML attributes (strings only). `content` JSON carries
 * the structured detail (device id list, optional RSSI map).
 */
export function buildVoltrasAvailablePayload(
  devices: ReadonlyArray<{ id: string; rssi?: number }>,
): {
  meta: Record<string, string>;
  content: string;
} {
  const ids = devices.map((d) => d.id);
  const meta: Record<string, string> = {
    source: 'voltras',
    event_type: 'voltras_available',
    device_count: String(devices.length),
    device_ids: ids.join(','),
  };
  const rssiByDeviceId: Record<string, number> = {};
  for (const d of devices) {
    if (d.rssi !== undefined) rssiByDeviceId[d.id] = d.rssi;
  }
  const summary =
    devices.length === 1
      ? `Voltra ${ids[0]} is now reachable. Use device.connect to bind it to a slot.`
      : `${devices.length} Voltras are now reachable: ${ids.join(', ')}. Use device.connect to bind each to a slot.`;
  const content = JSON.stringify({
    summary,
    device_ids: ids,
    rssi_by_device_id: rssiByDeviceId,
  });
  return { meta, content };
}

/**
 * Build the meta + content for a `deterministic_stop_triggered` channel event
 * (VMCP-02.78). Fired by the voice safety fast-path when it hears an emergency
 * phrase and unloads the cable directly — without waiting on the LLM. The event
 * exists so PT Claude stays coherent: it learns the cable was already unloaded
 * (`unloaded: true`) and must NOT re-issue `device.unload`.
 *
 * `predicateReason` is why the fast-path fired (`active_set` while a set was
 * armed, or `loaded` when the cable carried tension). `setId` is present only
 * when the stop interrupted an armed set — omitted from meta when null so
 * attribute filtering never sees a "null" string.
 *
 * One event per unloaded slot (VMCP-02.86), so each carries its own `slot` for
 * bilateral disambiguation. `trigger` says why THIS slot was cut: `warranted`
 * when its own predicate fired, `bilateral_sweep` when it was cut alongside a
 * warranted slot because "stop" on a bilateral rig means both cables.
 */
export function buildDeterministicStopTriggeredPayload(args: {
  slot: string;
  setId: string | null;
  matchedPhrase: string;
  predicateReason: string;
  trigger?: 'warranted' | 'bilateral_sweep';
  /** Whether the device reported the release; an unconfirmed one is never called unloaded. */
  release?: 'confirmed' | 'unconfirmed';
}): { meta: Record<string, string>; content: string } {
  const { slot, setId, matchedPhrase, predicateReason } = args;
  const trigger = args.trigger ?? 'warranted';
  const release = args.release ?? 'confirmed';
  const unloaded = release === 'confirmed';
  const meta: Record<string, string> = {
    source: 'voltras',
    event_type: 'deterministic_stop_triggered',
    slot,
    matched_phrase: matchedPhrase,
    predicate_reason: predicateReason,
    trigger,
    unloaded: unloaded ? 'true' : 'unconfirmed',
  };
  if (setId !== null) {
    meta.set_id = setId;
  }
  const scope =
    trigger === 'bilateral_sweep' ? `slot ${slot}, cut with the warranted side` : `slot ${slot}`;
  const outcome = unloaded
    ? 'cable unloaded'
    : 'unload sent but the device did not confirm the release; check the cable, and call device.unload to retry';
  const summary = `Emergency stop: heard "${matchedPhrase}" — ${outcome} (${scope}).`;
  const content = JSON.stringify({
    summary,
    slot,
    set_id: setId,
    matched_phrase: matchedPhrase,
    predicate_reason: predicateReason,
    trigger,
    unloaded,
    release,
  });
  return { meta, content };
}

/** One unit's part in a stall release: confirmed, unconfirmed, a failed write, or offline. */
export interface StallReleaseSide {
  slot: string;
  outcome: 'confirmed' | 'unconfirmed' | 'failed' | 'offline';
}

/**
 * Build the meta + content for a `stall_released` channel event (VW-1004).
 * Fired once the server has unloaded a lifter stuck under a loaded bar, after
 * every unit on the bar has answered. `released` is `true` only when every
 * unit confirmed; anything else is said loudly, with the unit's own controls
 * named as the way out.
 */
export function buildStallReleasedPayload(args: {
  setId: string;
  stalledMs: number;
  sides: StallReleaseSide[];
}): { meta: Record<string, string>; content: string } {
  const { setId, stalledMs, sides } = args;
  const released = sides.every((side) => side.outcome === 'confirmed');
  const unconfirmed = sides.filter((side) => side.outcome !== 'confirmed').map((s) => s.slot);
  const seconds = (stalledMs / 1000).toFixed(1);
  const summary = released
    ? `Stall release: the lifter was stuck under the bar for ${seconds} s; every unit on the bar released.`
    : `Stall release NOT confirmed on ${unconfirmed.join(', ')}: the cable may still be loaded. ` +
      "Tell the lifter to use the unit's own controls now, then call bilateral.unload or device.unload.";
  const meta: Record<string, string> = {
    source: 'voltras',
    event_type: 'stall_released',
    set_id: setId,
    released: released ? 'true' : 'unconfirmed',
  };
  const content = JSON.stringify({
    summary,
    set_id: setId,
    stalled_ms: stalledMs,
    released,
    sides,
  });
  return { meta, content };
}

/** Why a matched safety phrase cut nothing. */
export type StopUnavailableReason =
  | 'no_safety_context'
  | 'no_connected_slot'
  | 'evaluate_failed'
  | 'not_warranted';

const STOP_UNAVAILABLE_DETAIL: Record<StopUnavailableReason, string> = {
  no_safety_context: 'the deterministic stop path is not wired in this server',
  no_connected_slot: 'no device is connected to any slot',
  evaluate_failed: 'the per-slot safety check could not be evaluated',
  not_warranted: 'no connected slot reads as mid-set or loaded',
};

/**
 * Build the meta + content for a `deterministic_stop_unavailable` channel event
 * (VMCP-02.86). Fired when a safety phrase DID match but no cable was cut.
 *
 * This event exists because the absence of one hid a critical bug: the matched
 * phrase used to fall through to a bare `voice_input`, indistinguishable from
 * ordinary speech, so a stop that targeted a slot with no device looked exactly
 * like conversation. The fast-path still forwards the transcript so the model
 * can answer conversationally — this rides alongside it as the loud signal that
 * the deterministic path declined.
 */
export function buildDeterministicStopUnavailablePayload(args: {
  matchedPhrase: string;
  transcript: string;
  reason: StopUnavailableReason;
  slots: { slot: string; reason: string }[];
}): { meta: Record<string, string>; content: string } {
  const { matchedPhrase, transcript, reason, slots } = args;
  const meta: Record<string, string> = {
    source: 'voltras',
    event_type: 'deterministic_stop_unavailable',
    matched_phrase: matchedPhrase,
    reason,
    unloaded: 'false',
  };
  // Only meaningful as a filter key when a single slot was in play; a joined
  // list would break attribute matching for bilateral consumers.
  if (slots.length === 1) meta.slot = slots[0].slot;
  const summary =
    `Safety phrase "${matchedPhrase}" matched but NO cable was unloaded — ` +
    `${STOP_UNAVAILABLE_DETAIL[reason]}. Check device state and call device.unload if the athlete is loaded.`;
  const content = JSON.stringify({
    summary,
    matched_phrase: matchedPhrase,
    transcript,
    reason,
    evaluated_slots: slots,
    unloaded: false,
  });
  return { meta, content };
}

/**
 * Phase of one isometric hold, in the order they fire: the athlete is set
 * (`ready`), pulls (`go`), is at max and holding through the plateau window
 * (`hold`), then releases (`stop`).
 */
export type IsometricPhase = 'ready' | 'go' | 'hold' | 'stop';

const ISOMETRIC_PHASE_CUE: Record<IsometricPhase, string> = {
  ready: 'get set',
  go: 'pull now',
  hold: 'hold max',
  stop: 'stop and release',
};

export interface IsometricPhasePayloadInput {
  phase: IsometricPhase;
  /** 1-indexed hold number within the run; 1 for a single-hold call. */
  trial: number;
  holdMs: number;
  side?: 'left' | 'right' | undefined;
  label?: string | undefined;
}

/**
 * Build the meta + content for an `isometric_phase` channel event (VW-154).
 *
 * An isometric hold is timed by the server but performed by a human, and the
 * 2026-08-01 bench had no signal for when to pull and when to release — the
 * measurement window opened and closed silently. These four pushes carry the
 * go/stop signalling so a dashboard or a cue surface can deliver it. This
 * builder speaks no words itself: the summary is text on the channel.
 *
 * `slot` and `at` are NOT set here — the slot-scoped publisher injects both
 * into meta on publish, as it does for every slot-scoped event.
 */
export function buildIsometricPhasePayload(input: IsometricPhasePayloadInput): {
  meta: Record<string, string>;
  content: string;
} {
  const meta: Record<string, string> = {
    source: 'voltras',
    event_type: 'isometric_phase',
    phase: input.phase,
    trial: String(input.trial),
    hold_ms: String(input.holdMs),
    ...(input.side !== undefined ? { side: input.side } : {}),
  };
  const subject =
    input.label !== undefined ? `${input.label}, hold ${input.trial}` : `hold ${input.trial}`;
  const content = JSON.stringify({
    summary: `Isometric ${subject}: ${ISOMETRIC_PHASE_CUE[input.phase]}.`,
    isometric: {
      phase: input.phase,
      trial: input.trial,
      hold_ms: input.holdMs,
      side: input.side ?? null,
      label: input.label ?? null,
    },
  });
  return { meta, content };
}

/**
 * What an isometric assessment concluded about a left/right difference.
 *
 * `meaningful` — the between-limb percentage exceeds this athlete's own
 * intra-limb CV on the same test, so it is larger than the measurement's own
 * spread (`computeImbalance`'s `real`).
 * `flagged` — a difference was measured but sits inside that CV: worth showing,
 * not worth concluding from.
 *
 * `null` (not a member here) is the third answer and means no verdict at all:
 * a side produced fewer than 2 valid trials, the run was single-sided, or the
 * setup gate withheld it.
 */
export type IsometricVerdict = 'flagged' | 'meaningful';

/** One side's contribution to an `isometric_result`. */
export interface IsometricResultSide {
  /** The limb, or `null` for a single-sided run that declared none. */
  side: 'left' | 'right' | null;
  slot: string;
  /** Mean of the side's best two valid trials, lbs; null under 2 valid trials. */
  peakForceLbs: number | null;
}

export interface IsometricResultPayloadInput {
  /** The tool that produced this, e.g. `isometric.measure_imbalance`. */
  tool: string;
  sides: readonly IsometricResultSide[];
  asymmetryPct: number | null;
  verdict: IsometricVerdict | null;
  /** Why that verdict, in the assessment's own words. */
  reason: string;
  /** The setup-geometry gate's answer (VW-284), when the run ran one. */
  comparability?: string | undefined;
  /** Why the setup gate said that, when it has something to say. */
  setupReason?: string | undefined;
  /** When the assessment finished, ms since epoch — the card's dwell clock. */
  occurredAt: number;
}

/**
 * Build the meta + content for an `isometric_result` channel event (VW-264).
 *
 * The `isometric_phase` events walk the athlete through a hold; nothing told
 * them what the hold MEASURED. The tool result goes back to the MCP client
 * only, so a lifter standing at the rig learned their own asymmetry from a
 * spoken cue the model chose to give, or not at all. This carries the finished
 * numbers onto the same push surface the phases already ride.
 *
 * Fitness units only — per-side peak force in lbs and a percentage. No device
 * value, register or command code is derivable from any of it.
 *
 * `slot` is deliberately NOT set, and the slot-scoped publisher is not used: a
 * bilateral result spans two slots and stamping it with either one would
 * misattribute the other side. Each side names its own slot inside the payload.
 * See docs/push-events.md's slot-exception list.
 */
export function buildIsometricResultPayload(input: IsometricResultPayloadInput): {
  meta: Record<string, string>;
  content: string;
} {
  const meta: Record<string, string> = {
    source: 'voltras',
    event_type: 'isometric_result',
    tool: input.tool,
    ...(input.verdict !== null ? { verdict: input.verdict } : {}),
    ...(input.comparability !== undefined ? { comparability: input.comparability } : {}),
  };
  const content = JSON.stringify({
    summary: `${input.tool}: ${input.reason}`,
    isometric_result: {
      tool: input.tool,
      sides: input.sides.map((side) => ({
        side: side.side,
        slot: side.slot,
        peakForceLbs: side.peakForceLbs === null ? null : round1(side.peakForceLbs),
      })),
      asymmetryPct: input.asymmetryPct === null ? null : round1(input.asymmetryPct),
      verdict: input.verdict,
      reason: input.reason,
      comparability: input.comparability ?? null,
      setupReason: input.setupReason ?? null,
      occurredAt: input.occurredAt,
    },
  });
  return { meta, content };
}

export interface CoachLinePayloadInput {
  /** Exactly the sentence that was spoken. */
  text: string;
  /** The cue category that produced it, or `speak` for a `system.speak` call. */
  source: string;
  /** When it was spoken, ms since epoch — the wall caption's dwell clock. */
  occurredAt: number;
}

/**
 * Build the meta + content for a `coach_line` channel event (VW-289).
 *
 * The lifter hears a coaching line once, from across the room, over whatever
 * else is playing. This puts the same sentence on the push surface so the wall
 * can caption it — a missed cue becomes readable instead of gone.
 *
 * No `slot`: a spoken line is addressed to the person, not to a device. Both
 * `system.speak` and the cue emitter reach this through the single `speak()`
 * they share, so one utterance is one event.
 */
export function buildCoachLinePayload(input: CoachLinePayloadInput): {
  meta: Record<string, string>;
  content: string;
} {
  const meta: Record<string, string> = {
    source: 'voltras',
    event_type: 'coach_line',
    line_source: input.source,
  };
  const content = JSON.stringify({
    summary: `spoken (${input.source}): ${input.text}`,
    coach_line: {
      text: input.text,
      source: input.source,
      occurredAt: input.occurredAt,
    },
  });
  return { meta, content };
}

/**
 * Build the meta + content for a `lease_lost` channel event (VMCP-01.65).
 *
 * Fired when a multi-step device write re-checked the write-lease after an
 * await and found the epoch had moved — another client took the device. The
 * writes that had not been issued yet never fire, and this is what tells the
 * losing session why its call stopped partway.
 *
 * `slot` and `at` are NOT set here — the slot-scoped publisher injects both
 * into meta on publish, as it does for every slot-scoped event.
 */
export function buildLeaseLostPayload(input: { tool: string; slot: string }): {
  meta: Record<string, string>;
  content: string;
} {
  const meta: Record<string, string> = {
    source: 'voltras',
    event_type: 'lease_lost',
    tool: input.tool,
  };
  const content = JSON.stringify({
    summary:
      `${input.tool} stopped partway on slot ${input.slot}: another client took the device ` +
      'write-lease. The remaining device writes were NOT issued.',
    tool: input.tool,
    slot: input.slot,
  });
  return { meta, content };
}

export interface ReturnWindowSetPayloadInput {
  setId: string;
  /** The live mode the set opened in. */
  mode: string;
  /** The last day of the open return window. */
  windowEndsOn: string;
}

/**
 * Build the meta + content for a `return_window_set` channel event (VW-1024).
 *
 * Fired once when a set the server did not start (auto-arm, guided load) opens in a mode the
 * return window holds back. The set is recorded as usual: the lifter is already pulling, so
 * nothing is refused or dropped. This is how the coach hears about it.
 */
export function buildReturnWindowSetPayload(input: ReturnWindowSetPayloadInput): {
  meta: Record<string, string>;
  content: string;
} {
  const meta: Record<string, string> = {
    source: 'voltras',
    event_type: 'return_window_set',
    set_id: input.setId,
  };
  const content = JSON.stringify({
    summary:
      `A set opened in ${input.mode} on the lifter's own start, inside the return window that ` +
      `ends ${input.windowEndsOn}. It is being recorded. Steer back to the return-window load.`,
    set_id: input.setId,
    mode: input.mode,
    window_ends_on: input.windowEndsOn,
  });
  return { meta, content };
}
