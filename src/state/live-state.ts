// In-memory live state for voltras-mcp.
//
// `LiveState` is the synchronous, pure-data collector that backs the three
// MCP resources (`voltra://device/current`, `voltra://session/active`,
// `voltra://set/active`) and the `set.live_metrics` polling fallback. It owns
// no I/O — the event-bridge (Task 09) feeds it from SDK callbacks, and the
// resource handlers (Task 11+) read from it via the `snapshot*` methods.
//
// Behavior contracts encoded here:
//   * Battery coercion: SDK reports `battery: number | null`, but the JSON
//     output schema for `DeviceSnapshot` allows only `number | undefined`. The
//     `applySettings` mutator coerces `null → undefined` so a stray null can
//     never escape into a tool/resource result. (Critic FIX #6.)
//   * Stale-rep drop: any `appendRep` call after `endSet` is silently ignored
//     so disconnect-induced stragglers never mutate a set the server has
//     already considered finalized. (EC-11.)
//   * Snapshot independence: every `snapshot*` method returns a fresh shallow
//     copy with cloned arrays where applicable, so callers cannot mutate
//     internal state through the returned reference.
//   * `rssi` is intentionally absent from `DeviceSnapshot` until Task 10
//     confirms the SDK getter — see critic FIX in critic-report.md.
//
// The `applySettings` signature uses `Partial<DeviceSnapshot>` for the input
// rather than the SDK's settings type so the caller (event-bridge) can keep
// SDK-shape conversion at its own seam.
import type { InProgressEvent, SetSummaryEvent, SummaryEvent } from '@voltras/node-sdk';
import type { Rep, Set as AnalyticsSet, WorkoutSample } from '@voltras/workout-analytics';
import {
  createSet,
  createRep,
  addSampleToSet,
  completeSet,
  getPhaseMeanVelocity,
  getPhaseRangeOfMotion,
} from '@voltras/workout-analytics';

import type { SetRiskReading } from '../analytics/set-risk.js';
import type { RepSource } from '../config.js';
import type { MovementClass } from '../exercises/movement-class.js';
import type { TrainingModeName } from '../schemas/common.js';
import type { ResolvedWatchConfig } from '../schemas/set.js';
import type { ArmDefaults, ArmDefaultsSource } from './arm-defaults.js';
import { DEVICE_SILENT_AFTER_SERVER_REPS, deviceRepCount } from './device-rep-count.js';
import type { BarCount } from './bar-count.js';
import { purposeStatedFields, setPurposeFields } from '../store/set-purpose.js';
import type {
  JsonObject,
  SetPurpose,
  StoredLimb,
  StoredPreSessionCarbs,
  StoredSide,
} from '../store/types.js';

/** Latest known device-level state. All fields are best-effort snapshots. */
export interface DeviceSnapshot {
  connected: boolean;
  /**
   * Last-known BLE device id (e.g. `"V-097082"`). Captured from the SDK's
   * `client.connectedDeviceId` on the first `onConnectionStateChange('connected')`
   * after a connect, then preserved across the soft-reset disconnect window so
   * `voltra://device/{slot}/current` and `device.get_state` can both surface
   * which device was last bound to this slot even while `client` itself has
   * been swapped to a fresh `VoltraClient` by `resetPrimarySlot`.
   */
  deviceId?: string;
  weightLbs?: number;
  trainingMode?: TrainingModeName;
  batteryPercent?: number;
  /** Damper resistance level (0-9). SDK 0.7.0 Bug 17 fix preserves this
   *  across reconnect; populated via `applySettings` on the `onSettingsUpdate`
   *  path and replayed from `client.settings` at connect time (D4). */
  damperLevel?: number;
  /** ISO timestamp of the last connection drop, when one is known. */
  disconnectedAt?: string;
  /**
   * A connect is in flight and the device has not accepted it yet. A first
   * pairing waits on the lifter to accept on the device, so this is what the
   * dashboard and `device.get_state` show while that prompt is up.
   */
  awaitingAcceptance?: true;
  /**
   * Assist-mode raw value from the last state dump (Bug 26). Reported as the
   * device gives it; the device distinguishes assist-off from a device-idle
   * sentinel. Absent until the first state dump has been received.
   */
  assistMode?: number;
  /**
   * Active training mode raw value from the last state dump. NOT the applied
   * training mode — it reports engagement, and cannot represent Damper; see
   * `active-mode.ts` for why `active_mode` does not key on it. Distinct from
   * {@link trainingMode} above, which is the string form sourced from the
   * settings-update echo. Absent until the first state dump has fired.
   */
  trainingModeRaw?: number;
  /**
   * Effective chain target force at the cable in tenths of pounds, decoded by
   * the SDK from the state dump. Equals `min(chains, weight) × 10` — the
   * device silently caps chain setting at the active weight. For the user's
   * chains setting in lbs prefer {@link chainSettingLbs} (sourced from the
   * settings-update echo).
   */
  chainTargetForceTenths?: number;
  /**
   * Active weight setting in tenths of pounds, decoded by the SDK from the
   * state dump. Mirrors the echo's `baseWeight` × 10. Zero in
   * non-WeightTraining modes.
   */
  weightLbsTenths?: number;
  /**
   * Eccentric overload setting in tenths of percent, decoded by the SDK from
   * the state dump. Mirrors the echo's `eccentric` × 10.
   */
  eccentricPercentTenths?: number;
  /**
   * User's chains setting in pounds, sourced from the settings-update echo's
   * `chains` field on `onSettingsUpdate`. This is the value the firmware
   * accepted after its silent chains≤weight cap (e.g., a `set_chains(60)`
   * write against weight=50 surfaces here as 50). On-device testing
   * 2026-05-07 confirmed this matches the user's most recent post-cap
   * setting and is reliable.
   */
  chainSettingLbs?: number;
  /**
   * User's inverse-chains setting in pounds, sourced from the settings-update
   * echo's `inverseChains` field on `onSettingsUpdate`. Same provenance as
   * {@link chainSettingLbs} and preferred for the same reason: it is the
   * value the firmware accepted, not a lazily-recomputed state-dump figure.
   *
   * A WEIGHT, NOT A FLAG. Inverse chains REDUCE resistance through the
   * concentric and ADD it through the eccentric — mechanically the opposite
   * of {@link chainSettingLbs} — and the device takes a magnitude in lbs
   * (`setInverseChains(lbs)`, 0-100). Two sets are not the same
   * configuration merely because both have inverse chains "on".
   */
  inverseChainSettingLbs?: number;
  /**
   * ISO timestamp set on disconnect and cleared on the first device push
   * after the next reconnect. Consumers can read this to know the rest of
   * the snapshot is the LAST KNOWN value from before the disconnect rather
   * than freshly-confirmed data. Soft-reset semantics: `slot-manager`'s
   * `resetPrimarySlot` no longer wipes LiveState — it marks the snapshot
   * stale and the bridge clears the flag once a real push lands.
   */
  staleSinceDisconnect?: string;
  /**
   * Convenience boolean mirroring `staleSinceDisconnect !== undefined`.
   * Lets `channel-payloads` and resource-shape consumers branch on
   * staleness without re-reading the timestamp.
   */
  isStale?: boolean;
}

/**
 * Compact mid-set context carried on a {@link PendingDisconnectNotice}.
 * Structurally identical to `channel-payloads`' `ActiveSetAtDisconnect` so
 * the notice reads with the same shape as the `connection_changed` channel
 * event's `active_set_at_disconnect` block.
 */
export interface DisconnectNoticeActiveSet {
  set_id: string;
  rep_count_so_far: number;
  weight_lbs: number | null;
  training_mode: string | null;
}

/**
 * One-shot advisory recorded when the bridge marks a slot disconnected while
 * channels are off (VMCP-02.32). Drained onto the next relevant tool return
 * (`device.get_state`, `bilateral.cascade`) so the agent learns of a drop it
 * would otherwise have received as a `connection_changed` channel event —
 * before it drives the cable. Modelled on `buildConnectionChangedPayload`
 * semantics (state, disconnected_at, mid-set context) so the agent parses a
 * familiar shape. Purely advisory: the bridge never force-stops sets or
 * auto-recovers.
 */
export interface PendingDisconnectNotice {
  event_type: 'connection_changed';
  state: 'disconnected';
  disconnected_at: string | null;
  mid_set: boolean;
  active_set_at_disconnect: DisconnectNoticeActiveSet | null;
  note: string;
}

/** Active session metadata. `setIds` accumulates as sets close. */
export interface ActiveSession {
  sessionId: string;
  startedAt: string;
  exerciseId?: string;
  exerciseName?: string;
  setIds: string[];
  status: 'active' | 'ended';
  disconnectedAt?: string;
  /**
   * Marks sessions the bridge minted on the user's behalf (vs sessions
   * explicitly started via `session.start`). Today only the guided-load
   * Phase 1g bootstrap auto-creates a session; the tag exists so the
   * `device.exit_guided_load` reap path can distinguish "tear down my own
   * scaffold" from "leave the explicit session alone" without string-
   * matching on `exerciseName`. F8 (VMCP-01.24).
   */
  autoCreatedBy?: 'guided_load';
  /**
   * Debug opt-in: when true, the bridge emits an `idle_rep` channel event
   * for every individual idle rep detected during this session (legacy
   * behavior). When false/undefined (default), the bridge accumulates idle
   * reps and emits a single `idle_rep_summary` event every 5s. The flag is
   * scoped to the session lifetime — `session.end` (which calls
   * `endSession`) drops the entire ActiveSession so the next session-start
   * gets a fresh default. VMCP-02.11.
   */
  verboseIdleReps?: boolean;
  /**
   * The session's DEFAULT lifter label (VW-169). Sets started on this session
   * inherit it; `set.start`'s own `lifter` overrides it for one set. Absent
   * means the owner, and `session.set_lifter { lifter: null }` puts it back.
   *
   * Mutable mid-session on purpose — a guest works in for one exercise and
   * hands the rig back — and, like `exerciseId`, it is snapshotted at set
   * start so relabelling never rewrites a set already under way.
   */
  lifter?: string;
  /**
   * Optional self-reported pre-session carb context (VW-307), set once at
   * `session.start`. Snapshotted here (like `lifter`/`exerciseId`) so
   * `session.end`'s re-put of the session row carries it forward instead of
   * nulling it out — the DB is not re-read at end.
   */
  preSessionCarbs?: StoredPreSessionCarbs;
}

