/**
 * Snapshot → panel-props adapter for the Phase 1 dashboard SPA (VMCP-01.45).
 *
 * Pure, framework-free logic: the client-side view of the `/api/snapshot` JSON,
 * unit/format helpers, and the completed-set accumulator that mirrors the legacy
 * `dashboard-html.ts` `updateSetLog` / `updateRestState` state machine exactly.
 *
 * Confidentiality: this module only reads `/api/snapshot` JSON — no protocol bytes, frames,
 * or command codes cross this boundary.
 *
 * Velocity math is routed through `@voltras/workout-analytics`
 * (`getRepPeakVelocity` / `getRepMeanVelocity`) rather than hand-reading
 * `rep.concentric`. Velocities arrive in m/s: the server's bridge converts
 * device-native mm/s once when it builds each `WorkoutSample` (VW-160), so
 * nothing on this side rescales — it only rounds for display.
 */
import {
  getRepMeanVelocity,
  getRepPeakVelocity,
  getSetVelocityLossPct,
  type Rep,
} from '@voltras/workout-analytics';
// Type-only: erased at build, so this adds no titan runtime dependency to this
// otherwise WA-only pure module (safe under the node/vitest test env — no import
// is emitted). These are the shell TopBar's device/state contracts.
import type { Device, DeviceRowState, SessionState } from '@titan-design/react-ui/workout';
// Type-only, same rationale: mirrors the store's four-value set-purpose enum
// (VMCP-02.84) without pulling the store's runtime (sqlite, node:sqlite) into
// this browser bundle.
import type { DashboardControlLevel } from '../../config.js';
import type { PlannedWeightReading } from '../../plan/planned-weight-view.js';
import type { SetPurpose } from '../../store/types.js';
import type { Tier, TierConfidence, TierSource } from '../../tools/tier-signal.js';
// Type-only, same rationale: the declared setup card (VW-275) mirrors
// `store/types.ts`'s `SetupCard` without a runtime dependency.
import type { SetupCard } from '../../store/types.js';
// Type-only, same rationale: the session-pace estimate (VW-290) is computed
// server-side and shipped whole; the client only needs its shape.
import type { SessionPaceView } from '../read-models/session-pace.js';
import type { TrainingIntent, VelocityLossThresholdSource } from '../../schemas/set.js';
import type { FatigueStop } from '../../state/velocity-loss-intent.js';
import type { ResolvedRest } from '../../analytics/rest-defaults.js';
import type { SnapshotResponse, SnapshotRest as ServedRest } from '../read-models/snapshot.js';
// Every user-facing limb/side label goes through here — never off `slotId` inline
// (VMCP-04.12), so the coming snapshot `side` field is a one-function change.
import { limbLabel, limbSlotBadge } from './limb';
// The DISPLAY-only unit conversion (VW-63); the store stays lbs — see mass.ts.
import { convertMass, type MassUnit } from '../../ui/live/mass';