/** Active set with its live rep buffer. `endedAt`/`partialReason` set on close. */
export interface ActiveSet {
  setId: string;
  sessionId: string;
  startedAt: string;
  reps: Rep[];
  status: 'active' | 'ended' | 'partial';
  endedAt?: string;
  /**
   * Why the set ended in something other than a graceful tool call.
   *   * `'disconnect'`    — connection drop cascade
   *   * `'session_end'`   — explicit `session.end` cascade
   *   * `'device_signal'` — historical: device-driven close
   *     (`onSetSummary` lands on an active set in WT/RB/Damper). The
   *     F14/F15 rewrite treats this as the canonical natural close (not
   *     partial). Retained here for any callers that still pass it for
   *     historical reasons.
   *   * `'inactivity_timeout'` — no SDK activity (in-progress / per-rep /
   *     set-summary) on the active set for `SET_INACTIVITY_TIMEOUT_MS`;
   *     bridge watchdog finalized as partial. The user truly abandoned the
   *     set; the bridge force-closes to free resources. Safety net for
   *     modes that don't emit a per-set close marker (rowing, iso,
   *     custom-curves) AND for any mode where the user walks away.
   *   * `'guided_load_exited'` — `device.exit_guided_load` reaped the
   *     auto-created set the Phase 1g bootstrap had minted on `armed`.
   *     F4 (VMCP-01.19) — closes the 93s inactivity_timeout leak that
   *     followed every guided-load demo.
   */
  partialReason?:
    | 'disconnect'
    | 'session_end'
    | 'device_signal'
    | 'inactivity_timeout'
    | 'guided_load_exited';
  /**
   * Marks a set the guided-load bootstrap minted on the user's behalf (the
   * set-level twin of {@link ActiveSession.autoCreatedBy}). Such a set is
   * created at `armed` time, before the guided-load target weight has
   * propagated via `settings_update`, so its `set.start` device snapshot
   * holds a stale (pre-target) `weightLbs`. `finalizeSet` reads this tag to
   * re-snapshot the device live at close — for the natural device-signal
   * close, not just the `guided_load_exited` reap — so the persisted set
   * header reflects the weight the reps were actually performed at rather
   * than the pre-armed value. VMCP-02.57.
   *
   * `'idle_rep'` marks the VW-164 auto-arm: the lifter started working with a
   * session open and no set armed, so the bridge opened one on the first idle
   * rep. Its start snapshot is taken at that rep, not before, so it needs no
   * re-snapshot at close.
   */
  autoCreatedBy?: 'guided_load' | 'idle_rep';
  /**
   * How many of {@link reps} the set ADOPTED at arm time rather than recorded
   * (VW-182). Written once by {@link LiveState.adoptIdleTail} from the tail it
   * actually moved; absent on every set that adopted nothing.
   *
   * This is not a second opinion about which reps are real — every rep in
   * `reps` is real and counts identically everywhere, including the persisted
   * row, which never sees this field. It records the one thing `reps.length`
   * cannot express: the boundary between reps the lifter performed BEFORE this
   * set existed and reps performed under it. The pre-first-rep header refresh
   * needs that boundary, because "has reps" was standing in for "the lifter has
   * started" and auto-arm pulled the two apart.
   */
  adoptedRepCount?: number;
  /**
   * When `set.start` upgraded this auto-armed set in place (VW-180) — the
   * agent attaching its warm-up flag and watch config to a set the lifter had
   * already begun. Present ⇒ the upgrade has happened; a second `set.start`
   * is refused as `SET_ALREADY_ACTIVE`, because by then the caller is asking
   * for a new set rather than for the one in front of them.
   */
  upgradedAt?: string;
  /**
   * Where the server-applied watch on an auto-armed set came from (VW-718). Written
   * once by {@link LiveState.applyArmDefaults}; absent when nothing was applied.
   */
  armDefaultsSource?: ArmDefaultsSource;
  /**
   * Why this set is being performed, stated at `set.start` time (VMCP-02.84).
   * Carried onto the persisted row ({@link StoredSet.setPurpose}) so
   * progression scoring reads intent rather than inferring it from load.
   * Undefined ⇒ a working set.
   */
  setPurpose?: SetPurpose;
  /**
   * DERIVED from {@link setPurpose} — never set on its own. Written together
   * by `setPurposeFields` so the channel payloads and the close path keep
   * reading the boolean they always read.
   */
  isWarmup?: boolean;
  /** A caller stated {@link setPurpose}, even as `'working'` (VW-1053). */
  purposeStated?: true;
  /** The arm or leg `set.start` named for one-limb work (VW-1055); not the unit's side. */
  limb?: StoredLimb;
  /**
   * Exercise attribution SNAPSHOTTED from the session's current exercise
   * pointer at `set.start` time (VMCP-01.72b). A session's exercise can now
   * change mid-session via `session.set_exercise`; a set stamps whatever the
   * pointer was when the set STARTED and keeps it regardless of later
   * `session.set_exercise` calls, matching the existing weight-snapshot
   * precedent (set-tools.ts) — re-reading the live session at close would let
   * a `session.set_exercise` call retroactively rewrite an in-flight set's
   * attribution, which is wrong for analytics the same way a mid-set
   * `device.set_weight` would be.
   *
   * No parallel `exerciseName` field: `StoredSet` only ever persisted
   * `exerciseId` (see `types.ts`), so a set-level name would be write-only —
   * nothing reads it. The session-level `ActiveSession.exerciseName` is the
   * real advisory display name.
   */
  exerciseId?: string;
  /**
   * Catalog movement class of {@link exerciseId}, SNAPSHOTTED alongside it at
   * set-start time (VMCP-02.63) and never re-read mid-set, for the same reason
   * the exercise pointer is not: the class must describe the reps that were
   * actually performed. Absent, or `'unknown'`, means the set carries no
   * identified exercise — every class-gated behaviour then leaves the set
   * exactly as it was before the gate existed.
   */
  movementClass?: MovementClass;
  /**
   * Who is performing this set, when it is not the owner (VW-169).
   * SNAPSHOTTED from the session's lifter default at set-start time, for the
   * same reason `exerciseId` is: a `session.set_lifter` call mid-set must not
   * retroactively reattribute the reps already in the buffer.
   *
   * Absent means the owner. Carried onto {@link StoredSet.lifter} at close.
   */
  lifter?: string;
  /**
   * Trigger DSL config registered at `set.start` time. The bridge evaluates
   * triggers against finalized reps; the watchdog (sprint 2 commit 2) wires
   * `idle_timeout_ms` specs to a per-set timer in `state.setWatchdog`.
   * Undefined for sets started without a `watch` arg.
   */
  watch?: ResolvedWatchConfig;
  /** The effort context pinned at set start (VW-540); see `effort-context.ts`. Nothing reads it yet. */
  effortContext?: JsonObject;
  /**
   * The first finalized rep whose device settings differ from the set's start snapshot
   * (VW-540). Written once and never cleared: every later rep is also not like-for-like.
   */
  settingChangedAtRep?: number;
  /**
   * The rep the effort cue fired on (VW-544). Its own latch rather than a key in
   * {@link firedTriggers}, which exists only on a set with a watch: a set whose goal
   * comes from its plan cues too.
   */
  effortCueFiredAtRep?: number;
  /** What the effort cue decided, written at set end. Nothing sets it yet. */
  cueRecord?: JsonObject;
  /**
   * Dedupe ledger for trigger firings. Keys take the form
   * `${type}:${value or pct}` so identical specs collapse to one event,
   * while distinct thresholds (e.g., 15%, 25%, 40% velocity loss) all
   * fire independently as the set progresses.
   */
  firedTriggers?: Set<string>;
  /**
   * Most recent `onInProgress` payload while the set is active. Single-slot
   * — every heartbeat overwrites the prior tick rather than accumulating.
   * Exposed through `set.live_metrics` so coaching reads see the latest
   * heartbeat without subscribing to the raw frame stream. Every value is a
   * per-rep mean the device repeats until the next rep, never a live or peak
   * reading, and `pullVolumeRawTenths` is a relative per-set accumulator, not
   * a weight. Cleared implicitly when `endSet` discards the active
   * set; once the set ends, `set.live_metrics` returns `{ active: false }`
   * anyway, so there's nothing to dangle.
   */
  latestInProgress?: {
    meanPullForceTenths: number;
    meanReturnForceTenths: number;
    meanReturnSpeedMmPerSec: number;
    pullVolumeRawTenths: number;
    /** `Date.now()` ms at the time the bridge captured the heartbeat. */
    capturedAt: number;
  };
  /**
   * Most recent `onSummary` payload received during this set's lifetime.
   * Read-and-cleared by `endSet` (via `consumeLatestSummary`) so the
   * finalized set carries it forward to the persisted payload exactly once.
   * If `endSet` runs without a prior `onSummary` (mid-set disconnect, no
   * graceful close), the finalized set has no summary block — never stale.
   *
   * Note: the `onSummary` report is workout-end / post-STOP only and may not
   * fire at all in WT/RB/Damper. Per-set device-driven close in those modes
   * is signaled by `onSetSummary` — see `latestSetSummary`.
   */
  latestSummary?: {
    repCount: number;
    schemaVersion: number;
  };
  /**
   * Most recent `onSetSummary` payload received during this set's lifetime.
   * Captured by `applySetSummary`, read-and-cleared by `endSet` (via
   * `consumeLatestSetSummary`). The bridge calls `finalizeSet` synchronously
   * after the apply, so the captured payload is always consumed before
   * `endSet` discards the active set.
   */
  latestSetSummary?: {
    repCount: number;
    /** The whole set's pull moving time, not one rep's duration. */
    totalPullMovingTimeMs: number;
    targetWeightTenths: number;
    schemaVersion: number;
    /** Firmware peak force for the set, in tenths of a pound. */
    peakForceTenths?: number;
    /**
     * Firmware peak power for the set, in the device's own scale. The unit is
     * UNVERIFIED — never present or convert it as watts.
     */
    peakPowerRaw?: number;
  };
  /**
   * Unix-ms timestamp of the most recent SDK activity on the active set
   * (`onInProgress` / `onSetSummary` / WA rep boundary). The bridge's
   * inactivity watchdog finalizes the set as `partial` /
   * `inactivity_timeout` if this stays unchanged for
   * `SET_INACTIVITY_TIMEOUT_MS`. Initialized to `set.startedAt` when
   * `startSet` runs.
   */
  lastActivityAt?: number;
  /**
   * Firmware-anchored rep boundaries captured from the SDK's `onPerRep`
   * event. Parity-gathering scaffold for VMCP-02.29 Phase 1 — runs side-by-
   * side with the analytics-derived `reps[]` so `debug.compare_rep_streams`
   * can surface a count diff between the two pipelines. Each entry records
   * the firmware's view of one completed rep (one per 'return' phase event,
   * de-duped by `(setCounter, repNumber)`). No consumer-facing surface
   * change — PR2 now enriches each entry with a real VBT `Rep` (`enriched`)
   * synthesized by slicing the bridge's sample buffer at the firmware-anchored
   * window; still measurement-only (no consumer reads `firmwareReps`).
   */
  firmwareReps?: FirmwareRep[];
  /**
   * Firmware's authoritative total rep count for the set, captured from the
   * `onSetSummary` payload's `repCount` at close (VMCP-02.29
   * PR4). Recorded alongside the terminal firmware rep the close path appends
   * so `debug.compare_rep_streams` can check the firmware pipeline's accrued
   * `firmwareReps.length` against the device's own count. Absent for sets
   * force-closed without an `onSetSummary` (inactivity_timeout / disconnect).
   * Measurement-only — no consumer-facing surface reads it.
   */
  firmwareTotalRepCount?: number;
}

/**
 * Firmware-anchored rep boundary record. Captured from `client.onPerRep`
 * 'return' phase events (eccentric start = canonical end-of-concentric).
 * Field names match the SDK's `PerRepEvent` for traceability; the boundary
 * fields are stored as-received (no unit conversion).
 *
 * Phase 2 (VMCP-02.29 PR2) attaches a real VBT {@link Rep} in `enriched`,
 * built by slicing the bridge's per-slot sample buffer between the prior
 * firmware boundary and this one and replaying the slice through
 * workout-analytics (`createSet` → `addSampleToSet` → `completeSet`). Still
 * measurement-only — no consumer reads `enriched`; it exists so
 * `debug.compare_rep_streams` and later phases can compare firmware-anchored
 * VBT against the analytics-derived `reps[]`.
 */
export interface FirmwareRep {
  /** Wall-clock ms when the bridge captured the firmware boundary. */
  ts: number;
  /** Cumulative rep counter within the set (PerRepEvent.repCount). */
  repNumber: number;
  /** Set counter from the firmware frame (PerRepEvent.setCounter). */
  setCounter: number;
  /** Cumulative frame counter within the set (PerRepEvent.frameCounter). */
  frameCounter: number;
  /**
   * Target weight in tenths of pounds (PerRepEvent.targetWeightTenths).
   * baseWeight × 10 in weight mode; 0 in band/damper/isokinetic.
   */
  targetWeightTenths: number;
  /**
   * VBT metrics for the firmware-anchored rep, produced by replaying the
   * buffered `WorkoutSample` slice between the prior and this boundary
   * through workout-analytics. Absent until PR2's enrichment path populates
   * it (and on the rare boundary whose slice held no samples, where it falls
   * back to an empty rep). Read `concentric.peakVelocity` /
   * `getPhaseRangeOfMotion(concentric)` etc. for firmware-window VBT.
   */
  enriched?: Rep;
}

/**
 * Enriched VBT reps from the firmware-anchored pipeline (VMCP-02.29 PR5).
 * Each firmware boundary carries an `enriched` Rep (PR2 / PR4); the rare
 * empty-slice boundary that never got enriched falls back to an empty rep so
 * the returned array stays dense and index-addressable.
 */
export function firmwareEnrichedReps(set: ActiveSet): Rep[] {
  return (set.firmwareReps ?? []).map((fr) => fr.enriched ?? createRep(0));
}

/**
 * Project an active set's rep array onto the configured rep source
 * (VMCP-02.29 PR5, the dark-flag read boundary). Returns the set UNCHANGED
 * under the default `'analytics'` source — the same object reference, so every
 * consumer stays byte-for-byte identical to pre-PR5 behavior. Only the
 * explicit `'firmware'` source swaps `reps` for the firmware-anchored enriched
 * reps; all other fields (including `firmwareTotalRepCount`) are preserved.
 *
 * `source` accepts `undefined` so partial test harnesses that omit `config`
 * resolve to the analytics default rather than forcing a cast at each call.
 */
export function selectSetReps(set: ActiveSet, source: RepSource | undefined): ActiveSet {
  // Guard on the explicit `'firmware'` value (never on `!== 'analytics'`) so
  // the firmware path is reachable ONLY when the flag is deliberately set —
  // any other value, including an unset/undefined config, stays analytics and
  // returns the set unchanged.
  if (source !== 'firmware') {
    return set;
  }
  return { ...set, reps: firmwareEnrichedReps(set) };
}

/**
 * A rep captured while no MCP set was armed. Carries the minimal VBT shape
 * needed for the PT skill to detect missed reps and optionally retroactively
 * attach them to the next set.
 *
 * UNITS: fitness units throughout, because the bridge converts every
 * `WorkoutSample` field once before workout-analytics sees it — `vCon` is the
 * mean concentric velocity in **m/s** (from `getPhaseMeanVelocity`, VW-160)
 * and `rom` is the concentric range-of-motion in **metres** (from
 * `getPhaseRangeOfMotion`, WA 2.0.0). The `idle_rep` channel payload and the
 * session resource round both for serialization and convert neither. Both are
 * null when the concentric phase had no movement samples (rare; typically
 * means the rep boundary fired mid-phase-transition before enough frames
 * arrived).
 */
export interface IdleRep {
  ts: number;
  /** Mean concentric velocity in m/s (VW-160). Rounded, never re-scaled, downstream. */
  vCon: number | null;
  /** Concentric range-of-motion in metres (WA 2.0.0). No further conversion needed downstream. */
  rom: number | null;
  slot: string;
  /**
   * True once a channel event has reported this rep as idle — a flushed
   * `idle_rep_summary`, or the per-occurrence `idle_rep` of verbose mode
   * (VW-185). A published rep can no longer be un-reported by decrementing the
   * pending batch, so auto-arm corrects it with `idle_rep_reclaimed` instead.
   */
  published: boolean;
}

/**
 * How an auto-arm reclaim split across the reported/unreported boundary
 * (VW-185). `pending` reps were still sitting in the batch accumulator and can
 * simply leave it; `published` reps were already counted by an event on the
 * wire and need a correcting one. The two always sum to the requested count.
 */
export interface IdleRepReclaim {
  pending: number;
  published: number;
}

const NO_RECLAIM: IdleRepReclaim = Object.freeze({ pending: 0, published: 0 });

/** Maximum entries retained in the `idleReps` ring buffer. Monotonic
 *  `idleRepCount` continues past this cap so the PT skill can distinguish
 *  "3 idle reps captured" from "23 idle reps, only last 20 buffered". */
const IDLE_REP_BUFFER_CAP = 20;

const EMPTY_DEVICE: DeviceSnapshot = Object.freeze({ connected: false });

/**
 * A finished set retained for post-close read-back (VW-70). Pairs the finalized
 * {@link ActiveSet} with the {@link DeviceSnapshot} captured at close so a
 * consumer that was NOT streaming live across the set (a reloaded tab, a
 * late-joining SSE client, a one-off `/api/snapshot` probe) can still render the
 * rail / rest recap / session totals. The device is snapshotted at close because
 * header weight can change between sets — using the current device would
 * mislabel earlier sets.
 */
export interface CompletedSetRecord {
  set: ActiveSet;
  device: DeviceSnapshot;
  /**
   * Shared by the two sides of one live-paired bilateral effort (VW-956), the
   * same id the stored rows carry. Stamped after close, because a pair is only
   * known once its second side finishes.
   */
  bilateralGroupId?: string;
  /** The body side: a stated limb, else the bound side of the unit (VW-1055). */
  side?: StoredSide;
  /**
   * The bar's one count when this set is one unit of a rigid pair (VW-1102), stamped on
   * both units' records when the second closes.
   */
  barCount?: BarCount;
  /**
   * The exercise the set was done in (VW-1030): the set's own snapshotted id, taken at
   * close. The session's pointer moves on with `session.set_exercise`, so a reader that
   * tagged finished sets from it would file the last exercise's sets under the next one.
   */
  exerciseId?: string;
  /**
   * The session's display name for {@link exerciseId}, kept only while the session still
   * pointed at that exercise when the set closed. Absent otherwise; the dashboard resolves
   * a name from the catalog by id, the same rule the session's own name follows.
   */
  exerciseName?: string;
}