/** Peak concentric velocity (m/s) for a rep, via WA. Null when unavailable. */
function repPeakVelocityMps(rep: Rep): number | null {
  const v = getRepPeakVelocity(rep);
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/**
 * Mean concentric velocity (MCV, m/s) for a rep, via WA. Null when unavailable.
 *
 * MCV is the VBT decision metric: the velocity-loss %, FatigueMeter, and
 * StatusPill verdict all derive from per-rep MCV (`getSetVelocityLossPct`
 * folds `getRepMeanVelocity` over the first/last rep). The live VelocityStrip
 * bars use this — not {@link repPeakVelocityMps} — so the visible bar-to-bar
 * drop is the same quantity as the stated loss %/verdict shown beside it (VW-58).
 */
export function repMeanVelocityMps(rep: Rep): number | null {
  const v = getRepMeanVelocity(rep);
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/**
 * The reps whose mean velocity is final: an open set's reps minus the one still
 * in its concentric. The server appends a rep at its first concentric sample, and
 * until its eccentric starts its mean climbs from zero sample by sample — the
 * same "no eccentric samples" rule as the server's `isTrailingRepIncomplete`.
 * The velocity bars must not read it: each poll lands a different partial value,
 * and the chart replays the live bar's entrance on every change, so one rep grew
 * in two or three times. A rep with no sample arrays at all carries no evidence
 * of being mid-rep and is kept.
 */
export function settledReps(reps: readonly Rep[]): readonly Rep[] {
  const last = reps.at(-1);
  const eccentric = last?.eccentric.samples;
  return Array.isArray(eccentric) && eccentric.length === 0 ? reps.slice(0, -1) : reps;
}

/**
 * Peak CONCENTRIC force (lbs) for a rep. Null when the rep logged no concentric
 * force (empty phase → `peakForce` defaults to 0).
 *
 * Reads `rep.concentric.peakForce` directly rather than WA's `getRepPeakForce`,
 * which returns `max(concentric, eccentric)` — the recap tile is a concentric
 * (lifting) verdict, so folding in eccentric peaks would overstate it. WA force
 * samples are already lbs (`WorkoutSample.force`), so no conversion is needed.
 */
function repPeakConcentricForceLbs(rep: Rep): number | null {
  const f = rep.concentric.peakForce;
  return typeof f === 'number' && Number.isFinite(f) && f > 0 ? f : null;
}

/** Round an m/s velocity to 2 dp as a number for chart props. */
export function roundMps(mps: number | null | undefined): number | null {
  if (mps == null || !Number.isFinite(mps)) return null;
  return Number(mps.toFixed(2));
}

/**
 * Canonical, surface-agnostic view of one set in the hero timeline. Carries the
 * raw WA `Rep[]` as the source of truth; the panel derives RPE / per-rep velocity
 * from it via WA so every consumer gets identical numbers. Plan context
 * (`targetReps` / `targetWeightLbs` / `previous`) is composed app-side — it comes
 * from the session/plan layer, not from WA analytics.
 */
export interface WorkoutSetView {
  setNumber: number;
  /** `'completed'` = a closed set; `'active'` = the in-progress set. */
  kind: 'completed' | 'active';
  /** Full WA reps (source of truth) — RPE / velocity derive from these. */
  reps: readonly Rep[];
  weightLbs: number | null;
  /** Active-set targets (rep-count trigger + working weight); null for completed. */
  targetReps: number | null;
  targetWeightLbs: number | null;
  /** Prior set's performance, for titan SetRow's PREV column. */
  previous: { reps: number; weightLbs: number } | null;
}

/**
 * One entry in the session's ordered planned-exercise list (VW-49). Mirrors the
 * server's `PlannedExerciseView` — the two must stay identical (see server.ts).
 */
export interface PlannedExerciseView {
  /** The catalog exercise id. The server always sends it; optional so older fixtures still type. */
  exerciseId?: string;
  /** Display name, or the exercise id when the catalog carries no name. Never invented. */
  name: string;
  /** 0-based position within the workout template. */
  order: number;
  /** Prescribed set count. */
  sets: number;
  repsLow?: number;
  repsHigh?: number;
  weightLbs?: number;
  /** What `weightLbs` counts (VW-1176); absent when it needs no word beside it. */
  weightReading?: PlannedWeightReading;
  /** True for the exercise the live session is currently on. */
  active: boolean;
}

/** The lifter's tier signal, matching `/api/session-plan`'s `prescription.tier`. */
export interface TierView {
  tier: Tier;
  confidence: TierConfidence;
  source: TierSource;
}

/** Prescribed targets for the active exercise, matching `/api/session-plan`. */
export interface PrescriptionView {
  /**
   * Where the targets come from: a plan the coach attached, or the lifter's last session of
   * the exercise (VW-642). The server always sends it; optional here so payloads and fixtures
   * that predate it still type.
   */
  source?: 'prescribed' | 'derived';
  /**
   * Only on a derived view: when the session it was derived from started, and (VW-908) how
   * many local days ago and whether that is a break. The age is absent from older payloads.
   */
  derivedFrom?: { startedAt: string; daysAgo?: number; stale?: boolean };
  /** Prescribed set count. Always present — `targetSets` is required on a planned exercise. */
  sets: number;
  repsLow?: number;
  repsHigh?: number;
  weightLbs?: number;
  rpe?: number;
  /** Prescribed rest between sets, seconds. Absent when the coach left it unset. */
  restSec?: number;
  /**
   * Target tempo tuple `[eccentric, pauseBottom, concentric, pauseTop]` (seconds),
   * resolved from the coach override (none yet) or the exercise default. Absent when
   * neither resolves — the live view then hides the tempo readout (VW-41).
   */
  tempo?: [number, number, number, number];
  /**
   * The session's FULL ordered planned-exercise list (VW-49), present only when a
   * template attachment resolves — the same condition that produces the prescription
   * itself. Lets the rail render `upcoming` rows beyond the active exercise. Absent
   * when the session carries no plan.
   */
  exercises?: PlannedExerciseView[];
  /**
   * The session-block title (VW-43), composed from the attached template's name and
   * its block's focus/name, e.g. `"Push A · Hypertrophy"`. Absent when the server
   * can't resolve the full template → week → block chain.
   */
  title?: string;
  /** The lifter's tier signal (VW-668). Absent when the server's tier read failed. */
  tier?: TierView;
}

/** Client-side view of a single device entry in the snapshot. */
export interface SnapshotDevice {
  connected?: boolean;
  /** Last-known BLE device id (e.g. `"V-097082"`; DeviceSnapshot.deviceId). */
  deviceId?: string;
  weightLbs?: number;
  trainingMode?: string;
  batteryPercent?: number;
  /** ISO timestamp of the last connection drop (DeviceSnapshot.disconnectedAt). */
  disconnectedAt?: string;
  /** A connect is waiting on the device to accept it (DeviceSnapshot.awaitingAcceptance). */
  awaitingAcceptance?: boolean;
  /** ISO timestamp set while the snapshot is cached pre-disconnect state. */
  staleSinceDisconnect?: string;
  /** Convenience mirror of `staleSinceDisconnect !== undefined`. */
  isStale?: boolean;
}

/** One advisory trigger from the active set's `watch.notifyOn[]` config. */
export interface SnapshotWatchTrigger {
  type: string;
  /** Populated for `rep_count_reached`. */
  value?: number;
  /** Populated for `velocity_loss_exceeded`. */
  pct?: number;
  /** The goal a `velocity_loss_exceeded` threshold was keyed to, when one was (VW-266). */
  intent?: TrainingIntent;
  /** How a `velocity_loss_exceeded` threshold was arrived at (VW-266). */
  thresholdSource?: VelocityLossThresholdSource;
}

/** Client-side view of the active set in the snapshot. */
export interface SnapshotActiveSet {
  /** Already on the wire with the whole `ActiveSet`; tells a pair's two sides apart (VW-956). */
  setId?: string;
  reps?: Rep[];
  /**
   * The count the lifter sees (VW-1084): the unit's own count where it reports reps,
   * which can be lower than `reps.length` when the server's detector counted the settling
   * movement or the rack. Absent from an older server; read it through {@link repCountOf}.
   */
  repCount?: number;
  /** Trigger DSL registered at set.start — carries the configured rep target. */
  watch?: { notifyOn?: SnapshotWatchTrigger[] };
  /** Who is performing this set, when it is not the owner (VW-169). */
  lifter?: string;
  /**
   * Why this set is being performed (VMCP-02.84), stated at `set.start`. Already on the
   * wire — the server ships the whole `ActiveSet` untouched (`buildSnapshotView`) — this
   * just declares the field so the client can read it. Undefined ⇒ a working set; see
   * `summariseClosedSet`'s default (VW-260).
   */
  setPurpose?: SetPurpose;
  /**
   * Which auto-arm mechanism opened this set (VW-265), or undefined for a lifter-started
   * set — same "already on the wire, just declare it" treatment as `setPurpose`. See
   * `ActiveSet.autoCreatedBy` (`state/live-state.ts`) for what each value means.
   */
  autoCreatedBy?: 'guided_load' | 'idle_rep';
  /**
   * Which source set an auto-armed set's watch (VW-720): its plan row, or the assumed
   * default. Absent once an agent's own watch replaces it. See `ActiveSet.armDefaultsSource`.
   */
  armDefaultsSource?: 'plan_row' | 'default';
}

/**
 * The active session's target muscle groups (raw voltras catalog strings, e.g.
 * `'chest'`, `'shoulders'`), joined server-side from the exercise catalog. Drives
 * the BodyMap heatmap (VMCP-01.47). Plain fitness metadata — no protocol data.
 */
export interface SnapshotActiveExercise {
  primaryMuscles: string[];
  secondaryMuscles: string[];
}

/**
 * One finished set as the server ships it (VW-70): the finalized set plus the
 * device snapshot captured at close. The client runs {@link summariseClosedSet}
 * over these — the same derivation the live accumulator used — so the rail /
 * recap / totals are identical whether reconstructed live or read back durably.
 */
export interface SnapshotCompletedSet {
  set: SnapshotActiveSet;
  device: SnapshotDevice | null;
  /** Shared by the two sides of one live-paired bilateral effort (VW-956). */
  bilateralGroupId?: string;
  /** The limb, when the slot's device was bound to one at close. */
  side?: 'left' | 'right';
  /** The exercise the set was done in, taken at close (VW-1030); absent from an older server. */
  exerciseId?: string;
  /** That exercise's display name, absent when the server could not name it. */
  exerciseName?: string;
  /** The units' note on a bar they share, only when they disagree (VW-1102). */
  barNote?: string;
  /** `rigid` on one unit of a bar two units share (VW-1105). */
  coupling?: 'rigid';
}

/** A shared bar's rig as the snapshot carries it (VW-1112). Absent fields are unknown. */
export interface SnapshotBarRig {
  id: string;
  movingMassLbs?: number;
  uncertaintyLbs?: number;
  frictionLbs?: number;
  method?: 'bar_lift_test' | 'stated' | 'maker';
}

/** One slot's device entry on the snapshot, with its OWN sets (VW-71). */
export interface SnapshotDeviceEntry {
  slotId: string;
  device: SnapshotDevice;
  /**
   * This slot's own active + completed sets (VW-71). The top-level {@link
   * Snapshot.sets} reports only the primary slot's; this per-slot field is what the
   * dual (bilateral) view reads so each limb reflects its own device. Optional so a
   * slot with no set state (or a pre-VW-71 server / hand-built test snapshot) omits
   * it — the dual view then shows an awaiting state for that side, never a fake one.
   */
  sets?: { active: SnapshotActiveSet | null; completed?: SnapshotCompletedSet[] };
  /** When a load was last set on this unit and read back, by the server's clock (VW-1143). */
  loadConfirmedAt?: number;
  /** Whether the cable is loaded. `unknown` or absent may be loaded (VW-1143). */
  loadState?: 'loaded' | 'unloaded' | 'unknown';
}

/** Client-side view of the `/api/snapshot` JSON shape (server: buildSnapshot). */
export interface Snapshot {
  session: { sessionId: string; exerciseName?: string; lifter?: string } | null;
  devices: SnapshotDeviceEntry[];
  /**
   * `active` is the in-progress set; `completed` is the current session's
   * finished sets, oldest-first (VW-70). `completed` is optional so hand-built
   * test snapshots and older servers fall back to the legacy client-side
   * active→null accumulator.
   */
  sets: { active: SnapshotActiveSet | null; completed?: SnapshotCompletedSet[] };
  /** Target muscles for the active exercise; null when idle / unknown. */
  activeExercise?: SnapshotActiveExercise | null;
  /**
   * The active exercise's reference setup card at exercise start (VW-275) —
   * the most recently confirmed card, or a digest-seeded landmark default.
   * Null with no active exercise or no card resolved either way.
   */
  expectedSetupCard?: SetupCard | null;
  /**
   * The session's pace against its attached plan (VW-290). Null — and absent on
   * an older server or a hand-built test snapshot — when no plan is attached;
   * the rail footer then stays hidden rather than showing an invented budget.
   */
  sessionPace?: SessionPaceView | null;
  /**
   * The active exercise's velocity-loss stop threshold (VW-440) for a set with no watch
   * threshold of its own. Absent on an older server or a hand-built test snapshot.
   */
  fatigueStop?: FatigueStop;
  /**
   * The rest to count down after the last set, with its provenance (VW-441). Null with no
   * session open; absent on an older server or a hand-built test snapshot.
   */
  rest?: SnapshotRest | null;
  /**
   * How the active exercise's two units are joined (VW-1105). `rigid` with both units bound
   * is a bar they share: the wall draws one lane, one count and one load. Absent on an
   * older server or a hand-built test snapshot, which reads as not a bar.
   */
  unitCoupling?: 'rigid' | 'independent' | null;
  /**
   * The rig a shared bar names (VW-1112): its weight and how it was found. Null on a bar that
   * names none; a rig with no `movingMassLbs` was never weighed. Absent reads as no rig, so the
   * wall says the bar weight is not measured and never shows a bar number.
   */
  barRig?: SnapshotBarRig | null;
  /**
   * What a screen may do to the units (VW-848), fixed when the server starts. Absent on an
   * older server or a hand-built test snapshot, which reads as `off`.
   */
  control?: DashboardControlLevel;
  /**
   * Whether any unit may hold a load (VW-848), as the server reads it. Absent on an older
   * server or a hand-built test snapshot, which reads as true.
   */
  mayBeLoaded?: boolean;
  /** A Connect tapped on any screen (VW-1303): the side it waits on, or null while it looks. */
  connecting?: SnapshotResponse['connecting'];
  /** Units that are not connected and may hold a load (VW-1281). Absent on an older server. */
  rememberedLoads?: SnapshotResponse['rememberedLoads'];
  /** The server is about to end, and leaves any load on (VW-1281). */
  isStopping?: boolean;
  /** Whether that stop may leave a load on. Absent reads as true. */
  mayLeaveLoadOn?: boolean;
  /** Sent back untouched with a command (VW-1143). */
  freshness?: SnapshotResponse['freshness'];
  /** What "Next exercise" would move to; null when a tap would be refused. */
  nextExercise?: SnapshotResponse['nextExercise'];
  /** The planned set the rest leads into; null, or absent from an older server, when not certain. */
  restNext?: SnapshotResponse['restNext'];
  /** What "Start workout" would open; null when there is nothing to start. */
  workoutOffer?: SnapshotResponse['workoutOffer'];
  /** The workout a restart cut off (VW-1282); null, or absent from an older server, with none. */
  unfinishedWorkout?: SnapshotResponse['unfinishedWorkout'];
  /** What "Apply" would set each unit to, or why there is nothing to offer. */
  offeredLoad?: SnapshotResponse['offeredLoad'];
  /**
   * Monotonic server send-order stamp (VMCP-03.04). Present on both the poll
   * response and the `snapshot` SSE push; the store applies a snapshot only when
   * its `rev` is strictly newer, so the fast push and slow poll can't clobber
   * each other. Absent on hand-built/empty snapshots (treated as always-apply).
   */
  rev?: number;
}

// ── Formatters (mirror legacy dashboard-html.ts) ─────────────────────────────

/** Format an m/s velocity as `"0.74 m/s"`, or the em-dash placeholder. */
export function fmtVelocity(mps: number | null | undefined): string {
  if (mps == null || !Number.isFinite(mps)) return '—';
  return `${mps.toFixed(2)} m/s`;
}

/**
 * Format a pounds value in `unit` as `"135.0 lbs"` / `"61.2 kg"`, or the em-dash
 * placeholder. The source value is always lbs (VW-63); `unit` only picks the
 * DISPLAY conversion (via `mass.ts`) — nothing here is written back to the store.
 */
export function fmtWeight(lbs: number | null | undefined, unit: MassUnit = 'lbs'): string {
  if (lbs == null || !Number.isFinite(lbs)) return '—';
  return `${convertMass(lbs, unit).toFixed(1)} ${unit}`;
}

/** camelCase / PascalCase training mode → spaced words (`weightTraining`→`weight Training`). */
export function fmtMode(mode: string | null | undefined): string {
  if (mode == null) return '—';
  return mode.replace(/([A-Z])/g, ' $1').trim();
}

/** Elapsed milliseconds → `M:SS`. */
export function fmtElapsed(ms: number): string {
  const totalSec = Math.floor(ms / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${min}:${String(sec).padStart(2, '0')}`;
}

// ── Current-set view model ───────────────────────────────────────────────────

export interface CurrentSetView {
  active: boolean;
  weight: string;
  mode: string;
  reps: number;
  /** Configured rep target (`rep_count_reached` trigger value), or null. */
  repTarget: number | null;
  /** `"3 of 8 reps"` when a target is configured, else `"3 reps"`. */
  repsLabel: string;
  /** Live set velocity-loss %, via WA `getSetVelocityLossPct`. `"—"` if <2 reps. */
  velocityLoss: string;
  /** Numeric sibling of {@link velocityLoss}: raw loss %, or null when unshown. */
  velocityLossPct: number | null;
  latestPeakVelocity: string;
  /** Per-rep peak velocities in m/s, ordered by rep, for the VelocityStrip. */
  velocitiesMps: number[];
  /** Which auto-arm mechanism opened this set (VW-265), or null for a lifter-started set. */
  autoCreatedBy: 'guided_load' | 'idle_rep' | null;
}

/**
 * The one device a single-device view should speak for.
 *
 * `devices[0]` is the wrong answer on a bilateral rig (VW-166): the `primary`
 * slot is allocated but never connected once both cables are bound to
 * `left`/`right`, so the wall read OFFLINE while both limbs were live.
 * Preference order:
 *
 *   1. the slot carrying the active set — a mid-set drop must still read
 *      OFFLINE, so this wins over a connected bystander slot;
 *   2. any connected slot — the bilateral case, where `primary` is dead weight;
 *   3. the first entry — keeps a lone disconnected device reading OFFLINE
 *      rather than downgrading it to the softer WAITING;
 *   4. null when the snapshot carries no slots at all.
 */
export function pickRepresentativeDevice(snapshot: Snapshot): SnapshotDevice | null {
  const entries = snapshot.devices;
  const active = entries.find((entry) => entry.sets?.active != null);
  if (active !== undefined) return active.device;
  const connected = entries.find((entry) => entry.device.connected === true);
  if (connected !== undefined) return connected.device;
  return entries[0]?.device ?? null;
}

/**
 * Whether any unit has a set in progress. The top-level `sets.active` is the first slot's
 * alone, so a second unit still mid-set shows only on its own entry (VW-71).
 */
export function hasOpenSet(snapshot: Snapshot): boolean {
  return (
    snapshot.sets.active !== null || snapshot.devices.some((entry) => entry.sets?.active != null)
  );
}

type LoadBannerInput = Pick<Snapshot, 'rememberedLoads' | 'isStopping' | 'mayLeaveLoadOn'>;

/** The server is stopping, and a unit may hold a load that this leaves on (VW-1281). */
export function isLeavingLoadOn(snapshot: LoadBannerInput | null): boolean {
  return snapshot?.isStopping === true && snapshot.mayLeaveLoadOn !== false;
}

/** A unit that is away may hold a load, or the server is about to leave one on (VW-1281). */
export function isLoadBannerShown(snapshot: LoadBannerInput | null): boolean {
  return isLeavingLoadOn(snapshot) || (snapshot?.rememberedLoads ?? []).length > 0;
}

/** Whether the server lets a screen release the load (VW-848). Every level above `off` does. */
export function allowsRelease(snapshot: Snapshot | null): boolean {
  return (snapshot?.control ?? 'off') !== 'off';
}

/** Whether the server lets a screen start, move on and end a workout (VW-1143). */
export function allowsWorkout(snapshot: Snapshot | null): boolean {
  return snapshot?.control === 'workout' || snapshot?.control === 'load';
}

/** Read the configured rep target from the set's `watch.notifyOn` triggers. */
function resolveRepTarget(set: SnapshotActiveSet): number | null {
  const triggers = set.watch?.notifyOn;
  if (!Array.isArray(triggers)) return null;
  for (const t of triggers) {
    if (t.type === 'rep_count_reached' && typeof t.value === 'number') return t.value;
  }
  return null;
}

/** `"3 of 8 reps"` / `"3 reps"` / `"1 rep"`. */
function fmtRepsLabel(count: number, target: number | null): string {
  if (target != null) return `${count} of ${target} reps`;
  return `${count} ${count === 1 ? 'rep' : 'reps'}`;
}

/**
 * Live set velocity-loss %, routed through WA `getSetVelocityLossPct` (never
 * hand-rolled). WA needs at least two reps with real concentric-phase samples;
 * under two reps, or when WA can't derive a finite mean (e.g. reps carrying no
 * movement samples), we render the em-dash placeholder rather than `0%`.
 */
/**
 * Raw live velocity-loss %, or null when WA can't derive one (<2 reps, or reps
 * without finite concentric samples). The numeric source shared by the display
 * string and the auto-reg visuals (StatusPill / FatigueMeter / LiveAuraFrame),
 * so needle, verdict, and text always agree.
 */
function computeVelocityLossPct(reps: Rep[]): number | null {
  if (reps.length < 2) return null;
  const pct = getSetVelocityLossPct({ reps });
  return Number.isFinite(pct) ? pct : null;
}

function fmtVelocityLoss(reps: Rep[]): string {
  const pct = computeVelocityLossPct(reps);
  return pct === null ? '—' : `${Math.round(pct)}%`;
}

/** The device's own weight setting; the in-progress heartbeat carries no weight. */
function resolveWeightLbs(device: SnapshotDevice | null): number | null {
  return device?.weightLbs ?? null;
}

/** A set's headline rep count: the server's `repCount`, else its rep rows (VW-1084). */
export function repCountOf(set: SnapshotActiveSet): number {
  if (typeof set.repCount === 'number') return set.repCount;
  return Array.isArray(set.reps) ? set.reps.length : 0;
}

export function buildCurrentSet(snapshot: Snapshot, displayUnit: MassUnit = 'lbs'): CurrentSetView {
  const set = snapshot.sets.active;
  if (!set) {
    return {
      active: false,
      weight: '—',
      mode: '—',
      reps: 0,
      repTarget: null,
      repsLabel: '—',
      velocityLoss: '—',
      velocityLossPct: null,
      latestPeakVelocity: '—',
      velocitiesMps: [],
      autoCreatedBy: null,
    };
  }
  const device = pickRepresentativeDevice(snapshot);
  const reps = Array.isArray(set.reps) ? set.reps : [];
  const latest = reps.length > 0 ? reps[reps.length - 1] : null;
  const repTarget = resolveRepTarget(set);

  // MEAN concentric velocity per rep (not peak): the VelocityStrip bars must
  // read the same metric as the velocity-loss %/FatigueMeter/StatusPill rendered
  // beside them, so the visible bar-drop and the stated loss %/verdict agree
  // across the room (VW-58). Unrounded: titan bands each bar on the exact loss and
  // formats the number itself, so a bar and the aura agree at a band edge (titan 0.21.1).
  // Settled reps only: a bar lands once, at its final value.
  // The loss % (and the aura and stop strip it feeds) reads the same settled reps: a
  // partial rep's climbing mean reads as a collapse until its concentric ends.
  const settled = [...settledReps(reps)];
  const velocitiesMps: number[] = [];
  for (const rep of settled) {
    velocitiesMps.push(repMeanVelocityMps(rep) ?? 0);
  }

  return {
    active: true,
    weight: fmtWeight(resolveWeightLbs(device), displayUnit),
    mode: fmtMode(device?.trainingMode),
    reps: repCountOf(set),
    repTarget,
    repsLabel: fmtRepsLabel(repCountOf(set), repTarget),
    velocityLoss: fmtVelocityLoss(settled),
    velocityLossPct: computeVelocityLossPct(settled),
    latestPeakVelocity: fmtVelocity(latest ? repPeakVelocityMps(latest) : null),
    velocitiesMps,
    autoCreatedBy: set.autoCreatedBy ?? null,
    ...(set.watch !== undefined ? { watch: set.watch } : {}),
  };
}

// ── Connection status + battery (safety-case header) ─────────────────────────

export type ConnectionTone = 'success' | 'warning' | 'error';

/**
 * Header connection state, derived from the ACTUAL device snapshot rather than
 * only whether the HTTP poll succeeded. This is the "hands on the machine, eyes
 * across the room" safety surface: a green dot must mean the cable is live, not
 * merely that the sidecar answered.
 */
export interface ConnectionStatus {
  tone: ConnectionTone;
  /** Short text label (accessibility — color alone is insufficient). */
  label: string;
  connected: boolean;
  /** ISO disconnect time to surface in the safety banner, when known. */
  disconnectedAt: string | null;
  /** Render the visible disconnect banner. */
  showBanner: boolean;
}

/**
 * Fold the device snapshot + HTTP poll status into one header state.
 * Priority: sidecar-unreachable → awaiting-acceptance → device-offline → device-stale → poll-lag →
 * awaiting-first-connect → live.
 */
export function buildConnectionStatus(
  snapshot: Snapshot,
  pollStatus: 'ok' | 'stale' | 'error',
): ConnectionStatus {
  const device = pickRepresentativeDevice(snapshot);
  // Sidecar unreachable — we cannot vouch for device state at all.
  if (pollStatus === 'error') {
    return {
      tone: 'error',
      label: 'NO SIGNAL',
      connected: false,
      disconnectedAt: device?.disconnectedAt ?? null,
      showBanner: true,
    };
  }
  if (device?.awaitingAcceptance === true) {
    return {
      tone: 'warning',
      label: 'ACCEPT ON DEVICE',
      connected: false,
      disconnectedAt: null,
      showBanner: false,
    };
  }
  if (device && device.connected === false) {
    return {
      tone: 'error',
      label: 'OFFLINE',
      connected: false,
      disconnectedAt: device.disconnectedAt ?? device.staleSinceDisconnect ?? null,
      showBanner: true,
    };
  }
  if (device && device.staleSinceDisconnect != null) {
    return {
      tone: 'warning',
      label: 'STALE',
      connected: false,
      disconnectedAt: device.disconnectedAt ?? device.staleSinceDisconnect,
      showBanner: false,
    };
  }
  if (pollStatus === 'stale') {
    return {
      tone: 'warning',
      label: 'STALE',
      connected: Boolean(device?.connected),
      disconnectedAt: null,
      showBanner: false,
    };
  }
  if (!device) {
    return {
      tone: 'warning',
      label: 'WAITING',
      connected: false,
      disconnectedAt: null,
      showBanner: false,
    };
  }
  return {
    tone: 'success',
    label: 'LIVE',
    connected: true,
    disconnectedAt: null,
    showBanner: false,
  };
}

// ── Shell TopBar mappers (real connection + session state) ───────────────────

/**
 * Fold one device's snapshot + the HTTP poll status into a titan connection
 * state. Priority mirrors {@link buildConnectionStatus}: sidecar-unreachable →
 * device-offline → stale/degraded → live. A green dot must mean the cable is
 * actually live, not merely that the sidecar last answered.
 */
function deviceConnState(
  device: SnapshotDevice,
  pollStatus: 'ok' | 'stale' | 'error',
): DeviceRowState {
  // Sidecar unreachable — we can't vouch for device state at all.
  if (pollStatus === 'error') return 'lost';
  if (device.awaitingAcceptance === true) return 'available';
  if (device.connected === false) return 'lost';
  if (device.staleSinceDisconnect != null || device.isStale) return 'degraded';
  if (pollStatus === 'stale') return device.connected ? 'degraded' : 'lost';
  return device.connected ? 'connected' : 'available';
}

/**
 * The connected Voltra(s) as titan {@link Device}s for the shell TopBar's
 * connection glyph + dropdown — sourced from the REAL device snapshot (slot
 * binding + BLE id + connection flag), never a fixture.
 */
export function buildTopBarDevices(
  snapshot: Snapshot,
  pollStatus: 'ok' | 'stale' | 'error',
): Device[] {
  return snapshot.devices.map((entry) => ({
    id: entry.device.deviceId ?? entry.slotId,
    nickname: limbLabel(entry),
    slot: limbSlotBadge(entry),
    state: deviceConnState(entry.device, pollStatus),
  }));
}

/**
 * Global session state for the shell TopBar status pill: an in-progress set →
 * `live`, a session between sets → `rest`, no session → `idle`. Mirrors the
 * live page's own live/rest split so the pill and the stage never disagree.
 * Before the first set there is nothing to rest from, so that is `idle` too (VW-1273).
 */
export function buildSessionState(snapshot: Snapshot): SessionState {
  if (!snapshot.session) return 'idle';
  if (snapshot.sets.active) return 'live';
  return hasNoSetYet(snapshot) ? 'idle' : 'rest';
}

/** False when an older server sends no list of finished sets, because then nobody knows. */
function hasNoSetYet({ sets, devices }: Snapshot): boolean {
  if (sets.completed === undefined || sets.completed.length > 0) return false;
  return devices.every((entry) => (entry.sets?.completed ?? []).length === 0);
}

// ── Completed-set accumulator (mirrors legacy updateSetLog/updateRestState) ───

export interface CompletedSet {
  weightLbs: number | null;
  mode: string | null;
  repCount: number;
  /**
   * The exercise this set was done in, so consumers can split a multi-exercise log: the
   * active-exercise rail row counts only its own sets while the session rollup sums all
   * (VW-50 / VW-52). Read from the server's record of the set (VW-1030); see
   * {@link completedEntryExerciseName} for a record that predates it. Null when no name
   * is known.
   */
  exerciseName: string | null;
  /** Best (max) per-rep peak concentric velocity for the set, in m/s. */
  bestPeakVelocityMps: number | null;
  /**
   * Best (max) per-rep peak CONCENTRIC force for the set, in lbs (VW-61). Lets the
   * rest recap show the just-closed set's peak force (VW-45 is live-overlay-only, so
   * it vanishes the instant rest begins). Null when no rep logged concentric force.
   */
  peakForceLbs: number | null;
  /**
   * Full WA `Rep[]` retained at set-close (source of truth). The reps are
   * already in `SnapshotActiveSet.reps` before the set closes, so retaining
   * them costs no backend/wire change and lets the hero derive RPE, per-rep
   * velocity (and, later, tempo) via the shared view-model mappers — which the
   * scalar summary fields structurally cannot.
   */
  reps: Rep[];
  /**
   * Why this set was performed (VW-260), defaulted from the wire-optional
   * `SnapshotActiveSet.setPurpose` at this boundary so every consumer reads a
   * concrete value — the same "resolve once, read a value" treatment `mode` gets.
   */
  setPurpose: SetPurpose;
  /**
   * Which auto-arm mechanism opened this set (VW-265), or null for a lifter-started set —
   * same defaulting boundary as `setPurpose`, off the wire-optional `SnapshotActiveSet`.
   * Optional so a fixture built before this field existed still type-checks.
   */
  autoCreatedBy?: 'guided_load' | 'idle_rep' | null;
  /** The set's advisory triggers, kept so its own stop threshold survives the close (VW-440). */
  watch?: SnapshotActiveSet['watch'];
  /** Shared by the two sides of one bilateral effort (VW-956); null for a lone set. */
  bilateralGroupId?: string | null;
  /** The limb, when the set is one bound side; null otherwise. */
  side?: 'left' | 'right' | null;
  /**
   * On a bar two units share, when they disagree (VW-1102): `units 8/9, counted 8 (…)`.
   * An instrument note; `repCount` is already the bar's one count. Null otherwise.
   */
  barNote?: string | null;
  /** `rigid` when this set is one unit of a bar two units share (VW-1105); null otherwise. */
  coupling?: 'rigid' | null;
}

/** The rest as the wire carries it; a hand-built test snapshot may leave the adjustment out. */
export type SnapshotRest = ResolvedRest & Partial<Omit<ServedRest, keyof ResolvedRest>>;

export interface AccumulatorState {
  /** Whether a set was active at the previous tick. */
  prevSetActive: boolean;
  /** Active-set snapshot saved at the previous tick (read when the set closes). */
  lastActiveSet: SnapshotActiveSet | null;
  /** Device snapshot saved at the same tick as `lastActiveSet`. */
  lastActiveDevice: SnapshotDevice | null;
  /** Exercise name saved at the same tick as `lastActiveSet`, tagged onto the closed set. */
  lastActiveExerciseName: string | null;
  /** Session id seen at the previous tick — detects session change. */
  lastSessionId: string | null;
  /** Completed sets accumulated during the current session. */
  setLog: CompletedSet[];
  /**
   * When the running rest began, on this client's clock but worked out from the server's
   * elapsed time (VW-1128), so a page opened mid-rest counts from the set's real end. Null if none.
   */
  restStartMs: number | null;
  /** The rest {@link restStartMs} belongs to. */
  restId: string | null;
  /**
   * Unix-ms when the set currently open began; null while none is. The mirror image of
   * {@link restStartMs}, and read by anything that has to dismiss itself when the lifter
   * goes back to work — the isometric verdict card (VW-264) is the first such consumer.
   * Observed, not authoritative: it is the tick the transition was SEEN on, so a client
   * that joined mid-set has none until the next set starts.
   */
  setStartMs: number | null;
}

export function initialAccumulatorState(): AccumulatorState {
  return {
    prevSetActive: false,
    lastActiveSet: null,
    lastActiveDevice: null,
    lastActiveExerciseName: null,
    lastSessionId: null,
    setLog: [],
    restStartMs: null,
    restId: null,
    setStartMs: null,
  };
}

function summariseClosedSet(
  set: SnapshotActiveSet,
  device: SnapshotDevice | null,
  exerciseName: string | null,
): CompletedSet {
  const reps = Array.isArray(set.reps) ? set.reps : [];
  let bestPeak: number | null = null;
  let peakForce: number | null = null;
  for (const rep of reps) {
    const v = repPeakVelocityMps(rep);
    if (v != null && (bestPeak === null || v > bestPeak)) bestPeak = v;
    const f = repPeakConcentricForceLbs(rep);
    if (f != null && (peakForce === null || f > peakForce)) peakForce = f;
  }
  const weightLbs = resolveWeightLbs(device);
  return {
    weightLbs,
    mode: device?.trainingMode ?? null,
    repCount: repCountOf(set),
    exerciseName,
    bestPeakVelocityMps: bestPeak,
    peakForceLbs: peakForce,
    reps: [...reps],
    setPurpose: set.setPurpose ?? 'working',
    autoCreatedBy: set.autoCreatedBy ?? null,
    ...(set.watch !== undefined ? { watch: set.watch } : {}),
  };
}

/**
 * A finished set's own exercise name (VW-1030). A record from a server that predates the
 * field carries neither id nor name, and falls back to the session's current exercise, the
 * tagging every set had before. A record with an id but no name stays nameless rather than
 * borrowing the session's, which may belong to a different exercise.
 */
export function completedEntryExerciseName(
  entry: SnapshotCompletedSet,
  sessionExerciseName: string | null,
): string | null {
  if (entry.exerciseName !== undefined) return entry.exerciseName;
  return entry.exerciseId === undefined ? sessionExerciseName : null;
}

function summariseCompletedEntry(
  entry: SnapshotCompletedSet,
  sessionExerciseName: string | null,
): CompletedSet {
  const exerciseName = completedEntryExerciseName(entry, sessionExerciseName);
  return {
    ...summariseClosedSet(entry.set, entry.device, exerciseName),
    bilateralGroupId: entry.bilateralGroupId ?? null,
    side: entry.side ?? null,
    barNote: entry.barNote ?? null,
    coupling: entry.coupling ?? null,
  };
}

/**
 * The other limb's half of each bilateral pair in the session's own log (VW-956).
 * A dual rig runs one session per slot and `sets.completed` carries only the first
 * slot's, so a pair's partner side is read from its own slot's entry. The Live page
 * ranks these alongside the log so a lighter side is not taken for a warm-up, and
 * never counts them: each pair is already one row in the log.
 */
export function bilateralPartnerSides(snapshot: Snapshot): CompletedSet[] {
  const own = snapshot.sets.completed ?? [];
  const groupIds = new Set(own.flatMap((entry) => entry.bilateralGroupId ?? []));
  if (groupIds.size === 0) return [];
  const ownSetIds = new Set(own.map((entry) => entry.set.setId));
  const exerciseName = snapshot.session?.exerciseName ?? null;
  return snapshot.devices
    .flatMap((slot) => slot.sets?.completed ?? [])
    .filter(
      (entry) =>
        entry.bilateralGroupId !== undefined &&
        groupIds.has(entry.bilateralGroupId) &&
        !ownSetIds.has(entry.set.setId),
    )
    .map((entry) => summariseCompletedEntry(entry, exerciseName));
}

/** Two readings of one rest's start this close differ by delivery time, not by a clock change. */
const REST_START_JITTER_MS = 1000;

/**
 * When the running rest began. The server's elapsed time decides; this client's own view of
 * the set closing never does. Delivery delay can only make a rest look younger, so the earliest
 * reading of the same rest is kept and the countdown never steps back.
 */
function nextRestStart(state: AccumulatorState, snapshot: Snapshot, nowMs: number): number | null {
  // A session that just ended keeps its clock: it is what tells the page that a session
  // closed, rather than that none was ever open (`stageIsEnded`).
  if (snapshot.session === null) {
    return state.restStartMs ?? (state.prevSetActive ? nowMs : null);
  }
  const { elapsedMs = null, restId = null } = snapshot.rest ?? {};
  if (elapsedMs === null) return null;
  const startMs = nowMs - elapsedMs;
  const previous = state.restId === restId ? state.restStartMs : null;
  if (previous === null || Math.abs(startMs - previous) >= REST_START_JITTER_MS) return startMs;
  return Math.min(startMs, previous);
}

/**
 * Fold a new snapshot into the accumulator. Pure: returns the next state.
 * Order matches the legacy poll loop — set-log accrual (reads the previous
 * tick's active/device snapshots) then rest-state transition — so a set that
 * closes between two ticks is logged with the weight/mode captured at the tick
 * it was still open.
 */
export function reduceSnapshot(
  state: AccumulatorState,
  snapshot: Snapshot,
  nowMs: number,
): AccumulatorState {
  const sessionId = snapshot.session?.sessionId ?? null;
  const activeSet = snapshot.sets.active;
  const device = pickRepresentativeDevice(snapshot);

  let setLog = state.setLog;
  let lastSessionId = state.lastSessionId;

  // Session changed (or ended) — clear the log.
  if (sessionId !== lastSessionId) {
    setLog = [];
    lastSessionId = sessionId;
  }

  const serverCompleted = snapshot.sets.completed;
  if (serverCompleted !== undefined) {
    // VW-70: the server ships the current session's finished sets, so rebuild the
    // log from them every tick. This is authoritative and idempotent (the same
    // list re-summarised each poll), and — unlike the active→null accrual below —
    // it survives a page reload or a late SSE join because it doesn't depend on
    // having observed the live set-close transition. Each set keeps the exercise it
    // was done in (VW-1030): a session can change exercise between sets.
    const exerciseName = snapshot.session?.exerciseName ?? null;
    setLog = serverCompleted.map((entry) => summariseCompletedEntry(entry, exerciseName));
  } else if (state.prevSetActive && !activeSet && state.lastActiveSet !== null) {
    // Legacy fallback (server without VW-70 completed-set exposure): a set just
    // closed, so push the snapshot saved at the previous tick, tagged with the
    // exercise active at that tick.
    setLog = [
      ...setLog,
      summariseClosedSet(state.lastActiveSet, state.lastActiveDevice, state.lastActiveExerciseName),
    ];
  }

  // Save this tick's active-set + device + exercise snapshots together for next-tick close.
  const lastActiveSet = activeSet ? activeSet : null;
  const lastActiveDevice = activeSet ? device : null;
  const lastActiveExerciseName = activeSet ? (snapshot.session?.exerciseName ?? null) : null;

  // Rest-timer transitions.
  const setIsActive = !!activeSet;
  const restStartMs = nextRestStart(state, snapshot, nowMs);

  // Set-start clock, the mirror of the rest clock above.
  let setStartMs = state.setStartMs;
  if (!state.prevSetActive && setIsActive) setStartMs = nowMs;
  if (state.prevSetActive && !setIsActive) setStartMs = null;

  return {
    prevSetActive: setIsActive,
    lastActiveSet,
    lastActiveDevice,
    lastActiveExerciseName,
    lastSessionId,
    setLog,
    restStartMs,
    restId: snapshot.rest?.restId ?? null,
    setStartMs,
  };
}