/**
 * Cap on the retained completed-set ring. A single session rarely exceeds this;
 * the bound only guards a very long-lived process. Oldest record drops first.
 */
const COMPLETED_SET_RING_CAP = 50;

/**
 * In-memory snapshot of current device, session, and set state.
 *
 * All mutations are synchronous; readers always see a consistent snapshot
 * because every mutator runs to completion before the next event handler.
 */
export class LiveState {
  device: DeviceSnapshot = { ...EMPTY_DEVICE };
  session: ActiveSession | undefined = undefined;
  set: ActiveSet | undefined = undefined;
  /** The set-risk reading pinned for one set (VW-613); readable only while that set is active. */
  private setRiskPin: { readonly setId: string; readonly reading: SetRiskReading } | undefined =
    undefined;
  /**
   * Bounded ring of finished sets (VW-70), each tagged with the device snapshot
   * at close. Read (session-scoped) by {@link snapshotCompletedSets} so the
   * dashboard surfaces completed sets durably instead of relying on a browser-
   * local accumulator that only catches the live active→null transition.
   */
  private completedSets: CompletedSetRecord[] = [];
  /**
   * Monotonic count of reps detected while no MCP set was armed. Increments
   * without bound; `idleReps` is capped at `IDLE_REP_BUFFER_CAP`. The PT
   * skill compares `idleRepCount > idleReps.length` to detect buffer overflow.
   */
  idleRepCount: number = 0;
  /**
   * Bounded ring of the most recent idle-arm reps (cap 20). Oldest entry
   * dropped when the buffer is full. Each entry carries `ts` (Date.now()),
   * `vCon` (mean concentric velocity, m/s), `rom` (concentric ROM, m), and
   * `slot` (the slot that detected the rep).
   */
  idleReps: IdleRep[] = [];
  /**
   * ISO timestamp captured by `markDisconnected`; cleared by `clearStaleness`
   * once the bridge observes a fresh device push (typically the first
   * `onSettingsUpdate` after reconnect). When non-null, every snapshot built
   * from `device` carries `staleSinceDisconnect` so consumers can
   * distinguish cached pre-disconnect state from freshly-confirmed data.
   */
  private _staleSinceDisconnect: string | undefined = undefined;
  /**
   * One-shot disconnect advisory awaiting delivery on the next relevant tool
   * return (VMCP-02.32). Recorded by the bridge on an unexpected drop while
   * channels are off; `takePendingDisconnectNotice` drains it exactly once so
   * it isn't re-delivered. Independent of `_staleSinceDisconnect`, which is a
   * persistent snapshot flag rather than a deliver-once notice.
   */
  private _pendingDisconnectNotice: PendingDisconnectNotice | undefined = undefined;
  /**
   * Internal analytics-set used to detect rep boundaries from the frame
   * stream. Mirrors the canonical mobile-app pipeline: `addSampleToSet`
   * starts a new rep on each ECCENTRIC→CONCENTRIC transition, and IDLE/HOLD
   * samples are folded into the current rep as hold time. The public
   * `this.set.reps` is kept in sync with `_analyticsSet.reps` after every
   * sample so `set.live_metrics` and the resource snapshots reflect the
   * in-progress rep without waiting for set.end.
   */
  private _analyticsSet: AnalyticsSet | undefined = undefined;
  /**
   * Analytics set that runs in the background while no MCP set is armed.
   * Detects rep boundaries from the frame stream so idle reps can be captured
   * into `idleReps`. Distinct from `_analyticsSet` (which only runs when a
   * set is active) so idle-arm tracking does not interfere with the active-set
   * pipeline. Allocated lazily on the first idle-arm sample and cleared by
   * `clearIdleReps()`.
   */
  private _idleAnalyticsSet: AnalyticsSet | undefined = undefined;
  /**
   * Training modes in which this unit has reported its own reps during this run
   * (VW-1084). A set in one of them counts on the unit from its first frame, so the
   * count holds at 0 through the settling movement instead of counting it and then
   * stepping back when the unit's first rep arrives.
   */
  private deviceCountedModes = new Set<string>();
  /**
   * Which of our sets each of the unit's own sets was counted into, by the unit's set
   * counter (VW-1087). Cleared on disconnect, when the unit may number its sets afresh.
   */
  private unitSetOwners = new Map<number, string>();
  /**
   * The server count on show when the unit's first rep event ended a fallback (VW-1088).
   * The open set's count holds here until the unit's own count passes it. 0 otherwise.
   */
  private fallbackRepCount = 0;

  /**
   * Merge partial device fields. Coerces `batteryPercent: null` to absent so
   * the JSON schema for `DeviceSnapshot` (which forbids null) is never
   * violated — see critic FIX #6. The SDK's `VoltraDeviceSettings.battery`
   * is typed `number | null`, but our `DeviceSnapshot.batteryPercent` is
   * `number | undefined`; the bridge passes the raw value through and we
   * normalize here so the coercion logic lives in exactly one place.
   */
  applySettings(s: Partial<DeviceSnapshot>): void {
    const merged: DeviceSnapshot = { ...this.device, ...s };
    // Defensive runtime null check — TS types disallow null on the input,
    // but the SDK contract makes runtime nulls reachable.
    if ((merged as { batteryPercent?: number | null }).batteryPercent == null) {
      delete merged.batteryPercent;
    }
    this.device = merged;
  }

  /**
   * Merge state-dump fields into the device snapshot.
   * Called by the event-bridge `onStateDump` handler; decoupled from
   * `applySettings` so callers can mutate just the assist/chains surface
   * without risk of clobbering the weight/mode/battery fields that arrive
   * through a separate settings-update path.
   */
  applyStateDump(
    fields: Pick<
      DeviceSnapshot,
      | 'assistMode'
      | 'trainingModeRaw'
      | 'chainTargetForceTenths'
      | 'weightLbsTenths'
      | 'eccentricPercentTenths'
    >,
  ): void {
    this.device = { ...this.device, ...fields };
  }

  /**
   * Begin a new session. If a session is already active this call is a no-op
   * — the higher-level `session.start` tool emits `SESSION_ALREADY_ACTIVE`
   * (EC-14), so reaching this method twice indicates a bug; we choose
   * silent no-op over throw to keep state-layer mutators total.
   */
  startSession(s: ActiveSession): void {
    if (this.session !== undefined) {
      return;
    }
    this.session = { ...s, setIds: [...s.setIds] };
  }

  /**
   * Repoint the active session's current exercise (VMCP-01.72b). No-op when
   * no session is active — the tool layer enforces `NO_ACTIVE_SESSION`
   * before this is reached. Exactly one of `exerciseId`/`exerciseName` is
   * expected non-undefined (the tool layer applies the same id-wins-over-
   * name rule as `session.start`); the other is explicitly cleared so a
   * later exercise switch can't leave a stale name paired with a new id.
   *
   * Deliberately allowed while a set is open: `startSet` snapshots the
   * pointer at set-start time (see {@link ActiveSet.exerciseId}), so an
   * already-open set is unaffected — only sets started AFTER this call
   * inherit the new pointer. This is what makes switching exercises between
   * sets (without ending the session) the feature's actual point.
   */
  setSessionExercise(exerciseId: string | undefined, exerciseName: string | undefined): void {
    if (this.session === undefined) {
      return;
    }
    const next = { ...this.session };
    if (exerciseId !== undefined) {
      next.exerciseId = exerciseId;
    } else {
      delete next.exerciseId;
    }
    if (exerciseName !== undefined) {
      next.exerciseName = exerciseName;
    } else {
      delete next.exerciseName;
    }
    this.session = next;
  }

  /**
   * Set (or, with `undefined`, clear) the active session's default lifter
   * label (VW-169). No-op when no session is active — the tool layer enforces
   * `NO_ACTIVE_SESSION` before this is reached.
   *
   * Deliberately allowed while a set is open, and deliberately without effect
   * on it: `startSet` snapshots the label, so only sets started AFTER this
   * call inherit the new one. Relabelling reps the lifter has already
   * performed is what `set.update` is for.
   */
  setSessionLifter(lifter: string | undefined): void {
    if (this.session === undefined) {
      return;
    }
    const next = { ...this.session };
    if (lifter !== undefined) {
      next.lifter = lifter;
    } else {
      delete next.lifter;
    }
    this.session = next;
  }

  /**
   * Set the active session's pre-session carb context (VW-307) so a
   * `session.checkin` update lands in the in-memory copy `session.end`
   * re-puts from — without this, ending the session would null out a value
   * set after `session.start` (the DB is not re-read at end).
   */
  setSessionPreSessionCarbs(preSessionCarbs: StoredPreSessionCarbs): void {
    if (this.session === undefined) {
      return;
    }
    this.session = { ...this.session, preSessionCarbs };
  }

  /**
   * Close out the active session. Returns the prior session (status set to
   * `'ended'`) for the caller to persist, or `undefined` when no session was
   * active.
   */
  endSession(): ActiveSession | undefined {
    const current = this.session;
    if (current === undefined) {
      return undefined;
    }
    this.session = undefined;
    return { ...current, setIds: [...current.setIds], status: 'ended' };
  }

  /**
   * Begin a new set. Same no-op-on-conflict policy as `startSession` (the
   * tool layer enforces EC-13 `SET_ALREADY_ACTIVE`).
   *
   * If `s.watch` is supplied, the trigger DSL config is stored on the active
   * set and a fresh `firedTriggers` ledger is initialized so trigger dedupe
   * starts clean for every new set.
   */
  startSet(s: ActiveSet): void {
    if (this.set !== undefined) {
      return;
    }
    const startedMs = Date.parse(s.startedAt);
    this.set = {
      ...s,
      reps: [...s.reps],
      lastActivityAt: Number.isFinite(startedMs) ? startedMs : Date.now(),
      ...(s.watch !== undefined ? { watch: s.watch, firedTriggers: new Set<string>() } : {}),
    };
    this._analyticsSet = createSet();
    this.fallbackRepCount = 0;
  }

  /**
   * Apply `set.start`'s options to the set auto-arm already opened (VW-180),
   * and stamp `upgradedAt` so a second call is refused as
   * `SET_ALREADY_ACTIVE`.
   *
   * `setId`, `startedAt` and the reps adopted from the idle window are
   * PRESERVED: the lifter is mid-set and those reps are the set. Only the
   * caller intent auto-arm could not know — the set's purpose, the watch
   * config, the exercise pointer, who is lifting — is written on. A
   * `'working'` purpose writes nothing, which is what an unclaimed auto-armed
   * set already is. Returns the upgraded
   * set, or `undefined` when no set is active.
   */
  upgradeActiveSet(patch: {
    setPurpose?: SetPurpose;
    watch?: ResolvedWatchConfig;
    exerciseId?: string;
    movementClass?: MovementClass;
    lifter?: string;
    limb?: StoredLimb;
    upgradedAt: string;
  }): ActiveSet | undefined {
    if (this.set === undefined) {
      return undefined;
    }
    const current = withoutStaleArmDefaults(this.set, patch);
    this.set = {
      ...current,
      upgradedAt: patch.upgradedAt,
      ...setPurposeFields(patch.setPurpose),
      ...purposeStatedFields(patch.setPurpose),
      ...(patch.exerciseId !== undefined ? { exerciseId: patch.exerciseId } : {}),
      ...(patch.movementClass !== undefined ? { movementClass: patch.movementClass } : {}),
      // VW-169: the upgrade is the operator's chance to say "that was Jordan"
      // about a set the server auto-armed, so a lifter here REWRITES the
      // label rather than deferring to the one auto-arm inherited.
      ...(patch.lifter !== undefined ? { lifter: patch.lifter } : {}),
      ...(patch.limb !== undefined ? { limb: patch.limb } : {}),
      ...(patch.watch !== undefined
        ? { watch: patch.watch, firedTriggers: new Set<string>() }
        : {}),
    };
    return this.snapshotSet();
  }

  /**
   * Attach the server's defaults to an auto-armed set (VW-718). Unlike
   * {@link upgradeActiveSet} it does NOT stamp `upgradedAt`, so the agent's one
   * `set.start` upgrade still applies. A no-op, returning `undefined`, when the
   * active set is not `setId`, was already upgraded, or already has defaults.
   */
  applyArmDefaults(setId: string, defaults: ArmDefaults): ActiveSet | undefined {
    const set = this.set;
    if (set?.setId !== setId || set.upgradedAt !== undefined) return undefined;
    if (set.armDefaultsSource !== undefined) return undefined;
    this.set = {
      ...set,
      armDefaultsSource: defaults.source,
      watch: defaults.watch,
      firedTriggers: new Set<string>(),
    };
    return this.snapshotSet();
  }

  /** Attach the pinned effort context to the active set, when it is still `setId`. */
  attachEffortContext(setId: string, context: JsonObject): void {
    if (this.set?.setId !== setId) return;
    this.set = { ...this.set, effortContext: context };
  }

  /** Pin the set-risk reading for `setId`, when it is still the active set. */
  attachSetRiskReading(setId: string, reading: SetRiskReading): void {
    if (this.set?.setId !== setId) return;
    this.setRiskPin = { setId, reading };
  }

  /** Drop the pinned set-risk reading, so a recompute that fails leaves none rather than a stale one. */
  clearSetRiskReading(): void {
    this.setRiskPin = undefined;
  }

  /** The reading pinned for `setId`, or `undefined` unless that set is active and was pinned. */
  setRiskReadingFor(setId: string): SetRiskReading | undefined {
    const pin = this.setRiskPin;
    if (pin === undefined || pin.setId !== setId || this.set?.setId !== setId) return undefined;
    return pin.reading;
  }

  /** Latch the active set's one effort cue on `repNumber`. True only the first time. */
  latchEffortCue(repNumber: number): boolean {
    if (this.set === undefined || this.set.effortCueFiredAtRep !== undefined) return false;
    this.set = { ...this.set, effortCueFiredAtRep: repNumber };
    return true;
  }

  /** Record the first rep performed under changed settings. Later calls are no-ops. */
  markSettingChanged(repNumber: number): void {
    if (this.set === undefined || this.set.settingChangedAtRep !== undefined) return;
    this.set = { ...this.set, settingChangedAtRep: repNumber };
  }

  /**
   * Close out the active set. `reason` distinguishes graceful close
   * (`undefined`), explicit `session.end` cascade (`'session_end'`),
   * connection loss (`'disconnect'`), bridge inactivity-watchdog force-close
   * (`'inactivity_timeout'`), and the guided-load reap path
   * (`'guided_load_exited'`). Returns the finalized set for the caller to
   * persist, or `undefined` when none was active.
   *
   * Watch triggers (`rep_count_reached`, `velocity_loss_exceeded`) are
   * advisory cues and never force-close the set — the only remaining
   * force-close path is the bridge inactivity watchdog.
   *
   * The set's `setId` is appended to the active session's `setIds` if a
   * session is still tracked, so resource snapshots reflect the close
   * synchronously.
   */
  endSet(
    reason?: 'disconnect' | 'session_end' | 'inactivity_timeout' | 'guided_load_exited',
    opts: { dropTrailingInProgress?: boolean } = {},
  ): ActiveSet | undefined {
    const current = this.set;
    if (current === undefined) {
      return undefined;
    }
    // Trim trailing IDLE off the in-progress final rep before persistence —
    // matches the mobile app's `completeSet` behavior. Branch on whichever
    // ingestion path was used: `processSample` populates `_analyticsSet`,
    // direct `appendRep` populates `current.reps`. They're disjoint in
    // practice; whichever produced reps wins.
    const analyticsReps =
      this._analyticsSet === undefined ? [] : completeSet(this._analyticsSet).reps;
    const rawReps = analyticsReps.length > 0 ? analyticsReps : current.reps;
    // F14 (VMCP-01.28): when the inactivity watchdog force-closes, the
    // trailing rep in `_analyticsSet.reps` may be the just-started
    // in-progress next rep (concentric samples only, no eccentric phase,
    // ROM=0). Persisting it inflates the rep count by one and pollutes
    // vbt_summary.last_rep_v with a single-sample peak. Drop the trailing
    // rep only when (a) the caller signaled `dropTrailingInProgress` AND
    // (b) the rep is provably incomplete (eccentric phase never started).
    // Both guards are required: graceful `set.end` keeps trailing-rep data
    // intact (F7 deferral) and a legitimately complete rep N — eccentric
    // closed before the close — must not be discarded.
    //
    // The inactivity-watchdog path is the only force-close caller of
    // `dropTrailingInProgress` — watch triggers are advisory.
    const finalReps =
      opts.dropTrailingInProgress === true && isTrailingRepIncomplete(rawReps)
        ? rawReps.slice(0, -1)
        : rawReps;
    // PR4: mirror the analytics-side trailing-partial drop on the parallel
    // firmware-rep pipeline. A force-close without an `onSetSummary`
    // (inactivity_timeout / disconnect) sets `dropTrailingInProgress`; when
    // the trailing firmware rep's enriched VBT is provably in-progress
    // (eccentric never started) it's dropped too, so both pipelines discard
    // the same partial. Graceful/device-signal closes keep every firmware rep.
    const finalFirmwareReps =
      current.firmwareReps === undefined
        ? undefined
        : dropTrailingFirmwareRepIfIncomplete(
            current.firmwareReps,
            opts.dropTrailingInProgress === true,
          );
    const endedAt = new Date().toISOString();
    const finalized: ActiveSet = {
      ...current,
      reps: [...finalReps],
      ...(finalFirmwareReps !== undefined ? { firmwareReps: finalFirmwareReps } : {}),
      endedAt,
      status: reason === undefined ? 'ended' : 'partial',
      ...(reason === undefined ? {} : { partialReason: reason }),
    };
    if (this.session !== undefined && !this.session.setIds.includes(current.setId)) {
      this.session = {
        ...this.session,
        setIds: [...this.session.setIds, current.setId],
      };
    }
    // VW-70: retain the finished set (with the device snapshot at close) so the
    // dashboard can render it after the fact — a reloaded tab or late-joining
    // client no longer depends on having watched the live active→null transition.
    this.completedSets.push({
      set: finalized,
      device: this.snapshotDevice(),
      ...exerciseAtClose(finalized, this.session),
    });
    if (this.completedSets.length > COMPLETED_SET_RING_CAP) {
      this.completedSets.shift();
    }
    this.set = undefined;
    this._analyticsSet = undefined;
    return finalized;
  }

  /**
   * Append a rep to the active set. Silently drops the rep if no set is
   * active (EC-11: stale rep after `set.end`); the tool layer also avoids
   * calling `sendResourceUpdated` in that case.
   */
  appendRep(rep: Rep): void {
    if (this.set === undefined) {
      return;
    }
    this.set = { ...this.set, reps: [...this.set.reps, rep] };
  }

  /**
   * Append a firmware-anchored rep boundary to the active set's parallel
   * `firmwareReps[]` array. VMCP-02.29 Phase 1 parity scaffold — runs
   * alongside `appendRep` / `processSample` so the analytics + firmware
   * pipelines can be count-compared. Silently dropped when no set is active
   * (mirrors `appendRep`'s stale-event policy). Caller is responsible for
   * de-duping by `(setCounter, repNumber)` so the device's
   * pull-then-return double-fire doesn't inflate the count.
   */
  appendFirmwareRep(rep: FirmwareRep): void {
    if (this.set === undefined) {
      return;
    }
    this.holdFallbackCount();
    const existing = this.set.firmwareReps ?? [];
    this.set = { ...this.set, firmwareReps: [...existing, rep] };
    this.deviceCountedModes.add(modeKey(this.device));
    this.unitSetOwners.set(rep.setCounter, this.set.setId);
  }

  /**
   * True when the unit's set `setCounter` was already counted into a set other than the
   * open one, so a rep event carrying it is a late one (VW-1087).
   */
  belongsToEarlierSet(setCounter: number): boolean {
    const owner = this.unitSetOwners.get(setCounter);
    return owner !== undefined && owner !== this.set?.setId;
  }

  /**
   * True when the open set counts on the unit's reps: the unit reported a rep in it, or
   * has reported reps in this training mode before (VW-1084) and is not overdue in this
   * set (VW-1088). False with no open set.
   */
  countsDeviceReps(): boolean {
    if (this.set === undefined) return false;
    if (deviceRepCount(this.set) !== undefined) return true;
    return this.deviceCountedModes.has(modeKey(this.device)) && !this.deviceRepsOverdue();
  }

  /**
   * True when the unit has counted reps in this training mode before but has reported none
   * in the open set within {@link DEVICE_SILENT_AFTER_SERVER_REPS}, so the set has fallen
   * back to the server's count (VW-1088). The last server rep is still in progress, so it
   * is not one the unit owes. Turns false again on the unit's first rep event.
   */
  deviceRepsOverdue(): boolean {
    if (this.set === undefined || deviceRepCount(this.set) !== undefined) return false;
    return (
      this.deviceCountedModes.has(modeKey(this.device)) &&
      this.set.reps.length - 1 >= DEVICE_SILENT_AFTER_SERVER_REPS
    );
  }

  /** Keep the fallback count on show as a floor, just before the unit's count takes over. */
  private holdFallbackCount(): void {
    if (this.set !== undefined && this.deviceRepsOverdue()) {
      this.fallbackRepCount = this.set.reps.length;
    }
  }

  /**
   * The open set's headline rep count (VW-1084): the unit's count, 0 while a set that
   * counts on the unit waits for its first rep, else the server's count. A unit that starts
   * reporting after the fallback never lowers it (VW-1088).
   */
  liveRepCount(): number | undefined {
    if (this.set === undefined) return undefined;
    const counted = deviceRepCount(this.set);
    if (counted !== undefined) return Math.max(counted, this.fallbackRepCount);
    return this.countsDeviceReps() ? 0 : this.set.reps.length;
  }

  /**
   * Finalize the firmware-rep pipeline on the device's `onSetSummary` close
   * (VMCP-02.29 PR4). Records the device's authoritative `repCount` as
   * {@link ActiveSet.firmwareTotalRepCount} and, when needed, materializes the
   * terminal enriched slice the bridge cut from the last `onPerRep` 'return'
   * to the buffer tip. Silently dropped when no set is active (mirrors
   * `appendFirmwareRep`'s stale-event policy).
   *
   * **VMCP-02.75 — firmware-canonical.** The device's `onSetSummary.repCount`
   * IS the rep total: MCP never counts, only enriches. Take it verbatim — no
   * `max(existing+1, device)` positional reconstruction. That reconstruction
   * over-counted by 1 whenever the last rep's `onPerRep` 'return' DID fire
   * (its boundary was already in `existing`, so appending a positional
   * terminal rep double-counted it): on the 2026-07-07 bench the weight-training
   * set read 8→9 and the row set 11→12. Because `firmwareTotalRepCount` feeds the reconciled
   * `device_rep_count` on both `set_pre_summary` and `set_ended`, the inflation
   * surfaced regardless of `VMCP_REP_SOURCE`.
   *
   * The terminal enriched slice is appended ONLY when the device counted a rep
   * we captured no boundary for (`existing.length < deviceReportedTotal` — the
   * final 'return' never fired). When our boundaries already cover the device
   * count, appending would re-synthesize a phantom rep, so the captured reps
   * are kept as-is (accepting a rare device under-count over any over-count —
   * the device is the source of truth).
   */
  finalizeFirmwareReps(finalRep: FirmwareRep, deviceReportedTotal: number): void {
    if (this.set === undefined) {
      return;
    }
    this.holdFallbackCount();
    const existing = this.set.firmwareReps ?? [];
    const needsTerminalRep = existing.length < deviceReportedTotal;
    const firmwareReps = needsTerminalRep
      ? [...existing, { ...finalRep, repNumber: existing.length + 1 }]
      : existing;
    this.set = {
      ...this.set,
      firmwareReps,
      firmwareTotalRepCount: deviceReportedTotal,
    };
  }

  /**
   * Process a single telemetry sample through the analytics-set pipeline.
   * Workout-analytics's `addSampleToSet` owns the rep-boundary state machine
   * (eccentric→concentric starts a new rep; IDLE folds into the current
   * rep's hold time). After updating the internal analytics set, the public
   * `set.reps` is replaced with the analytics set's reps so callers always
   * see the current rep array — including the in-progress final rep.
   * Silently dropped if no set is active.
   */
  processSample(sample: WorkoutSample): void {
    if (this.set === undefined || this._analyticsSet === undefined) {
      return;
    }
    this._analyticsSet = addSampleToSet(this._analyticsSet, sample);
    this.set = { ...this.set, reps: [...this._analyticsSet.reps] };
  }

  /**
   * Capture the most recent `onInProgress` heartbeat on the active set. The
   * bridge calls this on every ~1 Hz tick before the SET_START_GRACE_MS
   * grace check so coaching reads always see the latest value, even within
   * the start-of-set grace window. Single-slot — each tick overwrites the
   * prior tick rather than accumulating. No-op when no set is active (the
   * device emits `onInProgress` continuously during workout mode, including
   * after an explicit `set.end` race; silent drop matches the bridge's
   * existing race-condition guard).
   */
  applyInProgress(payload: InProgressEvent, capturedAt: number): void {
    if (this.set === undefined) {
      return;
    }
    this.set = {
      ...this.set,
      latestInProgress: {
        meanPullForceTenths: payload.meanPullForceTenths,
        meanReturnForceTenths: payload.meanReturnForceTenths,
        meanReturnSpeedMmPerSec: payload.meanReturnSpeedMmPerSec,
        pullVolumeRawTenths: payload.pullVolumeRawTenths,
        capturedAt,
      },
    };
  }

  /**
   * Capture the most recent `onSummary` payload on the active set. The
   * device emits this once at end-of-set with the canonical rep count and
   * schema version. `consumeLatestSummary` reads-and-clears it during
   * `endSet` so the finalized set carries it forward exactly once. No-op
   * when no set is active.
   */
  applySummary(payload: SummaryEvent): void {
    if (this.set === undefined) {
      return;
    }
    this.set = {
      ...this.set,
      latestSummary: {
        repCount: payload.repCount,
        schemaVersion: payload.schemaVersion,
      },
    };
  }

  /**
   * Read-and-clear the active set's `latestSummary`. Returns the captured
   * summary (if any) and removes it from live state in the same call so
   * subsequent reads see `undefined`. Used by the finalize path to thread
   * the summary block onto the persisted set without leaving stale data
   * on the active-set object.
   *
   * Returns `undefined` when no set is active OR the active set never
   * received an `onSummary` (mid-set disconnect path).
   */
  consumeLatestSummary(): ActiveSet['latestSummary'] | undefined {
    if (this.set === undefined) {
      return undefined;
    }
    const summary = this.set.latestSummary;
    if (summary === undefined) {
      return undefined;
    }
    const next = { ...this.set };
    delete next.latestSummary;
    this.set = next;
    return summary;
  }

  /**
   * Capture the most recent `onSetSummary` payload on the active set. The
   * device emits this frame per-set in WT/RB/Damper after all reps complete;
   * the bridge calls `finalizeSet` immediately after this so consumers see
   * the rest-coaching prompt + persisted set close as one event sequence.
   *
   * `markActivity` is bumped here so the inactivity watchdog won't time
   * the set out before `finalizeSet` discards it.
   *
   * No-op when no set is active (ghost setSummary after `set.end` already
   * fired).
   */
  applySetSummary(payload: SetSummaryEvent, capturedAt: number = Date.now()): void {
    if (this.set === undefined) {
      return;
    }
    this.set = {
      ...this.set,
      lastActivityAt: capturedAt,
      latestSetSummary: {
        repCount: payload.repCount,
        totalPullMovingTimeMs: payload.totalPullMovingTimeMs,
        targetWeightTenths: payload.targetWeightTenths,
        schemaVersion: payload.schemaVersion,
        // Copied verbatim, and only when the device actually sent a number: a
        // fabricated 0 is indistinguishable downstream from a measured 0.
        ...(typeof payload.peakForceTenths === 'number'
          ? { peakForceTenths: payload.peakForceTenths }
          : {}),
        ...(typeof payload.peakPowerRaw === 'number' ? { peakPowerRaw: payload.peakPowerRaw } : {}),
      },
    };
  }

  /**
   * Read-and-clear the active set's `latestSetSummary`. Mirrors
   * `consumeLatestSummary`: returns the captured payload (if any) and
   * removes it in the same call so the finalized set carries the block
   * forward exactly once.
   */
  consumeLatestSetSummary(): ActiveSet['latestSetSummary'] | undefined {
    if (this.set === undefined) {
      return undefined;
    }
    const setSummary = this.set.latestSetSummary;
    if (setSummary === undefined) {
      return undefined;
    }
    const next = { ...this.set };
    delete next.latestSetSummary;
    this.set = next;
    return setSummary;
  }

  /**
   * Bump the active set's `lastActivityAt` marker. Called by the bridge
   * on every `onInProgress` / `onSetSummary` / WA rep boundary observed
   * during the set, so the inactivity watchdog (`SET_INACTIVITY_TIMEOUT_MS`)
   * has a fresh reference point. No-op when no set is active.
   */
  markActivity(now: number = Date.now()): void {
    if (this.set === undefined) {
      return;
    }
    this.set = { ...this.set, lastActivityAt: now };
  }

  /**
   * Mark the device as disconnected. Propagates the timestamp to the active
   * session so `voltra://session/active` reflects the drop without waiting
   * for a re-read of device state (R24). Also flags the device snapshot as
   * stale (cached pre-disconnect data) so consumers can distinguish a
   * resource read served from LiveState memory from a freshly-confirmed
   * push. Cleared by `clearStaleness` once the bridge observes a real push.
   */
  markDisconnected(at: string): void {
    this.device = { ...this.device, connected: false, disconnectedAt: at };
    this._staleSinceDisconnect = at;
    this.unitSetOwners.clear();
    if (this.session !== undefined) {
      this.session = { ...this.session, disconnectedAt: at };
    }
  }

  /** Record whether a connect is waiting on the device to accept it. */
  setAwaitingAcceptance(pending: boolean): void {
    const next: DeviceSnapshot = { ...this.device };
    if (pending) next.awaitingAcceptance = true;
    else delete next.awaitingAcceptance;
    this.device = next;
  }

  /**
   * Clear the staleness flag. Called by the event-bridge on the first device
   * push after a reconnect (typically `onSettingsUpdate`) so subsequent
   * resource reads reflect freshly-confirmed values rather than the cached
   * pre-disconnect snapshot.
   */
  clearStaleness(): void {
    this._staleSinceDisconnect = undefined;
  }

  /** True when the snapshot is the last-known pre-disconnect state. */
  isStale(): boolean {
    return this._staleSinceDisconnect !== undefined;
  }

  /**
   * Stash a one-shot disconnect advisory (VMCP-02.32). Overwrites any
   * un-drained prior notice so the most recent drop is the one surfaced —
   * a still-pending older notice about the same slot carries no extra signal.
   */
  recordPendingDisconnectNotice(notice: PendingDisconnectNotice): void {
    this._pendingDisconnectNotice = notice;
  }

  /**
   * Drain the pending disconnect advisory, returning it once and clearing it
   * so a subsequent tool return doesn't re-deliver it. Returns `undefined`
   * when no notice is pending.
   */
  takePendingDisconnectNotice(): PendingDisconnectNotice | undefined {
    const notice = this._pendingDisconnectNotice;
    this._pendingDisconnectNotice = undefined;
    return notice;
  }

  /**
   * Return an independent copy of `device`. Includes the soft-reset
   * `staleSinceDisconnect` timestamp + `isStale` boolean when the snapshot
   * is the cached pre-disconnect state, so resource consumers can distinguish
   * cached data from freshly-confirmed pushes without inspecting LiveState
   * internals.
   */
  snapshotDevice(): DeviceSnapshot {
    const snap: DeviceSnapshot = { ...this.device };
    if (this._staleSinceDisconnect !== undefined) {
      snap.staleSinceDisconnect = this._staleSinceDisconnect;
      snap.isStale = true;
    }
    return snap;
  }

  /** Return an independent copy of the active session, or `undefined`. */
  snapshotSession(): ActiveSession | undefined {
    if (this.session === undefined) {
      return undefined;
    }
    return { ...this.session, setIds: [...this.session.setIds] };
  }

  /** Return an independent copy of the active set, or `undefined`. */
  snapshotSet(): ActiveSet | undefined {
    if (this.set === undefined) {
      return undefined;
    }
    // `firedTriggers` is intentionally NOT cloned — it's an internal dedupe
    // ledger the bridge mutates via `tryFireTrigger`. Snapshot consumers
    // (resource handlers, tools) don't read it; the snapshot still includes
    // the reference for type completeness, but mutating the returned set
    // doesn't churn the ledger because the bridge's mutator goes through the
    // helper. `firmwareReps` IS copied (shallow) so the snapshot survives a
    // subsequent `appendFirmwareRep` mutation without aliasing; each
    // `FirmwareRep` — including its immutable `enriched` Rep — is replaced
    // wholesale by the bridge and never mutated in place, so a shallow array
    // copy is a fully independent view.
    return {
      ...this.set,
      reps: [...this.set.reps],
      ...(this.set.firmwareReps !== undefined ? { firmwareReps: [...this.set.firmwareReps] } : {}),
      ...(this.set.effortContext !== undefined
        ? { effortContext: structuredClone(this.set.effortContext) }
        : {}),
      ...(this.set.cueRecord !== undefined
        ? { cueRecord: structuredClone(this.set.cueRecord) }
        : {}),
    };
  }

  /**
   * Finished sets for the CURRENT session, oldest-first (VW-70). Scoped to the
   * active session id so a new session starts with an empty rail without needing
   * to clear the ring; returns `[]` when no session is active. Each record is an
   * independent copy (reps array cloned) — finished sets are never mutated in
   * place, so this is a defensive copy consistent with {@link snapshotSet}.
   */
  snapshotCompletedSets(): CompletedSetRecord[] {
    const sessionId = this.session?.sessionId;
    if (sessionId === undefined) {
      return [];
    }
    return this.completedSets
      .filter((record) => record.set.sessionId === sessionId)
      .map((record) => ({
        ...record,
        set: { ...record.set, reps: [...record.set.reps] },
        device: { ...record.device },
      }));
  }

  /**
   * Attach a finished set's side and bilateral pairing (VW-956). A set that has
   * already left the ring is a no-op: the stored row carries the same fields.
   */
  annotateCompletedSet(
    setId: string,
    pairing: Pick<CompletedSetRecord, 'bilateralGroupId' | 'side' | 'barCount'>,
  ): void {
    const index = this.completedSets.findIndex((record) => record.set.setId === setId);
    if (index === -1) return;
    this.completedSets[index] = { ...this.completedSets[index], ...pairing };
  }

  /**
   * Atomically check + mark a trigger as fired against the active set's
   * dedupe ledger. Returns `true` if the trigger fired now (caller should
   * publish the channel event); returns `false` if the key was already
   * present or no set is active. The dedupe key is owned by the caller —
   * the convention is `${type}:${value or pct}`.
   */
  tryFireTrigger(key: string): boolean {
    if (this.set === undefined || this.set.firedTriggers === undefined) {
      return false;
    }
    if (this.set.firedTriggers.has(key)) {
      return false;
    }
    this.set.firedTriggers.add(key);
    return true;
  }

  /**
   * Record one idle-arm rep (detected while no MCP set was armed). Appends
   * to the bounded `idleReps` ring buffer (oldest dropped at cap) and
   * increments the monotonic `idleRepCount`. `slot` identifies which device
   * slot produced the boundary. `vCon` and `rom` are extracted from the
   * just-closed rep's concentric phase; both are null when the concentric
   * phase held no movement samples.
   */
  recordIdleRep(rep: Rep, slot: string): IdleRep {
    const ts = Date.now();
    const hasConcentric = rep.concentric._movementSampleCount > 0;
    const entry: IdleRep = {
      ts,
      vCon: hasConcentric ? Number(getPhaseMeanVelocity(rep.concentric).toFixed(3)) : null,
      rom: hasConcentric ? getPhaseRangeOfMotion(rep.concentric) : null,
      slot,
      published: false,
    };
    this.idleRepCount += 1;
    if (this.idleReps.length >= IDLE_REP_BUFFER_CAP) {
      this.idleReps = [...this.idleReps.slice(1), entry];
    } else {
      this.idleReps = [...this.idleReps, entry];
    }
    return entry;
  }

  /**
   * Hand the tail of the idle-arm pipeline to the set that was just started
   * (VW-164). The auto-arm path opens a set the instant the first idle rep
   * closes, so that rep — plus the in-progress rep behind it, which is the
   * one the lifter is mid-way through — belongs to the new set rather than to
   * the idle ledger it was detected in.
   *
   * Only the tail is adopted: the idle pipeline accumulates across the whole
   * session (rope positioning, walk-ups, the previous set's stragglers), and
   * dragging all of it into the set would inflate every auto-armed set.
   *
   * No-op when no set is active or the idle pipeline is empty.
   */
  adoptIdleTail(repCount: number): void {
    if (this.set === undefined || this._idleAnalyticsSet === undefined) {
      return;
    }
    const tail = this._idleAnalyticsSet.reps.slice(-repCount);
    this._analyticsSet = { ...this._idleAnalyticsSet, reps: tail };
    // VW-182: from the tail actually moved, not the count requested — a short
    // idle pipeline would otherwise overstate what the set adopted.
    this.set = { ...this.set, reps: [...tail], adoptedRepCount: tail.length };
    this._idleAnalyticsSet = undefined;
  }

  /**
   * The last `count` CLOSED reps of the idle window, oldest first (VW-181).
   *
   * The final rep of the idle analytics set is always the in-progress one —
   * `addSampleToSet` opens it on the eccentric→concentric edge that closed its
   * predecessor — and at a rep boundary it carries a single sample, so it is
   * excluded here. Auto-arm judges the closed reps; they are the only ones
   * with enough data to be judged.
   */
  idleTailClosedReps(count: number): Rep[] {
    if (this._idleAnalyticsSet === undefined) {
      return [];
    }
    return this._idleAnalyticsSet.reps.slice(0, -1).slice(-count);
  }

  /**
   * Drop the last `count` entries from the idle-rep ledger (VW-181). Called
   * when auto-arm adopts reps that were already reported as idle, so the
   * `idle_rep_summary` for the window doesn't claim work that ended up inside
   * the set after all.
   *
   * Returns how the dropped entries split across the reported boundary
   * (VW-185) so the caller can decrement its pending batch by the unreported
   * ones and correct the wire for the rest. Entries the ring buffer already
   * evicted count as `pending`: they predate the buffer cap by 20 reps, and
   * treating them as pending keeps the decrement exactly as it was before.
   */
  forgetIdleReps(count: number): IdleRepReclaim {
    if (count <= 0) return NO_RECLAIM;
    const kept = Math.max(0, this.idleReps.length - count);
    const dropped = this.idleReps.slice(kept);
    this.idleReps = this.idleReps.slice(0, kept);
    this.idleRepCount = Math.max(0, this.idleRepCount - count);
    const published = dropped.filter((entry) => entry.published).length;
    return { pending: count - published, published };
  }

  /**
   * Mark every ledger entry a channel event has now reported (VW-185). Called
   * right after an `idle_rep_summary` flush and after each verbose `idle_rep`
   * publish, so a later reclaim can tell what the consumer has already counted.
   */
  markIdleRepsPublished(): void {
    this.idleReps = this.idleReps.map((entry) =>
      entry.published ? entry : { ...entry, published: true },
    );
  }

  /**
   * Reset the idle-rep counters and ring buffer. Called by `session.start`
   * so the PT skill starts each session from a clean slate. Also clears
   * the idle analytics set so stale phase state from a prior idle window
   * does not bleed into the new session's idle window.
   */
  clearIdleReps(): void {
    this.idleRepCount = 0;
    this.idleReps = [];
    this._idleAnalyticsSet = undefined;
  }

  /**
   * Process a telemetry sample through the idle-arm analytics pipeline.
   * Only runs when no set is active (`this.set === undefined`). Returns the
   * index of the just-closed rep in the idle analytics set if a rep boundary
   * was detected (i.e. `nextRepCount > prevRepCount && nextRepCount >= 2`),
   * or `null` if no boundary fired. The caller is responsible for calling
   * `recordIdleRep` on the returned rep and publishing the channel event.
   *
   * The idle analytics set is allocated lazily on the first call and
   * discarded by `clearIdleReps()`. It is NOT discarded when an active set
   * starts — the idle pipeline pauses while the set is active and resumes
   * when the set ends (the caller gates on `this.set === undefined`).
   */
  processIdleSample(sample: WorkoutSample): Rep | null {
    if (this.set !== undefined) {
      return null;
    }
    if (this._idleAnalyticsSet === undefined) {
      this._idleAnalyticsSet = createSet();
    }
    const prevCount = this._idleAnalyticsSet.reps.length;
    this._idleAnalyticsSet = addSampleToSet(this._idleAnalyticsSet, sample);
    const nextCount = this._idleAnalyticsSet.reps.length;
    if (nextCount > prevCount && nextCount >= 2) {
      // The rep at index `nextCount - 2` just closed (same logic as the
      // active-set pipeline in event-bridge.ts).
      return this._idleAnalyticsSet.reps[nextCount - 2];
    }
    return null;
  }

  /** Install a state rebuilt from the store (VW-1060); see `live-state-hydrate.ts`. */
  restore(state: RestoredLiveState): void {
    this.device = { ...state.device };
    this.session = state.session;
    this.set = state.set;
    this.completedSets = state.completedSets.slice(-COMPLETED_SET_RING_CAP);
    for (const { set, device } of state.completedSets) this.recallUnitReps(set, device);
    if (state.set === undefined) return;
    this.fallbackRepCount = this.recalledFallback(state.set);
    this.recallUnitReps(state.set, state.device);
  }

  /** What {@link appendFirmwareRep} noted about the unit while `set` ran. */
  private recallUnitReps(set: ActiveSet, device: DeviceSnapshot): void {
    for (const rep of unitRepEvents(set)) {
      this.deviceCountedModes.add(modeKey(device));
      this.unitSetOwners.set(rep.setCounter, set.setId);
    }
  }

  /** The count {@link holdFallbackCount} held when the unit first reported in `set`. */
  private recalledFallback(set: ActiveSet): number {
    const first = unitRepEvents(set)[0];
    if (first === undefined || !this.deviceCountedModes.has(modeKey(this.device))) return 0;
    const begun = set.reps.filter((rep) =>
      [...rep.concentric.samples, ...rep.eccentric.samples].some((s) => s.timestamp <= first.ts),
    ).length;
    return begun - 1 >= DEVICE_SILENT_AFTER_SERVER_REPS ? begun : 0;
  }
}

/** The reps the unit announced, without the one a close adds itself (both counters 0). */
function unitRepEvents(set: ActiveSet): FirmwareRep[] {
  return (set.firmwareReps ?? []).filter((rep) => rep.setCounter !== 0 || rep.frameCounter !== 0);
}

/** What {@link LiveState.restore} installs, already cut to one moment. */
export interface RestoredLiveState {
  device: DeviceSnapshot;
  session: ActiveSession;
  set: ActiveSet | undefined;
  /** In closing order, oldest first. */
  completedSets: readonly CompletedSetRecord[];
}

/**
 * F14 helper: the trailing rep is "incomplete" when its eccentric phase
 * carries no samples. The analytics-set pipeline only opens a new rep on an
 * eccentric→concentric transition, so a rep with concentric-only samples is
 * always the in-progress rep mid-cycle — never a completed rep. Returns
 * false on an empty rep array so the caller short-circuits to a no-op slice.
 *
 * Exported because the mid-set trigger summary (`summarizeSetForTrigger`)
 * needs the same judgement: an in-flight rep must not be counted as the set's
 * last rep (VMCP-05.13). One predicate, so the force-close path and the
 * mid-set summary can never disagree about what "finished" means.
 */
export function isTrailingRepIncomplete(reps: readonly Rep[]): boolean {
  if (reps.length === 0) {
    return false;
  }
  const last = reps[reps.length - 1];
  return last.eccentric.samples.length === 0;
}

/**
 * PR4 helper: drop the trailing firmware rep on a force-close without an
 * `onSetSummary` (inactivity_timeout / disconnect) when its enriched VBT rep
 * is provably in-progress. Mirrors the analytics-side `isTrailingRepIncomplete`
 * policy so both pipelines discard the same trailing partial. Returns a copy of
 * the input untouched when no drop was requested, the trailing rep is complete,
 * or the array is absent/empty.
 */
function dropTrailingFirmwareRepIfIncomplete(
  reps: readonly FirmwareRep[],
  drop: boolean,
): FirmwareRep[] {
  if (drop && isTrailingFirmwareRepIncomplete(reps)) {
    return reps.slice(0, -1);
  }
  return [...reps];
}

/**
 * The trailing firmware rep is "incomplete" when its enriched VBT rep exists
 * and carries no eccentric samples — the same signal `isTrailingRepIncomplete`
 * applies to the analytics `reps[]`. A firmware rep with no `enriched` is
 * treated as complete (no VBT evidence it was mid-cycle, so keep it).
 */
function isTrailingFirmwareRepIncomplete(reps: readonly FirmwareRep[]): boolean {
  if (reps.length === 0) {
    return false;
  }
  const enriched = reps[reps.length - 1].enriched;
  if (enriched === undefined) {
    return false;
  }
  return isTrailingRepIncomplete([enriched]);
}

/**
 * The exercise a closing set was done in (VW-1030). The session's name rides along only
 * while the session still points at the set's exercise: a set started before a
 * `session.set_exercise` keeps its own id, and the next exercise's name would mislabel it.
 */
function exerciseAtClose(
  set: ActiveSet,
  session: ActiveSession | undefined,
): Pick<CompletedSetRecord, 'exerciseId' | 'exerciseName'> {
  const sessionName = session?.exerciseId === set.exerciseId ? session?.exerciseName : undefined;
  return {
    ...(set.exerciseId !== undefined ? { exerciseId: set.exerciseId } : {}),
    ...(sessionName !== undefined ? { exerciseName: sessionName } : {}),
  };
}

/**
 * The set without its server-applied watch when an upgrade makes it stale (VW-718): the
 * caller's own watch replaces it, and a new exercise means the plan row no longer applies.
 */
function withoutStaleArmDefaults(
  set: ActiveSet,
  patch: { watch?: ResolvedWatchConfig; exerciseId?: string },
): ActiveSet {
  if (set.armDefaultsSource === undefined) return set;
  const exerciseChanged = patch.exerciseId !== undefined && patch.exerciseId !== set.exerciseId;
  if (patch.watch === undefined && !exerciseChanged) return set;
  const stripped = { ...set };
  delete stripped.armDefaultsSource;
  delete stripped.watch;
  delete stripped.firedTriggers;
  return stripped;
}

function modeKey(device: DeviceSnapshot): string {
  return device.trainingMode ?? 'unknown';
}
