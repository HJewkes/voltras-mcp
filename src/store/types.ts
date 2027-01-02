// Persistence contracts for voltras-mcp.
//
// Mirrors the WA-04 target schema so the SQLite
// implementation in `src/store/sqlite-store.ts` can be swapped for a thin
// adapter over `@voltras/workout-analytics` storage once that package ships.
//
// `StoredRep extends Rep` together with the `_STORED_REP_SHAPE_CHECK`
// compile-time `satisfies` assertion locks our stored shape to the upstream
// analytics `Rep` interface.
// If `@voltras/workout-analytics` changes the `Rep` shape, this file fails to
// compile and the schema drift surfaces in CI rather than at runtime.
//
// Designed in tandem with the first PR of the WA-04 plan. The accompanying
// `src/store/sqlite-store.ts` (Task 07) provides the only built-in
// implementation of `SessionStore`.
//
// NOTE: `TrainingModeName` is defined here as a string alias rather than
// imported from `src/schemas/common.ts` because schemas land in a parallel
// task; the alias will be unified once both branches merge.
import type { BaselineKey, Rep } from '@voltras/workout-analytics';

import type { RirVelocityFit } from '../analytics/rir-velocity.js';
import type { ReportedRir } from '../schemas/set.js';
import type { BodyFatSource } from '../analytics/body-fat-sources.js';
import type { LeannessBand } from './leanness-band.js';
import type {
  BodyMetricDatePrecision,
  BodyMetricSource,
  WeightMilestoneKind,
} from './body-metric-source.js';
import type { RecompMode } from './diet-phase.js';
import type { AccountabilityState } from '../accountability/types.js';
import type { TrainingIntent } from '../schemas/set.js';
import type { AsymmetryEquation } from '../state/isometric-protocol.js';
import type { AnchorSelectionReport } from './exercise-baselines.js';
import type { FailureVerdict } from './failure-harvest.js';
import type { AttachmentAnswers, Gear, Movement } from '../coaching/types.js';
import type { StoredReturnClearance } from '../profile/return-clearance.js';
import type { KeptReason } from './kept-reason.js';
import type { SessionKind, SessionKindFilter } from './session-kind.js';

/** String form of the SDK's `TrainingMode` enum (e.g. `"WeightTraining"`). */
export type TrainingModeName = string;

/**
 * The implicit local user (VMCP-01.72b, N12). Declared here rather than in
 * `sqlite-store.ts` so the tool layer can depend on the persistence
 * CONTRACT for this constant instead of reaching into the store's SQLite
 * implementation for it — `sqlite-store.ts` re-exports it for backward
 * compatibility with existing call sites. v6 introduces a user dimension
 * across the whole schema; a single-user history is modelled as one row
 * rather than as a special case, so multi-user does not require
 * retrofitting every query later.
 */
export const LOCAL_USER_ID = 'local';

/**
 * Physical limb a set was performed with. Mirrors `PhysicalSide` in
 * `state/slot-bindings.ts`, declared locally so the persistence contracts stay
 * free of runtime-layer imports (same reasoning as `TrainingModeName` above).
 */
export type StoredSide = 'left' | 'right';

/**
 * The limb a caller stated for a set (VW-1055): one side, or `'both'` for one set on one unit
 * worked by both limbs together (a two-hand row). `'both'` has no body side.
 */
export type StoredLimb = StoredSide | 'both';

/**
 * How the two units of a two-unit set were joined (VW-1097). `'rigid'`: both cables on one
 * bar or one handle, so they move together and a gap between them is the rig, not the
 * lifter. `'independent'`: each unit has its own handle or limb.
 */
export type UnitCoupling = 'rigid' | 'independent';

/**
 * How a rig's weight was found (VW-1107): `'bar_lift_test'` measured at the rack by raising
 * and lowering the unit settings until the bar moved; `'stated'` someone's own figure, not
 * measured; `'maker'` the maker's published figure.
 */
export type RigMethod = 'bar_lift_test' | 'stated' | 'maker';

/**
 * One row of `rigs` (v55, VW-1107): a bar and its fittings that two units pull on, with what
 * it adds to the load. A new bar or carriage is a new row; re-measuring the same hardware
 * updates its row, so every set already on it is restated.
 *
 * UNKNOWN IS ABSENT, NEVER 0. `movingMassLbs` absent means the rig has not been weighed, and
 * no estimate is made from it. A counterweighted carriage may weigh less than nothing.
 */
export interface StoredRig {
  id: string;
  userId: string;
  name: string;
  /** Bar plus carriage, in lb, as it acts on the bar. Absent until weighed. */
  movingMassLbs?: number;
  /** Carriage friction in lb: lifting is about this much heavier than lowering. */
  frictionLbs?: number;
  /** Plus or minus, in lb, on the mass. */
  uncertaintyLbs?: number;
  /** Present exactly when a mass is. */
  method?: RigMethod;
  /** When the mass was found. Present exactly when a mass is. */
  measuredAt?: string;
  createdAt: string;
}

/**
 * Per-phase slice of the persisted derived VBT block. Velocities are m/s and
 * times are ms, and these read identically to the `set_ended` channel event.
 *
 * ALREADY m/s ON EVERY ROW EVER WRITTEN, including rows whose raw reps are
 * device-native (see {@link StoredSet.velocityUnits}): the derivation boundary
 * applied the mm/s→m/s conversion before the bridge took it over (VW-160). So
 * `normaliseVelocityToMps` deliberately leaves this block alone.
 */
export interface StoredRepPhaseVbt {
  peak_velocity: number;
  mean_velocity: number;
  time_to_peak_velocity_ms: number;
  velocity_drop_pct: number;
  velocity_envelope_mps: [number, number, number, number];
}

/**
 * VMCP-02.64: the per-rep derived VBT block persisted alongside each rep so
 * cross-session VBT trending reads the finalized (corrected) values directly
 * instead of recomputing from raw samples — a recompute that would otherwise
 * reproduce any pre-correction segmentation artifact. Mirrors the `set_ended`
 * payload's per-rep shape one-for-one.
 */
export interface StoredRepVbt {
  rep_number: number;
  concentric: StoredRepPhaseVbt;
  eccentric: StoredRepPhaseVbt;
  rom_m: number | null;
  impulse_lb_s: number | null;
  mean_power_lb_mps: number | null;
  tempo_ratio: number;
  hold_top_ms: number;
}

/**
 * A persisted rep row. Intersected with the upstream analytics `Rep` so that
 * stored reps can be passed straight back into `@voltras/workout-analytics`
 * functions without translation.
 *
 * Modelled as a type intersection rather than `interface … extends Rep`
 * because TypeScript silently drops Rep's fields when an interface extends
 * the type-only re-export chain shipped from `@voltras/workout-analytics`
 * (root → models → rep). The intersection form preserves field visibility.
 *
 * `derived` carries the VMCP-02.64 per-rep VBT block. Optional so historical
 * rows persisted before this field shipped still parse; every row written
 * through `finalizeSet` now populates it.
 */
export type StoredRep = Rep & {
  id: string;
  setId: string;
  index: number;
  derived?: StoredRepVbt;
};

/**
 * Compile-time shape guard: `StoredRep` must remain assignment-compatible
 * with `Rep`. If the upstream `Rep` interface gains or renames a field, the
 * `satisfies` clause below breaks the build — fail loudly at compile time,
 * never silently at runtime.
 */
export const _STORED_REP_SHAPE_CHECK = null as unknown as StoredRep satisfies Rep;

/**
 * A persisted set row. `partial` is true when the set ended for any reason
 * other than an explicit `set.end` call; `partialReason` carries the cause.
 */
export interface StoredSet {
  id: string;
  sessionId: string;
  startedAt: string;
  endedAt: string;
  partial: boolean;
  partialReason?: string;
  /**
   * Training mode the set was performed in.
   *
   * OPTIONAL AS OF SCHEMA v6. It was previously `NOT NULL` with an `'Unknown'`
   * sentinel written whenever the device snapshot had no mode — a value that
   * read as a measurement but was not one. Absent now means absent: no
   * snapshot, a mid-disconnect close, or a pre-v6 row that carried the
   * sentinel. Do NOT coalesce it back to `'Unknown'`; how a gap is rendered is
   * a display decision and belongs at the display boundary.
   */
  trainingMode?: TrainingModeName;
  /**
   * Header weight for the set, in pounds.
   *
   * OPTIONAL AS OF SCHEMA v6, for the same reason as {@link trainingMode}: the
   * old `NOT NULL` column defaulted to `0`, which is indistinguishable from a
   * genuine unloaded set. Pre-v6 rows storing `0` were migrated to absent, so
   * a gap on historical data means "sentinel or real zero, unknowable which"
   * rather than a certain gap.
   */
  weightLbs?: number;
  /**
   * Why this set was performed (VMCP-02.84). Stated at `set.start`; the
   * column backing it has admitted all four values since v6, so widening the
   * tool surface to write them needed no migration. Absent ⇒ `'working'`,
   * which keeps every pre-enum row and fixture behaving exactly as before.
   *
   * `selectWorkingSets` scores `'working'` only, so a probe or technique rung
   * is neither scored against the planned rep band nor discarded as a warm-up.
   */
  setPurpose?: SetPurpose;
  /**
   * DERIVED from {@link setPurpose} — `true` exactly when it is `'warmup'`,
   * never written independently (see `set-purpose.ts`, and the GENERATED
   * `sets.is_warmup` column it mirrors). Kept because the channel payloads,
   * the dashboard read-models and the failure harvest all read it.
   */
  isWarmup?: boolean;
  /**
   * The purpose was STATED by a caller rather than defaulted (v51, VW-1053):
   * by `set.start`, the `set.start` that upgrades an auto-armed set, a guided
   * load's warm-up flag, or `set.log`. Absent on every set stored before v51.
   * The report lists every stated working set; an unstated one still has to
   * win the top-load rank, as does every set when progress is judged.
   */
  purposeStated?: boolean;
  /**
   * Which server path opened this set, when no `set.start` call did (VW-180).
   * `'guided_load'` is the Phase 1g bootstrap's set; `'idle_rep'` is the
   * VW-164 auto-arm, opened because the lifter started working with a session
   * open and no set armed. Absent ⇒ an explicit `set.start`.
   *
   * Recorded because it changes how the row should be read: an auto-created
   * set carries whatever intent the server could infer, not what a coach
   * stated. Analytics that weight stated intent (warm-up filtering, planned
   * rep targets) can tell the two apart instead of assuming.
   */
  autoCreatedBy?: 'guided_load' | 'idle_rep';
  /**
   * The set was auto-created and then upgraded in place by a later
   * `set.start` (VW-180) — so its `isWarmup` / `exerciseId` DO carry stated
   * intent, unlike an auto-created set nobody claimed. Absent ⇒ never
   * upgraded.
   */
  upgraded?: boolean;
  /**
   * Who performed this set, when it was NOT the owner (VW-169). A short
   * free-text label ('Jordan'), not an identity: there is no per-lifter row,
   * profile or tier, and `userId` stays `LOCAL_USER_ID` on a guest's set.
   *
   * ABSENT MEANS THE OWNER. Every owner-scoped read (`getSetsForExercise`,
   * `listSessions`, the baseline recalc and the anchor harvest) filters
   * `lifter IS NULL` by default, so a guest working in never contributes to
   * the owner's baselines, anchors, progression or history. Nothing is
   * back-filled: a row written before v14 was the owner's.
   */
  lifter?: string;
  /**
   * Denormalised from the session (VW-489), read-only from a caller's point of
   * view: `putSet` stamps whatever the session row says, so the two cannot
   * disagree. Absent means never reviewed. See {@link StoredSession.kind}.
   */
  kind?: SessionKind;
  /**
   * GROUND TRUTH for per-unit identity. BLE device id of the unit that
   * performed the set, captured from the slot's connected client. The device
   * id is the stable physical identity and the only one of the three identity
   * columns that is safe to join on.
   *
   * Absent on pre-v5 rows and whenever the slot had no connected device id
   * (mock adapter, mid-disconnect close).
   */
  deviceId?: string;
  /**
   * The side of the UNIT the set ran on, RESOLVED AT WRITE TIME from the
   * persisted `deviceId → physicalSide` binding. Per-side analytics reads it
   * through `bodySideOf`, which prefers a stated {@link limb} — never `slot`.
   *
   * Resolved once, at write, and frozen: the binding is mutable (`slot.bind`
   * can be re-run) and slot assignment is mutable (`slot.swap`), so a side
   * derived on read would silently change the meaning of historical rows. The
   * value recorded here is what the binding said when the reps happened.
   *
   * Absent — never defaulted — whenever the side could not be resolved: pre-v5
   * rows, an unbound device, or a close with no connected device id. Historical
   * rows are permanently side-unknown because `deviceId` was discarded at write
   * time; inferring a side for them would manufacture data that looks real. A
   * gap is detectable downstream, a plausible wrong value is not.
   */
  side?: StoredSide;
  /**
   * The arm or leg that did the set, when a caller stated it (v52, VW-1055):
   * `set.start` or a `set.update` correction. A lifter can work either arm on
   * one unit, so this can differ from {@link side}. `'both'` is one set on one
   * unit worked by both limbs together: it has no body side, so left/right
   * comparisons leave it out, and a per-side volume read credits half of it to
   * each side. Absent on every set stored before v52 and whenever nobody stated
   * it; per-side reads then fall back to `side`. Never on one side of a two-unit
   * pair, where each unit is its own side. Nothing that controls or identifies
   * a device reads it.
   */
  limb?: StoredLimb;
  /**
   * How this set's two units were joined, frozen at close (v53, VW-1097), for the reason
   * {@link side} is: a later card edit must not change what a past set meant. Written from
   * the setup card's stated `coupling`, else `'rigid'` for a catalog bar lift (`vts-*`).
   * Absent on every set stored before v53, on a one-unit set, and wherever nobody stated it
   * and the lift is not a catalog bar lift. Absent is its own state: never guessed on read.
   * Nothing that arms, releases or unloads a unit reads it.
   */
  coupling?: UnitCoupling;
  /**
   * The rig (bar and carriage) the set was done on, frozen at close from the setup card (v55,
   * VW-1107). The rig row, not the set, holds the weight, so re-measuring that rig restates
   * this set and a new rig leaves it alone. Absent when no card named a rig: the bar weight is
   * then unknown, never 0. Nothing that arms, releases, unloads or sets a load reads it.
   */
  rigId?: string;
  /**
   * DIAGNOSTIC ONLY — never a join key, never the durable side identity.
   *
   * Originating Voltra slot (`'primary'` for single-Voltra/bench, `'left'` /
   * `'right'` for a bilateral pair), mirroring the `meta.slot` stamp VW-48 put
   * on every channel event. Useful for debugging which position a set came
   * from at record time.
   *
   * A slot id names a POSITION AT A MOMENT IN TIME, not a device or a limb:
   * `slot.swap` exchanges clients between slot keys, so the same slot id can
   * refer to a different physical unit before and after a swap. Grouping an
   * L/R series by `slot` therefore flips sign across a swap with nothing
   * erroring. Join on `deviceId`; read sidedness from `side`.
   *
   * Optional because every row written before schema v5 has no slot recorded
   * (the column reads back absent). Every write through `finalizeSet`
   * populates it.
   */
  slot?: string;

  // ── v7 capture (Wave 1) ────────────────────────────────────────────────
  // Everything below was observable at set close and discarded. None of it is
  // recoverable after the fact, which is why the columns exist before every
  // writer does.

  /** Owning user. `'local'` under the single-user model. */
  userId?: string;
  /**
   * Exercise this set was performed for, stamped from the active session at
   * close. Set-level rather than session-level because a session is routinely
   * multi-exercise, and per-exercise analysis has no key without it.
   */
  exerciseId?: string;
  /**
   * Inferred physical configuration — bench height, attachment, stance (VW-119).
   * Distinct from the settings context below, which is readable device config.
   *
   * NOT written by `putSet`. It is stamped by `stampSetSetup` after the set is
   * persisted, from the ROM clustering in `store/exercise-setups.ts`, so a
   * re-put of the same row (a force-end followed by an explicit re-end) leaves
   * the stamp alone rather than clearing it. Absent means the set has not been
   * clustered yet — never "the default setup".
   */
  setupId?: string;
  /** Ordinal within the owning session, 1-based, in start-time order. */
  setIndexInSession?: number;
  /**
   * ACHIEVED rest before this set, in seconds — measured from the previous
   * set's close on the same slot. Not the prescribed rest, which is a plan
   * value and lives on `planned_exercises`.
   *
   * Absent for the first set of a slot's run and across a server restart: the
   * previous close time is in-memory, and a gap is the honest answer.
   */
  restBeforeSec?: number;
  /** Battery percentage reported by the unit at close. */
  batteryPct?: number;
  /**
   * Provenance of the row. `VOLTRA_ADAPTER=mock` writes into the same store as
   * real hardware, so without this any corpus fit silently ingests synthetic
   * sets. `'imported'` is reserved for a future import path.
   */
  source?: 'local' | 'imported' | 'mock';
  /**
   * Scale of `WorkoutSample.position` on this set's reps. A MARKER, not a
   * conversion: it records which scale the samples are already in so existing
   * rows stay interpretable when the bridge conversion lands, rather than
   * being silently rescaled.
   *
   * Read through `normalisePositionsToMetres` rather than branching on this
   * field at each call site (VW-203), exactly as {@link velocityUnits} is read
   * through `normaliseVelocityToMps`. Absent reads as the current scale.
   */
  positionUnits?: 'device_native' | 'meters';
  /**
   * Scale of `WorkoutSample.velocity` on this set's reps (VW-160). The same
   * kind of MARKER as {@link positionUnits}, and for the same reason: rows
   * written before the bridge started converting carry device-native mm/s,
   * roughly 1000× the m/s the field is documented as, and rescaling them on
   * disk would destroy the evidence of which scale they were captured at.
   *
   * Read through `normaliseVelocityToMps` rather than branching on this field
   * at each call site. Absent means "never round-tripped through the store" —
   * the v10→v11 migration stamps every pre-existing row, and every write since
   * carries the current value — so an absent marker reads as current.
   */
  velocityUnits?: 'device_native' | 'meters_per_second';
  /**
   * Telemetry sample rate for this set, in Hz, MEASURED from the sample
   * timestamps rather than assumed. There is no configured rate to read: the
   * rate is emergent from the device stream. Recording it now means a later
   * rate change splits the corpus cleanly instead of blending two resolutions
   * into one untellable mix.
   */
  sampleRateHz?: number;
  /**
   * Device rep count as the firmware reported it, VERBATIM. Canonical for
   * counting — never reconciled against the derived rep array length, and
   * never `max()`'d with it. The device counts; we only enrich.
   *
   * Normally the set total from the device's set-close frame. From VW-1084 on, a set
   * closed before that frame arrived stores the highest rep number the device reported
   * instead, so every reader of the device count sees it; rows written earlier keep what
   * they hold. `firmwareSummaryDurationMs` is present only when the close frame arrived.
   */
  firmwareRepCount?: number;
  /**
   * The duration field carried on the device's set-summary frame, in ms.
   *
   * NAMED FOR ITS PROVENANCE, NOT ITS MEANING. The SDK types this field as
   * "duration of the final rep"; archived captures refute that — the value
   * scales with rep count (an 11-rep set reports ~11 s while its final rep took
   * ~1.4 s), so it is a SET-level aggregate. It is most consistent with
   * cumulative concentric time / time-under-tension, but the cross-mode fit
   * spans 0.45–1.24× against BLE-timestamped spans, which is not tight enough
   * to name it that.
   *
   * Do NOT read it as wall-clock set duration, and do NOT read it as a per-rep
   * figure, until an instrumented set pins the semantics. Stored because it is
   * firmware ground truth we would otherwise discard; interpreted only once we
   * know what it is.
   */
  firmwareSummaryDurationMs?: number;
  /**
   * Peak force over the set as the firmware reported it, in POUNDS (the frame
   * carries tenths; the /10 is applied on the way in).
   *
   * Corroborated across nine archived capture sessions — it reads at or just
   * above the set's target weight in every weight-mode capture and takes
   * untargeted values in band / damper / isokinetic — but NOT vendor-confirmed.
   * Stored for cross-checking; do NOT substitute it for the peak force
   * workout-analytics computes from telemetry.
   */
  firmwarePeakForceLbs?: number;
  /**
   * Peak power over the set as the firmware reported it, RAW and in the
   * device's own scale.
   *
   * UNITS UNVERIFIED. The value scales with rep speed the way power should,
   * but its magnitude has never been checked against an instrumented
   * reference, so it may be watts, centiwatts or another scaling. Treat it as
   * a relative quantity and never label or convert it as watts until a bench
   * measurement pins the unit.
   */
  firmwarePeakPower?: number;
  /** Per-rep firmware boundaries as JSON, for cross-checking segmentation. */
  firmwareRepsJson?: string;
  /**
   * Groups the two sides of one bilateral effort. Present only when the live
   * path actually paired them (`groupSource: 'live'`); never inferred, because
   * a heuristic pairing lacks the opposite-slot guard the live path has and
   * would create pairs the live path could not.
   */
  bilateralGroupId?: string;
  /** How `bilateralGroupId` was established. Always `'live'` on new writes. */
  groupSource?: 'live' | 'inferred';

  // ── Device settings context (an observation of readable config) ────────
  // Distinct from `setupId`, which is inferred physical configuration. A
  // chains set and a constant-load set are indistinguishable without these.

  /** User's chains setting in lbs, from the settings-update echo. */
  chainsLbs?: number;
  /** Damper resistance level (0-9). */
  damperLevel?: number;
  /** Eccentric overload percentage. */
  eccentricPct?: number;
  /**
   * User's inverse-chains setting in lbs, from the settings-update echo.
   * A MAGNITUDE, NOT A FLAG: the device takes `setInverseChains(lbs)` over
   * 0-100. Mechanically the opposite of `chainsLbs` — inverse chains shed
   * resistance through the concentric and add it through the eccentric.
   */
  inverseChainsLbs?: number;
  /** Assist-mode raw value. */
  assistMode?: string;
  /** Long tail of settings (isokinetic params, band max force) as JSON. */
  settingsJson?: string;
  /**
   * Versioned hash over the whole settings context, `'v1:<hash>'`. The version
   * prefix is load-bearing: without it, adding a tenth settings dimension makes
   * old hashes compare equal to new ones and the mismatch is undetectable.
   */
  settingsHash?: string;

  /**
   * The effort context pinned at set start (v40, VW-539). Its fields arrive with the
   * pinning slice (VW-540); until then nothing writes it and every set reads absent.
   */
  effortContext?: JsonObject;
  /** What the effort cue decided at set end (v40, VW-539). Nothing writes it yet. */
  cueRecord?: JsonObject;

  /**
   * `'logged'` for a set the lifter reported with no device (v48, VW-1038). Absent means a
   * device recorded it. A logged set has no rep rows and no device count: read its reps
   * through `countedReps` (`rep-count.ts`), never `reps.length`.
   */
  capture?: SetCapture;
  /** The rep count the lifter stated for a logged set. */
  loggedReps?: number;
  /** The reps in reserve the lifter stated for a logged set. */
  statedRir?: number;
  /**
   * What `weightLbs` measures on a logged set. `'dumbbell_each'` is the load in one hand,
   * so a pair is never read as one load on a bar. Absent on device sets.
   */
  loadBasis?: LoadBasis;

  reps: StoredRep[];
}

export type SetCapture = 'logged';

/** The name the free-weight day session carries (VW-1039); one per local day and lifter. */
export const LOGGED_DAY_SESSION_NAME = 'Free weights';

/** A half-open instant range and whose sets it reads; `lifter` absent is the owner. */
export interface LoggedDayRange {
  from: string;
  to: string;
  lifter?: string;
}

/** What {@link SessionStore.deleteLoggedSet} removed. */
export interface LoggedSetRemoval {
  sessionId: string;
  /** True when the set was its day session's last, so the session row went too. */
  sessionRemoved: boolean;
}

export const LOAD_BASES = ['bar_and_plates', 'dumbbell_each', 'machine_plates', 'stack'] as const;
export type LoadBasis = (typeof LOAD_BASES)[number];

/** Narrow a `sets.load_basis` value read back from SQLite. */
export function isLoadBasis(value: string): value is LoadBasis {
  return (LOAD_BASES as readonly string[]).includes(value);
}

/** A value `JSON.stringify` then `JSON.parse` returns unchanged. */
export type JsonValue = string | number | boolean | null | JsonValue[] | JsonObject;
export interface JsonObject {
  [key: string]: JsonValue;
}

/**
 * A rep performed while NO set was armed — between sets, during a warm-up, or
 * while testing a weight on the way to a working load. Real work the user did,
 * which until schema v7 was detected, surfaced live, and then discarded, so
 * recorded volume under-counted by an unknown amount.
 *
 * Written AT DETECTION, never flushed from the live ring buffer
 * (`LiveState.idleReps`): that ring is capped at 20 entries, in-memory, and
 * reset by `session.start`, so a deferred flush loses everything past the cap
 * and everything before a crash. A rep not persisted at the moment it happened
 * is unrecoverable.
 *
 * Every field but `id` and `observedAt` is optional because an idle rep is
 * observed with whatever context happens to exist at that instant — which is
 * routinely less than a set close has. Absent means absent throughout; nothing
 * here is coalesced to a sentinel.
 */
export interface StoredIdleRep {
  id: string;
  /** Owning user. `'local'` under the single-user model. */
  userId?: string;
  /**
   * Session the rep landed inside, when one was active.
   *
   * GENUINELY ABSENT in the normal case: a user can walk up and pull the handle
   * with no session started at all, and that rep is exactly as real as one
   * pulled mid-session. The column is nullable for that reason — never invent a
   * session id to fill it, and never drop the row for want of one.
   */
  sessionId?: string;
  /**
   * BLE device id of the unit that recorded the rep — the stable physical
   * identity and the only one of the three identity fields safe to join on.
   * Absent when the slot had no connected device id (mock adapter, a rep
   * detected mid-disconnect).
   */
  deviceId?: string;
  /**
   * DIAGNOSTIC ONLY — never a join key, never the durable side identity. A slot
   * id names a POSITION AT A MOMENT IN TIME: `slot.swap` reassigns it, so the
   * same id can mean a different physical unit before and after. Join on
   * {@link deviceId}; read sidedness from {@link side}.
   */
  slot?: string;
  /**
   * Physical limb, RESOLVED AT WRITE TIME from the `deviceId → physicalSide`
   * binding, exactly as `StoredSet.side` is. Frozen at write because the
   * binding is mutable: a side derived on read would silently rewrite the
   * meaning of historical rows.
   *
   * Absent — never defaulted — when the device is unbound or there is no
   * connected device id. A gap is detectable downstream; a plausible wrong limb
   * is not.
   */
  side?: StoredSide;
  /** ISO-8601 wall-clock instant the rep boundary was detected. */
  observedAt: string;
  /**
   * Header weight on the device when the rep happened, in pounds. Absent when
   * the device snapshot carries no weight — NOT `0`, which is indistinguishable
   * from a genuine unloaded pull and is the sentinel class schema v6/v7
   * deliberately removed.
   */
  weightLbs?: number;
  /**
   * The full analytics `Rep`, stored as JSON in the `payload` column with the
   * same non-finite coercion `putSet` applies to a set's reps. Keeping the
   * whole rep rather than a velocity/ROM summary is the point: the live channel
   * summary is a coaching surface, and a summarised row could never be
   * re-analysed the way set reps can.
   *
   * Absent when the column is NULL or holds JSON that no longer parses — a
   * corrupt payload reads back as no payload rather than as a bogus rep.
   */
  rep?: Rep;
}

/**
 * `self_reports.kind` for reps in reserve known only as a lower bound (VW-499):
 * `question_code` is {@link RIR_AT_LEAST} and `value_num` the bound.
 */
export const RIR_REPORT_KIND = 'rir';
export const RIR_AT_LEAST = 'at_least';

/**
 * `self_reports.kind` for a planned exercise the lifter chose to skip (VW-1301). `value_text` is the
 * exercise id. It was not done, so nothing counts it as work.
 */
export const SKIPPED_EXERCISE_KIND = 'exercise_skipped';

/**
 * One row of `self_reports` (VMCP-06.12 / B41) — a subjective answer the
 * hardware cannot measure. `kind` names the reporting instrument
 * (`'checkin'`, `'set_note'`, {@link RIR_REPORT_KIND}, {@link SKIPPED_EXERCISE_KIND}); `questionCode` distinguishes rows
 * within one kind. `muscleGroup` and `setId` are absent on every `'checkin'`
 * row, which is session-scoped, not set-scoped.
 */
export interface StoredSelfReport {
  id: string;
  userId: string;
  sessionId?: string;
  setId?: string;
  muscleGroup?: string;
  kind: string;
  questionCode?: string;
  valueNum?: number;
  valueText?: string;
  recordedAt: string;
}

/**
 * One isometric trial as measured (VMCP-04.11). Mirrors `TrialAnalysis` in
 * `state/isometric-protocol.ts` field-for-field so a stored trial can be fed
 * straight back into `aggregateSide` without translation.
 *
 * This is the durable unit of an isometric assessment: the per-trial numbers
 * are persisted, and every side/pair-level statistic (mean plateau of the best
 * 2 valid trials, CV, inferred working weight, asymmetry %, the ≥10 / ≥15
 * flags) is RECOMPUTED on read from these rows. Persist observations, compute
 * conclusions — a stored asymmetry verdict would go stale the moment the
 * thresholds move, and there is no way to tell a stale one from a fresh one.
 */
export interface StoredIsometricTrial {
  /** Row identity. Trials have no natural key; the writer generates a UUID. */
  id: string;
  /** 1-indexed trial number within the side, as run. */
  index: number;
  peakForceLbs: number;
  plateauForceLbs: number;
  plateauStartMs: number;
  plateauEndMs: number;
  /** Whether the trial passed the protocol's validity gates at analysis time. */
  valid: boolean;
  /** Set when `valid === false`; names the gate that failed. */
  invalidReason?: string;
}

/**
 * The trials one limb contributed to an isometric measurement, plus the
 * identity of the unit that recorded them.
 *
 * Identity follows the schema-v5 rules on `sets` exactly (see `StoredSet`):
 *
 *   deviceId  GROUND TRUTH. The only join key. Absent under the mock adapter
 *             or when the slot has no connected device id.
 *   side      The limb, as declared for this assessment. What analytics reads.
 *   slot      DIAGNOSTIC ONLY. `slot.swap` reassigns slot ids between units, so
 *             a slot id names a position at a moment in time — never join on it.
 */
export interface StoredIsometricSideMeasurement {
  /** Absent — never defaulted — when the side could not be established. */
  side?: StoredSide;
  /** Absent when the slot had no connected device id at measurement time. */
  deviceId?: string;
  /** Diagnostic only. Never a join key. */
  slot?: string;
  trials: StoredIsometricTrial[];
}

/**
 * A completed isometric assessment (VMCP-04.11). `isometric.measure_imbalance`
 * writes one row per run with both limbs' trials; the shape is a `sides` array
 * rather than left/right columns so a single-side `measure_max` run can be
 * persisted through the same table later without a schema change.
 *
 * `analysisVersion` is the algorithm-version guard required of any persisted
 * derived value: the per-trial peak/plateau/valid numbers come out of
 * `analyzeTrial`, so a change to the plateau window or the validity gates
 * changes what an identical hold would record. Bump it there and old rows stay
 * identifiable instead of being silently compared against new ones.
 */
export interface StoredIsometricMeasurement {
  id: string;
  /** ISO-8601 instant the assessment finished. */
  measuredAt: string;
  /** Version of the trial-analysis algorithm that produced these numbers. */
  analysisVersion: number;
  /**
   * Which limb was tested first. A protocol fact, not a conclusion: within-
   * session fatigue biases the second side, so any cross-side comparison needs
   * to know the order it was collected in.
   */
  firstSideTested?: StoredSide;
  /** Hold duration per trial, in ms, as configured for this run. */
  durationMs: number;
  /** Trials requested per side. The trials actually recorded are in `sides`. */
  trialsRequested: number;
  /** Rest between trials on the same side, in ms. */
  restMs: number;
  /** Rest between sides, in ms. Absent for a single-side measurement. */
  betweenSidesRestMs?: number;
  /**
   * Who was tested (VW-280): the session's lifter label when a guest was
   * working, otherwise {@link LOCAL_USER_ID}. Absent ONLY on a row written
   * before v21 gave the table a key — see {@link IsometricMeasurementHistory}.
   */
  userId?: string;
  /** The exercise active on the tested slot. Absent when no session named one. */
  exerciseId?: string;
  /** The session the test ran inside. Absent when no session was open. */
  sessionId?: string;
  /**
   * The asymmetry equation this row was computed under, fixed by test type
   * (VW-295) — see `asymmetryEquationFor`. Absent for a `measure_max` row
   * (no comparison, so no equation applies) and for any row written before
   * this landed. A read that pools across rows excludes one whose equation is
   * SET and differs from the current one; absent never counts as different.
   */
  asymmetryEquation?: AsymmetryEquation;
  sides: StoredIsometricSideMeasurement[];
}

/** Narrows an isometric history to one lifter's tests of one exercise (VW-280). */
export interface IsometricHistoryFilter {
  /** The lifter label, or {@link LOCAL_USER_ID} for the owner. */
  userId: string;
  /** `null` matches the runs captured with no active exercise, never every exercise. */
  exerciseId: string | null;
}

/** A filtered page of isometric history, plus what the filter could not reach. */
export interface IsometricMeasurementHistory {
  measurements: StoredIsometricMeasurement[];
  /**
   * Stored assessments carrying no lifter key, so no filter can ever place
   * them in a lifter's series (VW-280). They are excluded from every
   * aggregate and reported instead of silently dropped: a short series is
   * read differently once you know tests exist that could not join it.
   * Counted over the whole table, independent of `limit`; `0` when no filter
   * was given, because then nothing was excluded.
   */
  legacyUnkeyed: number;
}

/**
 * A persisted session row. `endedAt` is undefined while the session is still
 * active and is filled in once `session.end` runs.
 */
export interface StoredSession {
  id: string;
  startedAt: string;
  endedAt?: string;
  exerciseId?: string;
  exerciseName?: string;
  notes?: string;
  /**
   * The session's DEFAULT lifter label (VW-169) — the guest a whole session
   * was run for. Sets started on this session inherit it unless `set.start`
   * overrides them. Absent means the owner; see {@link StoredSet.lifter}.
   */
  lifter?: string;
  /**
   * The DENORMALISED observed diet phase (VW-150), stamped by `putSession`
   * from the range covering `startedAt`. It is the cheap filter column, NOT
   * the answer: `diet_phases` is the source of truth and is retroactively
   * correctable, so a stored session can hold a phase the table has since
   * moved. Read {@link SessionStore.getSessionDietPhase} for the resolved
   * value; this member is what the row literally says.
   */
  dietPhase?: string;
  /**
   * Optional self-reported pre-session carb context (VW-307), set at
   * `session.start` or corrected via `session.checkin`. Absent means never
   * reported — NEVER defaulted, because a manufactured 'normal' would read as
   * a real answer. Nothing in `metrics.*` or `coaching.*` consumes this yet:
   * the VW-278 research note found the fuel axis is not observable from
   * telemetry, so a recorded n-of-1 context is the only path to using it, and
   * that consumer doesn't exist yet. `report.weekly` lists it per session when
   * present.
   */
  preSessionCarbs?: StoredPreSessionCarbs;
  /**
   * The `mapCatalogMuscle` version (VW-328) in effect when this session was
   * started. Without it, a later re-classification would silently rewrite
   * every historical per-muscle rollup for this session.
   */
  catalogVersion?: string;
  /**
   * Test or training (VW-489). ABSENT MEANS NEVER REVIEWED, and unreviewed is
   * excluded from every lifter-facing read — training days, tier, goals,
   * reports, trends, baselines and the RIR fit. Nothing is back-filled: the
   * owner's account of his own history is that most of it is bench testing, so
   * a stamped `'training'` would assert what he denied. See
   * `store/session-kind.ts`.
   */
  kind?: SessionKind;
  /**
   * What ended the session (VW-919): the lifter's `session.end`, or the idle rule. Absent on a
   * session still open, on one ended by another path, and on one ended before v45 that no
   * backfill could attribute. The first closer to land holds it: a later re-put never changes it.
   */
  closedBy?: SessionCloser;
}

/** Who can be recorded as having ended a session (VW-919). */
export const SESSION_CLOSERS = ['manual', 'rule:idle'] as const;
export type SessionCloser = (typeof SESSION_CLOSERS)[number];

/** A session's self-reported pre-session carb context (VW-307). */
/** The session fields a tool may change after start, for {@link SessionStore.patchSession}. */
export interface SessionPatch {
  /** `null` clears the label: the session is the owner's again. */
  lifter?: string | null;
  preSessionCarbs?: StoredPreSessionCarbs;
  /** The lift in hand, replaced whole: an id or a name left out is cleared. */
  exercise?: { id?: string; name?: string };
}

export interface StoredPreSessionCarbs {
  level: 'low' | 'normal' | 'high';
  /** Rough self-estimate, not a timestamp. */
  hoursSinceLastMeal?: number;
}

/**
 * One row of `diet_phases` — the ACTUAL (observed) phase over a time range
 * (VW-149 / VW-150). `endedAt` absent means the range is still open.
 */
export interface StoredDietPhase {
  id: string;
  userId: string;
  phase: string;
  startedAt: string;
  endedAt?: string;
  declaredAt: string;
  /**
   * The declared recomposition bodyweight target (VW-378, v30). Present only
   * on a `recomposition` range; absent on every range declared before v30 and
   * on every other phase.
   */
  recompMode?: RecompMode;
}

/**
 * One row of `weight_milestones` (v49, VW-1010): a weight the lifter set out to reach, and the
 * rule it is judged by (`src/analytics/weight-milestones.ts`). `windowDays` and `minReadings`
 * are present on `held_below` only.
 */
export interface StoredWeightMilestone {
  id: string;
  userId: string;
  kind: WeightMilestoneKind;
  valueLbs: number;
  windowDays?: number;
  minReadings?: number;
  startsOn: string;
  declaredAt: string;
}

/** One milestone as {@link SessionStore.replaceWeightMilestones} takes it. */
export type NewWeightMilestone = Omit<StoredWeightMilestone, 'id' | 'userId' | 'declaredAt'>;

/** Arguments to {@link SessionStore.declareDietPhase}. */
export interface DeclareDietPhaseInput {
  userId: string;
  phase: string;
  /** When the phase began. May be in the past — that is the correction path. */
  startedAt: string;
  declaredAt: string;
  /** Required for `recomposition` and refused for every other phase; the tool layer is what enforces that. */
  recompMode?: RecompMode;
}

/**
 * One row of `body_metrics` — a self-reported bodyweight reading (VW-327),
 * plus the optional leanness legs added in v28 (VW-364). `note` maps to the
 * DDL's `notes` column; `height_in` has no writer and stays absent.
 *
 * Every v28 field is independently optional and independently self-reported.
 * `waistIn` is a RAW trend leg and no reader may convert it to a percentage;
 * `bodyFatPct` is display-only and carries `bodyFatSource` so a caller can
 * look up what it is worth; `measurementProtocol` is free text.
 */
export interface StoredBodyMetric {
  id: string;
  userId: string;
  measuredAt: string;
  bodyweightLbs: number;
  note?: string;
  leannessBand?: LeannessBand;
  waistIn?: number;
  bodyFatPct?: number;
  bodyFatSource?: BodyFatSource;
  measurementProtocol?: string;
  /**
   * Where the reading came from (v49, VW-1009). Absent means `manual`, a reading logged
   * through the server, so a store holding only hand-logged rows reads exactly as it did
   * before v49.
   */
  source?: Exclude<BodyMetricSource, 'manual'>;
  /** The source's own key for this reading, such as the date in a scale export. */
  sourceRef?: string;
  /** The `import_batches` row that wrote this reading. */
  batchId?: string;
  /** Present only when the source gave a date and no time: `measuredAt` is then noon UTC. */
  dayOnly?: true;
  /**
   * Present only when the source knew the month and not the day (v54, VW-1101): the stored
   * day is the one it wrote, and no reader may treat it as exact. Absent is an exact day.
   */
  datePrecision?: Exclude<BodyMetricDatePrecision, 'day'>;
}

/**
 * Arguments to {@link SessionStore.putBodyMetric}. A re-put at an existing
 * `measuredAt` and `source` REPLACES every optional field, so a correcting call
 * must restate the whole reading. A reading from another source at the same
 * instant is a separate row and is never touched.
 */
export interface PutBodyMetricInput {
  userId: string;
  measuredAt: string;
  bodyweightLbs: number;
  note?: string;
  leannessBand?: LeannessBand;
  waistIn?: number;
  bodyFatPct?: number;
  bodyFatSource?: BodyFatSource;
  measurementProtocol?: string;
  /** Absent writes `manual`. */
  source?: BodyMetricSource;
  sourceRef?: string;
  batchId?: string;
  dayOnly?: boolean;
  /** Absent writes `day`. */
  datePrecision?: BodyMetricDatePrecision;
}

/** Filter for {@link SessionStore.listBodyMetrics}. Absent `sinceDays` returns the whole series. */
export interface ListBodyMetricsFilter {
  sinceDays?: number;
}

// --- Exercise chapters (v29, VW-361) ---

/**
 * One row of `exercise_chapters` — a DECLARED boundary in one exercise's
 * history, after which the pre-boundary numbers stop being the thing to beat
 * (VW-361, rp:rp-s3-old-prs-irrelevant-reframe).
 *
 * DECLARED, NEVER DETECTED. Nothing in this repo can tell a technique reform
 * from a bad week, and the failure is asymmetric: a false positive silently
 * erases PR history the lifter earned. Every row here is a human saying so.
 *
 * ADDITIVE AND REVERSIBLE. The row hides nothing and deletes nothing — every
 * reader clamps a window it already computed. `retiredAt` undoes the
 * declaration; the pre-chapter sets stay exactly where they were.
 *
 * `endedAt` is stored and NOT READ by anything (VW-361 §4). RP's reform is a
 * cycle with a reintroduction at its end, so the column is here for the
 * consumer that eventually wants the window; until then `startedAt` alone
 * decides every clamp.
 */
export interface StoredExerciseChapter {
  id: string;
  userId: string;
  exerciseId: string;
  startedAt: string;
  endedAt?: string;
  declaredAt: string;
  reason?: string;
  retiredAt?: string;
}

/** Arguments to {@link SessionStore.markExerciseChapter}. */
export interface MarkExerciseChapterInput {
  userId: string;
  exerciseId: string;
  /** When the chapter began. May be in the past — that is the correction path. */
  startedAt: string;
  declaredAt: string;
  reason?: string;
}

// --- Advisory decisions (table since v7, first writer VW-350) ---

/** How the lifter answered an advisory. Absent means it was issued and not yet answered. */
export type StoredAdvisoryResponse = 'accepted' | 'declined' | 'ignored';

/**
 * One row of `advisory_decisions` — an advisory the coach issued, the inputs
 * and thresholds it fired on, and what the lifter said back.
 *
 * `inputs` and `thresholds` are stored as JSON text and returned parsed. What
 * they hold is the issuing advisory's business; persisting BOTH is what lets a
 * later threshold change be re-scored against the advisories it would have
 * fired on, rather than settled by taste.
 */
export interface StoredAdvisoryDecision {
  id: string;
  userId: string;
  sessionId?: string;
  setId?: string;
  /** Which advisory this is, e.g. `'goal_fat_loss_specialize_downgrade'`. */
  code: string;
  issuedAt: string;
  inputs: Record<string, unknown>;
  thresholds: Record<string, unknown>;
  algorithmVersion: string;
  /** What the advisory concluded, in the issuing advisory's own vocabulary. */
  verdict: string;
  userResponse?: StoredAdvisoryResponse;
  respondedAt?: string;
}

/** Arguments to {@link SessionStore.putAdvisoryDecision}. `id` is generated when absent. */
export interface PutAdvisoryDecisionInput extends Omit<StoredAdvisoryDecision, 'id'> {
  id?: string;
}

/** An answer to an open advisory. `inputs`, when given, replaces the stored inputs. */
export interface AdvisoryAnswer {
  userResponse: StoredAdvisoryResponse;
  respondedAt: string;
  inputs?: Record<string, unknown>;
}

/** The goal target an answer retires, at its `respondedAt`, only if the answer is recorded. */
export interface AdvisoryAnswerRetire {
  goalTargetId: string;
  outcome: StoredGoalTargetOutcome;
}

/** What a {@link SessionStore.putAdvisoryDerived} callback decides against the live rows. */
export interface AdvisoryDerivation<T> {
  decision?: PutAdvisoryDecisionInput;
  goalTarget?: StoredGoalTarget;
  result: T;
}

/** What {@link SessionStore.putAdvisoryDerived} wrote, beside the callback's result. */
export interface AdvisoryDerived<T> {
  result: T;
  decision?: StoredAdvisoryDecision;
  goalTarget?: StoredGoalTarget;
}

/** Filter for {@link SessionStore.listAdvisoryDecisions}; every field narrows. */
export interface ListAdvisoryDecisionsFilter {
  code?: string;
  userResponse?: StoredAdvisoryResponse;
  /** Issued at this instant or after it. */
  issuedFrom?: string;
  /** Issued before this instant. */
  issuedBefore?: string;
}

// --- UI action audit (VW-502, v36) ---
//
// One row per action submitted through the dashboard's action layer. The row
// is CLAIMED before its handler runs and COMPLETED after, which is what makes
// a repeated action id safe: the primary key refuses the second claim, so the
// handler cannot run twice even when two submits race.
//
// The claim, the handler and the completion run in one caller-owned transaction
// (VW-659, see `executeAudited`), so a committed row is always `ok` or `error`.
// `pending` survives for rows written before that change, when the two steps
// were separate statements and a crash between them left the row claimed: a
// replay of one says `indeterminate` rather than guessing. Nothing sweeps those
// rows — a pending row is the truthful record of a run that died, and rewriting
// it to `error` would assert something unknown.

/**
 * Who submitted an action. Extends the `block_schedules.changed_by` vocabulary
 * rather than inventing a parallel one: a wall tap by the lifter is `user`, and
 * `surface` says which screen it came from. `tick` is the agent-free scheduler.
 *
 * NOT the client's to assert. `POST /api/actions` pins it to `user`, because a
 * request arriving there came from a browser on this machine and is a human
 * tap; `coach` and `tick` belong to in-process callers of `executeAudited`,
 * which stamp their own. Otherwise anyone holding the write token could file a
 * human tap as an agent decision, and the column would prove nothing.
 */
export const UI_ACTION_ACTORS = ['user', 'coach', 'tick'] as const;
export type UiActionActor = (typeof UI_ACTION_ACTORS)[number];

/**
 * Where an action was submitted from. A KIND of surface, never a particular one: two walls
 * both say `wall`, and `deviceId` is what tells them apart (VW-521). `mcp` is an agent's tool
 * call (VW-849).
 */
export const UI_ACTION_SURFACES = ['wall', 'phone', 'voice', 'telegram', 'mcp'] as const;
export type UiActionSurface = (typeof UI_ACTION_SURFACES)[number];

/**
 * A claimed action's outcome. `pending` is only ever seen after a crash: it is
 * written by the claim and replaced by the completion in the same call.
 */
export const UI_ACTION_STATUSES = ['pending', 'ok', 'error'] as const;
export type UiActionStatus = (typeof UI_ACTION_STATUSES)[number];

/** One row of the action audit trail. */
export interface StoredUiAction {
  /** Client-supplied UUID. The idempotency key, and the primary key. */
  actionId: string;
  actionName: string;
  actor: UiActionActor;
  surface: UiActionSurface;
  /**
   * Which display sent it, when the client named one (VW-521). Absent is valid and is the
   * common case; every row written before v39 reads absent. A LABEL beside `surface`,
   * never an authorization input — see `ui-action-device-id.ts`.
   */
  deviceId?: string;
  flowId?: string;
  flowStep?: string;
  /** Why the action was taken, when the caller said. Absent on every row written before v42. */
  reason?: string;
  /** An allowlisted summary of the input. Never the argument blob. Absent before v42. */
  summaryJson?: string;
  /** The session open at call entry. No foreign key: a missing session never refuses a row. */
  sessionId?: string;
  /** sha256 over the canonical JSON of the input, hashed AFTER the tool's parse. */
  inputHash: string;
  resultStatus: UiActionStatus;
  /** The tool's own error code when it failed. Absent on success. */
  resultCode?: string;
  /** The stored result a replay returns. `null` until the action completes. */
  result?: unknown;
  createdAt: string;
  completedAt?: string;
}

/** Arguments to {@link SessionStore.claimUiAction}. */
export interface ClaimUiActionInput {
  actionId: string;
  actionName: string;
  actor: UiActionActor;
  surface: UiActionSurface;
  deviceId?: string;
  flowId?: string;
  flowStep?: string;
  /** Fixed at the claim: the complete-once trigger holds these three against later edits. */
  reason?: string;
  summaryJson?: string;
  sessionId?: string;
  inputHash: string;
  createdAt: string;
}

/**
 * Filter for {@link SessionStore.listActivity}. Newest first, keyset-paged on
 * `(createdAt, actionId)`: `after` is the last row of the previous page.
 */
export interface ListActivityFilter {
  sessionId?: string;
  flowId?: string;
  actor?: UiActionActor;
  status?: UiActionStatus;
  /** Inclusive lower bound on `createdAt`. */
  since?: string;
  /** Inclusive upper bound on `createdAt`. */
  until?: string;
  after?: { createdAt: string; actionId: string };
  limit?: number;
}

/** Arguments to {@link SessionStore.completeUiAction}. */
export interface CompleteUiActionInput {
  actionId: string;
  resultStatus: 'ok' | 'error';
  resultCode?: string;
  result: unknown;
  completedAt: string;
}

/** What a claim attempt produced. */
export type ClaimUiActionOutcome =
  /** The id is new. The caller owns it and must complete it. */
  | { kind: 'claimed' }
  /** The id exists. `existing` is the row, which the caller replays or refuses. */
  | { kind: 'taken'; existing: StoredUiAction };

// --- Priorities and goal targets (VW-349, v27) ---
//
// TWO TABLES, NOT ONE. A priority is a HUMAN DECLARATION ("get bench up"):
// slow, block-locked, its own provenance. A goal target is a COACH DERIVATION
// over that declaration: recomputed per block, and once the human accepts it,
// fixed. One priority fans out to 1..n targets (an "arms" priority becomes a
// target per primary lift), which is a foreign key rather than a column.
//
// The four unions below MUST stay word-for-word identical to the analytics
// vocabulary in `analytics/goal-band.ts` (VW-348) — `GoalMetric`,
// `GoalBandBasis` and `GoalInfoLevel` there. They are restated rather than
// imported because the persistence CONTRACT may not depend on an analytics
// module; the tool layer (VW-350) is where the two meet, and a mismatch
// surfaces there as a type error.

/** What a stored target measures. Mirrors `GoalMetric` in `analytics/goal-band.ts`. */
export type StoredGoalMetric =
  | 'top_load_at_reps'
  | 'reps_at_load'
  | 'e1rm_trend'
  | 'sessions_28d'
  | 'bodyweight'
  | 'composite_strength';

/** What the band was derived from. Mirrors `GoalBandBasis` in `analytics/goal-band.ts`. */
export type StoredGoalBandBasis = 'execution_ramp' | 'rp_ramp' | 'own_slope';

/** How much history backed the derivation. Mirrors `GoalInfoLevel` in `analytics/goal-band.ts`. */
export type StoredGoalInfoLevel = 'cold' | 'ramp' | 'own';

/** Whether the declaration names a muscle group or a single lift. */
export type StoredPriorityKind = 'muscle' | 'lift';

/** How much programme attention the declaration asks for. */
export type StoredPriorityLevel = 'specialize' | 'maintain' | 'deprioritize';

/** Who fixed a target's numbers. Absent means still proposed, so still movable. */
export type StoredGoalTargetAcceptedBy = 'coach-default' | 'user';

/** How a retired target ended. */
export type StoredGoalTargetOutcome = 'met' | 'missed' | 'abandoned';

/**
 * One row of `priorities` — what the human declared, once per block.
 *
 * `ref` is a catalog primary-muscle string when `kind` is `'muscle'` and an
 * `exerciseId` when it is `'lift'`. `mesosHeld` counts the mesocycles this
 * declaration has survived, which is what the "commit to a couple more?" nudge
 * reads. A retired row keeps `mesosHeld`: how long a priority was held is part
 * of the record, not state that stops applying.
 */
export interface StoredPriority {
  id: string;
  userId: string;
  blockId?: string;
  horizonWeeks: number;
  kind: StoredPriorityKind;
  ref: string;
  level: StoredPriorityLevel;
  declaredAt: string;
  retiredAt?: string;
  mesosHeld: number;
}

/**
 * One row of `goal_targets` — the coach's band for one metric of one priority.
 *
 * FIXED ONCE ACCEPTED (human decision, 2026-09-13). While `acceptedBy` is
 * absent the target is a proposal and its numbers may be re-derived freely;
 * once it is set, {@link SessionStore.putGoalTarget} refuses to move
 * `committedValue` or `stretchValue`. The only exits from an accepted target
 * are retirement with an `outcome`, or `newChapterAt` — a technique reform
 * that makes the old start value a measurement of a different movement.
 *
 * `startValue` / `startMeasuredAt` are READ FROM HISTORY, never typed: the
 * coach derives a band from what the lifter has already done.
 *
 * `tierUsed` stores the DECLARED tier, because magnitude is judged against
 * what the lifter says they are; `tierProvisional` is set when the tier-signal
 * clamp disagreed with that declaration. Storing the clamped tier instead
 * would lose the declaration, and storing only one flag would lose which of
 * the two the band was actually built from.
 *
 * `dietPhaseAtDerivation` is free text rather than a union: recomposition is
 * coming as a fourth phase, and a CHECK constraint here would reject a row
 * the phase table already accepts.
 */
export interface StoredGoalTarget {
  id: string;
  priorityId: string;
  metric: StoredGoalMetric;
  exerciseId?: string;
  anchorReps?: number;
  /** The fixed load a `reps_at_load` target counts reps at (VW-399, v31). Absent on older rows. */
  anchorLoad?: number;
  /** The block this target was set for (VW-473, v33). Absent on older rows and unbound targets. */
  blockId?: string;
  startValue: number;
  startMeasuredAt: string;
  bandLowPctPerWeek: number;
  bandHighPctPerWeek: number;
  committedValue: number;
  stretchValue: number;
  basis: StoredGoalBandBasis;
  infoLevel: StoredGoalInfoLevel;
  tierUsed: string;
  tierProvisional: boolean;
  dietPhaseAtDerivation: string;
  acceptedBy?: StoredGoalTargetAcceptedBy;
  acknowledgedStretch: boolean;
  derivedAt: string;
  endsAt: string;
  retiredAt?: string;
  outcome?: StoredGoalTargetOutcome;
  newChapterAt?: string;
}

// --- Atomic goal target writes (VW-589) ---

/** The columns {@link SessionStore.acceptGoalTarget} writes; an absent optional keeps the row's. */
export interface GoalTargetAcceptance {
  committedValue: number;
  stretchValue: number;
  acceptedBy: StoredGoalTargetAcceptedBy;
  acknowledgedStretch: boolean;
  anchorLoad?: number;
  blockId?: string;
  endsAt?: string;
}

/** The open advisory an acceptance answers, claimed in the acceptance's own transaction. */
export interface GoalTargetOfferClaim {
  decisionId: string;
  answer: AdvisoryAnswer;
  retire?: AdvisoryAnswerRetire;
}

/** `offer_answered`: another call answered the claimed offer first, and nothing was written. */
export type GoalTargetAcceptOutcome =
  | { kind: 'accepted'; target: StoredGoalTarget }
  | { kind: 'offer_answered' };

/** Why a `block_schedules` row was written (VW-473). */
export const BLOCK_SCHEDULE_KINDS = [
  'planned',
  'moved',
  'resized',
  'week_skipped',
  'cleared',
] as const;
export type BlockScheduleKind = (typeof BLOCK_SCHEDULE_KINDS)[number];

/** Who wrote a `block_schedules` row: the lifter, the coach's approved default, or an import. */
export const BLOCK_SCHEDULE_CHANGED_BY = ['user', 'coach-default', 'import'] as const;
export type BlockScheduleChangedBy = (typeof BLOCK_SCHEDULE_CHANGED_BY)[number];

/**
 * A missed calendar week, keyed by the local Monday it starts on, so its identity does not
 * depend on the order earlier skips were applied. `hold` keeps the block's end date and marks
 * that week's plan week held; `extend` inserts an off week there and moves every later plan
 * week one week on.
 */
export interface BlockScheduleSkip {
  weekOf: string;
  mode: 'hold' | 'extend';
  reason?: string;
}

/**
 * One row of `block_schedules` (VW-473, v33): a COMPLETE snapshot of one block's calendar,
 * never a delta and never edited. The live schedule is the row with the highest `seq`.
 * `startsOn` is a local ISO date on a Monday, absent only on a `cleared` row.
 */
export interface StoredBlockSchedule {
  id: string;
  blockId: string;
  seq: number;
  startsOn?: string;
  weeksCount: number;
  skips: BlockScheduleSkip[];
  kind: BlockScheduleKind;
  reason?: string;
  changedBy: BlockScheduleChangedBy;
  declaredAt: string;
}

/** What a caller supplies to append a schedule row; the store assigns `id` and `seq`. */
export type AppendBlockScheduleInput = Omit<StoredBlockSchedule, 'id' | 'seq'>;

/** One block and its live schedule row, as a schedule derive sees them (VW-536). */
export interface ScheduledBlock {
  block: StoredTrainingBlock;
  /** The live row (highest `seq`); `undefined` for a block with no schedule. */
  live: StoredBlockSchedule | undefined;
  programArchived: boolean;
}

/** What a schedule derive writes: the rows to append, the block row when it changes, and its answer. */
export interface DerivedBlockSchedules<T> {
  block?: StoredTrainingBlock;
  rows: readonly AppendBlockScheduleInput[];
  result: T;
}

/** The block an import lands in, found by name, and the fields a new one is created with. */
export interface ImportWeeksInput {
  programId: string;
  blockName: string;
  blockDefaults: { notes?: string };
  span: (existingNames: readonly string[]) => readonly string[];
}

/** The import block as written, each label's week id, and the dating row appended, if any. */
export interface ImportWeeksResult {
  block: StoredTrainingBlock;
  weekIds: Map<string, string>;
  schedule: StoredBlockSchedule | null;
}

/**
 * One committed training day and the day it falls back to when that one breaks. Shaped like
 * the composer's `PlannedSlot` (`src/accountability/types.ts`), which is what renders it.
 */
export interface CommitmentDay {
  day: string;
  fallbackDay: string;
}

/**
 * One revision of one week's commitment (VW-505, v37). `ifThen` and `wording` are the LIFTER's
 * own sentences, stored and rendered verbatim — no trim, no normalisation, no rewrite.
 *
 * `effectiveFrom` is the local Monday the week opens on and `effectiveTo` the next committed
 * week's Monday (`null` while this is the latest week), so a commitment stands until the next
 * one supersedes it rather than expiring on Sunday night. `sessionsPerWeek` is `days.length`
 * and states no target of its own: how many sessions is the `sessions_28d` goal target's claim.
 */
export interface StoredCommitment {
  id: string;
  userId: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  sessionsPerWeek: number;
  days: CommitmentDay[];
  ifThen: string;
  wording: string;
  revision: number;
  declaredAt: string;
}

/** What a caller declares; the store assigns `id`, `revision`, `effectiveTo` and the count. */
export interface DeclareCommitmentInput {
  userId: string;
  effectiveFrom: string;
  days: CommitmentDay[];
  ifThen: string;
  wording: string;
  declaredAt: string;
}

/**
 * The stored revision, and whether this declaration wrote one. `unchanged` is true when the
 * content matched the week's latest revision byte for byte: a retry is a no-op that returns
 * the existing row rather than a correction that bumps `revision`.
 */
export interface DeclaredCommitment {
  commitment: StoredCommitment;
  unchanged: boolean;
}

/** Options for {@link SessionStore.listPriorities}. Retired rows are excluded by default. */
export interface ListPrioritiesOptions {
  includeRetired?: boolean;
}

/**
 * Which targets to list: every target of one priority, or every target of one
 * user's priorities. A union rather than two optional fields, so "neither" and
 * "both" are not states the implementation has to reject at runtime.
 */
export type GoalTargetSelector = { priorityId: string } | { userId: string };

/** Options for {@link SessionStore.listGoalTargets}. Retired rows are excluded by default. */
export interface ListGoalTargetsOptions {
  includeRetired?: boolean;
}

/**
 * Filter parameters for `listSessions`. `sort` defaults to `'startedAt:desc'`
 * and `limit` defaults to `50` at the implementation layer.
 */
export interface SessionListFilter {
  from?: string;
  to?: string;
  exerciseId?: string;
  sort?: 'startedAt:desc' | 'startedAt:asc';
  limit?: number;
  offset?: number;
  /**
   * Whose sessions to list (VW-169). ABSENT MEANS THE OWNER'S — the query
   * filters `lifter IS NULL` — so a guest's session never shows up in the
   * owner's history unless it is asked for by label.
   */
  lifter?: string;
  /**
   * Which kind of recorded work to read (VW-489). ABSENT MEANS `'training'`, so
   * a caller that says nothing gets the lifter's real history and unreviewed
   * rows stay out of it. `'any'` is the explicit opt-out, for the reads the
   * review itself runs on.
   */
  kind?: SessionKindFilter;
}

/**
 * Filter parameters for `countSessions`. Mirrors {@link SessionListFilter}'s
 * predicate half plus the user dimension; the pagination and ordering members
 * (`sort` / `limit` / `offset`) are deliberately IGNORED by the count, because
 * the count of a page is not a count.
 */
export type SessionCountFilter = SessionListFilter & {
  userId?: string;
  /**
   * Restrict to sessions that have actually finished (`ended_at IS NOT
   * NULL`). Added for the tier-signal MVP (VW-92), whose logged-workout
   * count is explicitly defined over completed sessions only — an
   * in-progress session should not count toward graduation evidence.
   */
  endedOnly?: boolean;
};

/**
 * What `session.review_list` may ask for. `'unreviewed'` is the default and the
 * reason the read exists; no analytic reader ever asks for it.
 */
export type SessionReviewKindFilter = SessionKindFilter | 'unreviewed';

/**
 * One session on the review list (VW-489) — enough to say training or test
 * without opening it. Sessions are stored one row per exercise, so a row is a
 * movement and the caller groups rows into local days.
 */
export interface SessionReviewRow {
  sessionId: string;
  startedAt: string;
  endedAt?: string;
  exerciseId?: string;
  exerciseName?: string;
  /** Absent means never reviewed, which is what the list is for. */
  kind?: SessionKind;
  setCount: number;
  workingSetCount: number;
  /** Heaviest working set, absent when no working set recorded a load. */
  topLoadLbs?: number;
  /** End of the last set of any purpose. Used for the day's span, never for its date. */
  lastSetEndedAt?: string;
  /**
   * End of the last WORKING set. This is the instant the training-day rule dates an
   * unended session by, so the review list buckets by it too — a day the owner marks
   * has to be the day the report files it under (VW-489).
   */
  lastWorkingSetEndedAt?: string;
  /** Whether a planned exercise or workout template was attached to this session. */
  planned: boolean;
}

/** What one `setSessionKindWhere` call found and wrote, read under its own write lock. */
export interface SessionKindWrite {
  rows: { sessionId: string; priorKind?: SessionKind; written: boolean }[];
  /** Set rows re-marked, across the written sessions only. */
  setsChanged: number;
}

/**
 * The earliest and latest `started_at` among sessions matching `filter`
 * (same predicates as {@link SessionCountFilter}, pagination fields ignored
 * for the same reason `countSessions` ignores them). Both `null` when no
 * session matches.
 */
export interface SessionDateSpan {
  first: string | null;
  last: string | null;
}

/**
 * Why a set was performed. The four values the `sets.set_purpose` CHECK
 * constraint admits; `'warmup'` is the one `StoredSet.isWarmup` reflects (the
 * `is_warmup` column is GENERATED from this one, so the two cannot drift).
 */
export type SetPurpose = 'working' | 'warmup' | 'probe' | 'technique';

/**
 * What a set was and how many rep rows it has, without the rows or the device's settings. A reader
 * that takes this cannot reach a rep by mistake: it does not compile.
 */
export type SetHead = Pick<
  StoredSet,
  | 'id'
  | 'sessionId'
  | 'exerciseId'
  | 'startedAt'
  | 'endedAt'
  | 'lifter'
  | 'source'
  | 'capture'
  | 'setPurpose'
  | 'isWarmup'
  | 'partial'
  | 'purposeStated'
  | 'trainingMode'
  | 'weightLbs'
  | 'chainsLbs'
  | 'damperLevel'
  | 'loadBasis'
  | 'loggedReps'
  | 'statedRir'
  | 'firmwareRepCount'
  | 'firmwareRepsJson'
  | 'deviceId'
  | 'side'
  | 'limb'
  | 'coupling'
  | 'bilateralGroupId'
> & { readonly reps: { readonly length: number } };

/** Which of the owner's sets {@link SessionStore.listSetHeads} gives. They compose. */
export interface SetHeadsFilter {
  exerciseId?: string;
  sessionId?: string;
  /** Inclusive lower bound on `startedAt`. */
  from?: string;
  /** Inclusive upper bound on `startedAt`. */
  to?: string;
  /** Training alone when left out, as in `listSessions`. */
  kind?: SessionKindFilter;
}

/** Filter parameters for `countSets`. */
export interface SetCountFilter {
  userId?: string;
  sessionId?: string;
  /**
   * Count bilateral GROUPS rather than rows. A two-armed lift is stored as two
   * rows sharing a `bilateral_group_id` — deliberately, since merging them
   * would force picking one of two firmware rep counts — so "how many sets did
   * I do?" has two legitimate answers and the caller picks which one it means.
   *
   * A NULL `bilateral_group_id` is NOT a group: every ungrouped row counts as
   * one on its own. Defaults to `false` (count rows).
   */
  collapseBilateral?: boolean;
}

/** One working set as its load; see `listOwnerWorkingLoads`. */
export interface WorkingLoad {
  endedAt: string;
  weightLbs?: number;
}

/**
 * Filter parameters for `getSetsForExercise`. `userId` and `exerciseId` are
 * required because they are the key: a per-exercise history that spans users,
 * or one that has to scan every exercise to find one, is not the query.
 */
export interface ExerciseSetsFilter {
  userId: string;
  exerciseId: string;
  /** Inferred physical configuration (bench height, attachment, stance). */
  setupId?: string;
  /** Body side: the stated `limb`, else the unit's `side` (VW-1055). Never `slot`. */
  side?: StoredSide;
  /**
   * With {@link side}: also return sets stated as worked by both limbs (VW-1055), for a
   * per-side volume read that credits each side half. Never for a left/right comparison.
   */
  includeBothLimbs?: boolean;
  /** Versioned settings-context hash, `'v1:<hash>'`. */
  settingsHash?: string;
  /**
   * Purposes to include. An EMPTY array matches nothing — an empty filter list
   * that silently means "all" is how a caller ends up analysing warm-ups as
   * working sets without ever seeing an error.
   */
  purpose?: SetPurpose[];
  /**
   * Whose sets to read (VW-169). ABSENT MEANS THE OWNER'S — the query filters
   * `lifter IS NULL`. This is the default that keeps a guest's working set out
   * of the owner's baseline recalc, anchor reharvest and progression history
   * without every caller having to remember to exclude it.
   */
  lifter?: string;
  /**
   * Which kind of recorded work to read (VW-489). ABSENT MEANS `'training'`, so
   * a caller that says nothing gets the lifter's real history and unreviewed
   * rows stay out of it. `'any'` is the explicit opt-out, for the reads the
   * review itself runs on.
   */
  kind?: SessionKindFilter;
  /** Inclusive lower bound on `startedAt`. */
  from?: string;
  /** Inclusive upper bound on `startedAt`. */
  to?: string;
  /** Absent means unbounded, matching `getSetsForSession`. */
  limit?: number;
}

/**
 * Stored telemetry snapshot for a single device read. Reserved for future
 * persistence of device-state samples; not used in Wave 1 transport flows but
 * declared here so the WA-04 alignment is type-checked end to end.
 */
export interface StoredDeviceTelemetry {
  recordedAt: string;
  deviceId: string;
  weightLbs?: number;
  trainingMode?: TrainingModeName;
  batteryPercent?: number;
}

/**
 * Mesocycle focus tag. Open-typed via the `string` member so callers can
 * persist freeform labels (e.g. `'volume-accumulation'`) when the canonical
 * tags aren't a fit.
 */
export type TrainingFocus = 'hypertrophy' | 'strength' | 'peaking' | 'deload' | string;

/** A multi-week training program (the top-level planning container). */
export interface StoredTrainingProgram {
  id: string;
  name: string;
  description?: string;
  createdAt: string;
  archivedAt?: string;
}

/** A mesocycle within a program (e.g. a 4-week hypertrophy block). */
export interface StoredTrainingBlock {
  id: string;
  programId: string;
  orderIndex: number;
  name: string;
  focus?: TrainingFocus;
  weeksCount: number;
  notes?: string;
}

/** A single week within a block. */
export interface StoredTrainingWeek {
  id: string;
  blockId: string;
  orderIndex: number;
  name?: string;
  /** PRESCRIBED phase for this week (e.g. "deload", "accumulation") — free text, no enum. */
  phaseType?: string;
  /** `training_weeks.is_deload` is `NOT NULL DEFAULT 0`, so this is never absent on a read. */
  isDeload: boolean;
  /** Mesocycle week index — distinct from `orderIndex`, which is position within the block. */
  weekIndex?: number;
}

/** A planned workout within a week (e.g. "Upper A"). */
export interface StoredWorkoutTemplate {
  id: string;
  weekId: string;
  dayLabel?: string;
  name: string;
  notes?: string;
  orderIndex: number;
  /**
   * Stable key from the system that authored this row (`tc:workout:<id>` for a
   * TrueCoach import), UNIQUE where present. Absent on anything created
   * locally, which is what lets a re-import update in place without ever
   * touching a hand-built template.
   */
  externalId?: string;
}

/**
 * Coach-set tempo override on a planned exercise (VW-46), seconds per phase.
 * Canonical order at every MCP/store boundary is `[ecc, pauseBottom, con, pauseTop]`
 * (matching `@voltras/workout-analytics`' `getSetTempoSeconds`) — a NAMED object here
 * so a consumer can never silently transpose it the way a bare tuple could be.
 */
export interface StoredTargetTempo {
  ecc: number;
  pauseBottom: number;
  con: number;
  pauseTop: number;
}

/**
 * What a planned row states as its goal (VW-448 amendment). One kind per row, and the
 * other effort fields become its guards: a `rep_range` row's `targetRpe` is a cap, not a
 * second goal. Absent means the row states no goal, which is a real answer and never an
 * implied one — `defaultGoalKind` derives the kind from the fields a row already carries.
 */
export const PLAN_GOAL_KINDS = ['rep_range', 'target_rpe', 'velocity_loss'] as const;
export type PlanGoalKind = (typeof PLAN_GOAL_KINDS)[number];

/**
 * The intent a rest was learned under (VW-445 s.3.1). `none` is a real key, not a gap:
 * a value learned for a stated intent is not evidence for a row that states none.
 */
export const LEARNED_REST_INTENTS = ['strength', 'hypertrophy', 'power', 'none'] as const;
export type LearnedRestIntent = (typeof LEARNED_REST_INTENTS)[number];

/** How far a run has got. `learned` is a claim about evidence, so it is stored, not derived. */
export const LEARNED_REST_STATES = ['calibrating', 'learned'] as const;
export type LearnedRestStateValue = (typeof LEARNED_REST_STATES)[number];

/** Where the value a run started from came from, kept so a number can explain itself. */
export const LEARNED_REST_BASE_SOURCES = ['plan', 'lifter_factor', 'intent_default'] as const;
export type LearnedRestBaseSourceValue = (typeof LEARNED_REST_BASE_SOURCES)[number];

/**
 * What a planned weight counts (VW-1176): both cables of a shared bar together, without the
 * bar's own weight, or one unit's setting.
 */
export const PLANNED_WEIGHT_SCALES = ['bar_total', 'each_unit'] as const;
export type PlannedWeightScale = (typeof PLANNED_WEIGHT_SCALES)[number];

/** What a planned weight counts on a lift done with two dumbbells (VW-1298). */
export const TARGET_LOAD_BASES = ['dumbbell_each', 'dumbbell_pair'] as const;
export type TargetLoadBasis = (typeof TARGET_LOAD_BASES)[number];

export const isTargetLoadBasis = (value: unknown): value is TargetLoadBasis =>
  (TARGET_LOAD_BASES as readonly unknown[]).includes(value);

/** A planned exercise within a workout template (sets/reps/weight prescription). */
export interface StoredPlannedExercise {
  id: string;
  workoutTemplateId: string;
  exerciseId: string;
  orderIndex: number;
  targetSets: number;
  targetRepsLow?: number;
  targetRepsHigh?: number;
  targetWeightLbs?: number;
  /** What `targetWeightLbs` counts. Absent means not known, never one or the other (VW-1176). */
  targetWeightScale?: PlannedWeightScale;
  /** For a pair of dumbbells, what `targetWeightLbs` counts. Absent means not known (VW-1298). */
  targetLoadBasis?: TargetLoadBasis;
  /** Why the row has its load, or has none. Absent: nobody wrote it down (VW-1298). */
  loadReason?: KeptReason;
  targetRpe?: number;
  /**
   * The reps in reserve each working set should stop at (VW-1042). The progression effort gate
   * reads a set's stated reps in reserve against it when no working set carries telemetry.
   */
  targetRir?: number;
  restSec?: number;
  notes?: string;
  /** Coach-set tempo override; absent when the coach left it unset (VW-46). */
  targetTempo?: StoredTargetTempo;
  /**
   * Why this exercise is programmed (VW-266). Supplies the velocity-loss stop
   * threshold for sets trained against it when the caller states none.
   *
   * Absent means the coach did not say, and nothing downstream may read that
   * as an implied `strength`: a wrong intent here becomes a stop cue at the
   * wrong rep.
   */
  trainingIntent?: TrainingIntent;
  /**
   * The goal this row states (VW-448 amendment). Absent means it states none; nothing
   * infers one from `trainingIntent`, which keeps its own two jobs.
   */
  goalKind?: PlanGoalKind;
  /** The velocity-loss goal, 1 to 95. Only meaningful under `goalKind: 'velocity_loss'`. */
  targetVelocityLossPct?: number;
  /**
   * Whether the system probes and learns this row's rest (VW-445). Absent on a write means
   * the default, on; a read always states it, because the column is NOT NULL. Off with a
   * `restSec` is a fixed rest, exactly as today; off without one reads a frozen learned
   * value if there is a trusted one.
   */
  restLearning?: boolean;
  /** Stable authoring key (`tc:item:<id>`), UNIQUE where present. See `StoredWorkoutTemplate`. */
  externalId?: string;
}

/**
 * One template plus its exercises, as an importer hands them to the store.
 * `templateId` / `id` are absent for a row the importer has not seen before —
 * the store resolves an existing row by `externalId` and only mints a UUID
 * when there is none, which is what keeps a re-import idempotent.
 */
export interface PlanImportTemplate {
  externalId: string;
  weekId: string;
  dayLabel?: string;
  name: string;
  notes?: string;
  orderIndex: number;
  exercises: PlanImportExercise[];
}

export interface PlanImportExercise {
  externalId: string;
  exerciseId: string;
  orderIndex: number;
  targetSets: number;
  targetRepsLow?: number;
  targetRepsHigh?: number;
  targetWeightLbs?: number;
  restSec?: number;
  notes?: string;
  /** Written on a NEW row only; a re-import keeps the stored kind (VW-537). */
  goalKind?: PlanGoalKind;
  /** Written on a NEW row only: on without a rest, off with one (OWNER, "written rests stay fixed"). */
  restLearning?: boolean;
  // No targetTempo here (VW-46): the TrueCoach parser is not a source of coach
  // tempo data yet, so an import never carries one.
}

/** Row counts per outcome. `unchanged` is a row whose stored values already matched. */
export interface PlanImportCounts {
  templates: number;
  exercises: number;
}

export interface PlanImportResult {
  imported: PlanImportCounts;
  updated: PlanImportCounts;
  unchanged: PlanImportCounts;
}

/** Links a completed session to a planned exercise / workout template. */
export interface StoredProgramAssignment {
  id: string;
  sessionId: string;
  plannedExerciseId?: string;
  workoutTemplateId?: string;
  assignedAt: string;
}

/**
 * A user's self-reported training background (I4 / VW-96 Wave 3). Storage
 * only — every field here is captured verbatim from what the user declared,
 * with zero derivation or tier-classification. That logic (the tier signal)
 * is a separate, already-scoped effort (VW-92) that reads this row; it does
 * not write it.
 */
/**
 * Willingness to be pushed hard, which RP keeps DISTINCT from both where the
 * lifter is now and where they want to end up (VMCP-06.04 / B39). It moves how
 * aggressively effort is prescribed; it never moves a set count.
 */
export type EffortTolerance = 'low' | 'moderate' | 'high';

/**
 * A self-reported injury or limitation (VW-148 / B42). Verbatim self-report:
 * nothing here is a diagnosis and nothing downstream interprets it clinically.
 */
export interface StoredInjury {
  area: string;
  kind: 'sharp_in_set' | 'lingering_joint' | 'other';
  note?: string;
  /** The hard gate. `true` means defer to a doctor; never interpreted further. */
  cardioLimitation?: boolean;
}

export interface StoredTrainingProfile {
  userId: string;
  /** 'beginner' | 'intermediate' | 'advanced', as declared by the user. */
  declaredTier?: string;
  declaredAt?: string;
  yearsTraining?: number;
  /** The rp-s10 consistency probe. */
  historyConsistent?: boolean;
  /** The rp-s4/s6 plateau probe. */
  everPlateaued?: boolean;
  reportedSetsPerMuscle?: number;
  goal?: string;
  goalSetAt?: string;
  daysAvailable?: number;
  daysReliable?: number;
  /** Where the lifter is NOW, free text. Never merged into `goal`. */
  currentBaseline?: string;
  effortTolerance?: EffortTolerance;
  /** Where the lifter wants to END UP, free text. Never merged into `goal`. */
  target?: string;
  /** Self-reported injuries/limitations (VW-148 / B42). Replaced wholesale. */
  injuries?: StoredInjury[];
  /** The named program `reportedSetsPerMuscle` came from (VW-148 / B36). */
  namedProgramHistory?: string;
  /**
   * How many months the most recent break from consistent training lasted (v34). The LENGTH of
   * the break, not the time since it ended, so the answer never goes stale. 0 = never stopped.
   */
  lastBreakMonths?: number;
  /**
   * How many months the break the lifter is coming back from RIGHT NOW lasted (v47, VW-1003).
   * Unlike `lastBreakMonths`, which describes a break before the current stretch of training,
   * this one ends with the lifter's first logged training day; the re-entry rule reads it.
   */
  returnBreakMonths?: number;
  /**
   * The latest answer to the return clearance question and its date (v46, VW-976). Only which of
   * three answers was given: what a limit is never reaches the store.
   */
  returnClearance?: StoredReturnClearance;
  /** What a block draft may use (v58, VW-1300). Absent: never asked. */
  gear?: Gear;
  /** Movements a draft must leave out. `[]`: asked, none. Absent: never asked. */
  avoid?: readonly Movement[];
  /** Yes or no for each attachment asked about. A missing key: not answered. */
  attachments?: AttachmentAnswers;
  onboardedAt?: string;
  /** Per-field `{field: 'user'|'llm'|'default'}` — which answers the user
   * actually gave and which were assumed on their behalf. */
  provenance?: Record<string, 'user' | 'llm' | 'default'>;
  updatedAt: string;
}

/**
 * Where the cable anchors for a setup, as the lifter would name it off the
 * rig (VW-275). Landmarks only — no numeric heights are published for the
 * device, so none are recorded here (see the layout digest cited in
 * `analytics/setup-cards.ts`).
 *
 * NOT the failure-anchor concept in `exercise-baselines.ts` (`anchorCount` /
 * `anchorSpread`) — that "anchor" is a stall event; this one is a mount point.
 * Same word, unrelated meaning, kept apart deliberately in field names below.
 */
export type SetupCardAnchor = 'low' | 'mid' | 'chest' | 'high';

/**
 * The physical/device configuration for one confirmed setup (VW-275):
 * anchor landmark, rack mount hole, the device's persisted cable-length
 * setting, and resistance mode. Written only by `exercise.confirm_setup`, and for how the
 * units are joined by the lifter's own answer on a screen (`plan/units-joined.ts`), alongside `label` and `confirmedAt` — a human states what the rig was set
 * to, the same way they state what to call it; nothing here is inferred.
 */
export interface SetupCard {
  /** Absent on a card that only says how the units are joined (VW-1298). Never filled with a guess. */
  anchor?: SetupCardAnchor;
  /** Rack hole index, when the mount indexes to one. */
  mountHole?: number;
  /** The device's Settings > Cable length value, as shown on its screen. */
  cableLengthSetting?: string | number;
  /** Resistance mode by its on-device menu name (e.g. "Normal", "Isokinetic"). */
  mode?: string;
  /**
   * How many Voltra units the exercise uses (VW-1054). Absent means nobody has
   * said, which is not the same as one: `set.start` never guesses it from the
   * exercise name. A catalog bar lift (`vts-*`) with no count arms both units
   * (VW-1097), because the catalog says it is two units on one bar.
   */
  units?: 1 | 2;
  /** The slot of the one unit, present only when `units` is 1. */
  unitSlot?: StoredSide;
  /**
   * How the two units are joined (VW-1097): `'rigid'` on one bar or handle, `'independent'`
   * on their own handles. Never with `units: 1`. Absent means not stated; each set's close
   * then stores `'rigid'` for a catalog bar lift and nothing otherwise.
   */
  coupling?: UnitCoupling;
  /**
   * The rig this exercise is done on (VW-1107), a `rigs` id. Each set's close keeps the rig
   * of the most recently confirmed card that names one. Absent means not named.
   */
  rigId?: string;
}

/**
 * A persisted `exercise_setups` row — one inferred physical configuration
 * (bench height, attachment, stance) for one (user, exercise, side) (VW-119).
 *
 * INFERRED, NOT DECLARED. `label` is a neutral generated ordinal ("setup 1")
 * until a human names it through `exercise.confirm_setup`, which is also the
 * only writer of `confirmedAt`. Re-running the inference re-derives which sets
 * belong together and never overwrites either.
 *
 * There is no `side` column, deliberately: the side is one of the dimensions
 * `setupRowId` encodes, so the id IS the key and a row cannot disagree with it.
 */
export interface StoredExerciseSetup {
  /** `setupRowId` or `statedSetupId` from `store/exercise-setups.ts` — never hand-rolled. */
  id: string;
  userId: string;
  exerciseId: string;
  /** Generated ordinal, or the name a human confirmed. */
  label?: string;
  /** When this cluster was FIRST inferred, not when the job last ran. */
  detectedAt?: string;
  /** Set only by `exercise.confirm_setup`. Absent ⇒ nobody has vouched for the name. */
  confirmedAt?: string;
  /** Which rule set produced the cluster. A bump re-clusters; see SETUP_CLUSTER_VERSION. */
  clusterVersion?: string;
  /** No longer inferred (a version bump, or its sets moved). Never deleted — it is an FK parent. */
  retiredAt?: string;
  /** Set only by `exercise.confirm_setup`, carried forward on re-inference like `label`. */
  card?: SetupCard;
}

/** Key for `listExerciseSetups`: the dimensions a setup row is filed under. */
export interface ExerciseSetupFilter {
  userId: string;
  exerciseId: string;
}

/**
 * The slice of the store the ROM-clustering job in `store/exercise-setups.ts`
 * needs. Split out so the job is testable against a fake without standing up
 * the whole {@link SessionStore}.
 */
export interface ExerciseSetupStore {
  getSetsForExercise(filter: ExerciseSetsFilter): Promise<StoredSet[]>;
  getExerciseSetup(id: string): Promise<StoredExerciseSetup | undefined>;
  /** Live rows only — a retired setup is history, not a clustering candidate. */
  listExerciseSetups(filter: ExerciseSetupFilter): Promise<StoredExerciseSetup[]>;
  putExerciseSetup(setup: StoredExerciseSetup): Promise<void>;
  stampSetSetup(setId: string, setupId: string | null): Promise<void>;
}

/**
 * Confidence tier of a per-(user, exercise, setup, side) baseline. See
 * `store/exercise-baselines.ts` for the thresholds each transition needs.
 *
 * The tier describes HOW MUCH and HOW CONSISTENT the observation history is —
 * never the baseline's numbers, which are recomputed from stored reps on every
 * read.
 */
export type BaselineState = 'COLD' | 'SHAPE_ONLY' | 'PROVISIONAL' | 'CALIBRATED' | 'STALE';

/**
 * A persisted `exercise_baselines` row (I5 / B56).
 *
 * STATE ONLY. There is deliberately no `romBaselineM` / `tempoBaselineMs` /
 * `referenceVelocityMps` here: those are computed fresh from stored reps,
 * because a value persisted from a formula that later changes becomes a silent
 * lie (data-layer-migration-plan.md §2 C2). What this row carries is history
 * about our own confidence, which no amount of rep data reproduces.
 *
 * `setupId` is absent unless the caller asked for a setup-keyed row. A baseline
 * with no setup pools every set for the key, which is what "the one default
 * setup for this exercise" means and what every row written before VW-119
 * shipped is.
 */
export interface StoredExerciseBaseline {
  /** `baselineKeyId(key)` from `@voltras/workout-analytics` — never a hand-rolled id. */
  id: string;
  userId: string;
  exerciseId: string;
  /** Inferred physical configuration. Absent ⇒ the pooled, setup-agnostic row. */
  setupId?: string;
  /** Absent means the side-agnostic view, not "unknown side". */
  side?: StoredSide;
  state: BaselineState;
  /** Coarse 0–1 ordering scalar. Not a probability; do not do arithmetic with it. */
  confidence?: number;
  /** DISTINCT sessions contributing qualifying sets, not the set count. */
  observedSessions: number;
  /** Failure anchors backing this baseline. */
  anchorCount: number;
  /** Coefficient of variation of anchor terminal velocity; absent below two anchors. */
  anchorSpread?: number;
  /**
   * When the most recent counting anchor was observed. Absent when the key has
   * none. Answers "how long since we last saw this user fail here", which
   * `anchorCount` alone cannot: three anchors from last spring and three from
   * last week are the same count and different evidence.
   */
  lastAnchorAt?: string;
  firstObservedAt?: string;
  updatedAt: string;
  invalidatedAt?: string;
  invalidationReason?: string;
  /** Which rule set produced `state`. A row is only interpretable against it. */
  algorithmVersion: string;
  /**
   * The minimum velocity threshold fitted to minimise this exercise's own 1RM
   * prediction error (VW-299), m/s. Absent means the history could not support
   * a fit, and consumers fall back to the general default.
   */
  optimalMvt?: number;
  /** Mean absolute 1RM prediction error at `optimalMvt`, percent. */
  optimalMvtErrorPct?: number;
  /** Anchored sessions the fit was measured over. */
  optimalMvtSampleSize?: number;
  /**
   * Velocity on the heaviest set taken to failure — the individually observed
   * V1RM, stored beside the fit so the two are comparable. Banyard, Nosaka &
   * Haff (2017) measured this number's between-session ICC at 0.42, which is
   * why the fit exists rather than this being used directly.
   */
  optimalMvtObservedV1rm?: number;
}

/**
 * A persisted `failure_anchors` row (B59 / VW-174) — one set the harvest
 * filter examined and found to be a candidate.
 *
 * HARVESTED, NEVER PRESCRIBED. `source: 'harvested'` is the only value any
 * writer produces today: the product does not ask anyone to train to failure,
 * it labels a failure that already happened. `'prescribed'` exists in the
 * schema for an opt-in probe that has not been built and may never be.
 *
 * ABORTS ARE STORED TOO, and are what makes the hazard filter auditable: a set
 * cut short by pain looks exactly like a failure to a naive stall test, so it
 * is recorded with `filterVerdict: 'abort'` and its inputs, and never counted.
 * Sets that were never candidates at all (warm-ups, short sets) are not
 * written — a row per closed set would be noise, not history.
 */
export interface StoredFailureAnchor {
  id: string;
  userId: string;
  /** The set this verdict is about. */
  setId: string;
  exerciseId: string;
  /**
   * Inferred physical configuration. STILL ALWAYS ABSENT, even now that
   * `exercise_setups` has a writer (VW-119): stamping a setup here and then
   * filtering `selectAnchors` by it would silently drop every anchor harvested
   * before clustering shipped, demoting CALIBRATED baselines to SHAPE_ONLY.
   * Anchors stay pooled across an exercise's setups until that back-fill is a
   * task of its own.
   */
  setupId?: string;
  side?: StoredSide;
  /**
   * The lifter label of the set this anchor came from (VW-169). Absent means
   * the owner, and `selectAnchors` reads owner anchors only — so a guest's
   * stall can never move the owner's baseline even if a later reharvest pass
   * writes one.
   */
  lifter?: string;
  observedAt: string;
  source: 'harvested' | 'prescribed';
  /** Final-rep concentric mean velocity, m/s. Only anchors that carry one contribute spread. */
  terminalVelocityMps?: number;
  loadLbs?: number;
  repCount?: number;
  /** Recorded so the selection bias in harvested anchors can be corrected later. */
  setIndexInSession?: number;
  /** Seconds from session start to this set's start; same purpose as the index. */
  sessionPositionSec?: number;
  /** The measurements behind the verdict, so a later filter version can re-score it. */
  filterInputs: Record<string, unknown>;
  filterVerdict: 'failure' | 'abort' | 'not_candidate';
  /** Which filter produced `filterVerdict`, thresholds included. */
  filterVersion: string;
  /** Reps in reserve the lifter reported (VW-499). Present means reported, whatever `source` says. */
  selfReportedRir?: number;
}

/**
 * One lifter's fitted RIR-velocity curve for one exercise (VW-298).
 *
 * The MODEL is persisted here, unlike `exercise_baselines`, which stores state
 * only. The distinction is what the row costs to reproduce: a baseline's values
 * are a formula away from reps that are still on disk, while a fit is an
 * optimisation over a selected corpus, and re-running it on every read would
 * give a different answer as soon as the selection rules changed. `version`
 * inside `model` names the rules in force, so a stale fit is identifiable
 * rather than silently re-interpreted.
 */
export interface StoredRirVelocityModel {
  userId: string;
  exerciseId: string;
  /** The fitted `RirVelocityModel`, as stored JSON. */
  model: Record<string, unknown>;
  fittedAt: string;
  /** Reps the fit was taken over. */
  sampleSize: number;
  /** The fit's R². */
  fitQuality: number;
}

/** Tally from one start-up pass over the stored RIR-velocity curves. */
export interface RirVelocityRefitCounts {
  /** Curves stored before the pass. */
  stored: number;
  /** Stale curves refitted under the current rules. */
  refitted: number;
  /** Stale curves that no longer qualify and were deleted. */
  removed: number;
}

/** Verdict tally from a reharvest pass over one key's sets. */
export interface FailureHarvestCounts {
  failure: number;
  abort: number;
  notCandidate: number;
}

/**
 * Persistence boundary for VMCP. The SQLite implementation in
 * `src/store/sqlite-store.ts` opens a `node:sqlite` database; consumers depend
 * only on this interface.
 */
/** A unit that had a load on, and has not reported its release since (VW-1281). */
export interface StoredLoadRecord {
  deviceId: string;
  /** The slot it was on, for a unit with no saved side. */
  slotId: string;
  /** Null when the unit had not said, or when a weight does not describe the load. */
  weightLbs: number | null;
  /** When the load was last seen on it. */
  at: string;
  /** A practice unit, so its record says nothing about a real one. */
  isPractice: boolean | null;
}

export interface SessionStore extends ExerciseSetupStore {
  /**
   * Upsert via `ON CONFLICT(id) DO UPDATE` (see the SqliteSessionStore
   * implementation). Called twice per session — once at `session.start`
   * (no `endedAt`), once at `session.end` (with `endedAt`) — so the second
   * call MUST update the existing row in place; a naive `INSERT` fails on it.
   *
   * DO NOT implement this as `INSERT OR REPLACE`. `sessions` is a foreign-key
   * cascade parent: `program_assignments.session_id REFERENCES sessions(id)
   * ON DELETE CASCADE`. `INSERT OR REPLACE` deletes the conflicting row before
   * re-inserting, and that delete cascades — every `session.end` re-put would
   * wipe the session's `program_assignment` links (the data-loss regression
   * fixed in #79). Update the row in place instead.
   *
   * On an existing row the re-put keeps the stored `lifter` and `preSessionCarbs`
   * (VW-584): {@link patchSession} is the one path that changes them after start.
   */
  putSession(s: StoredSession): Promise<void>;

  /**
   * Change the named fields of one stored session and return it as it now stands, or
   * `undefined` when no row matches (VW-536). Every other column is left as stored, so two
   * writers editing different fields both land. The diet-phase stamp is re-derived exactly as
   * {@link putSession} derives it, because it follows the lifter label.
   */
  patchSession(sessionId: string, patch: SessionPatch): Promise<StoredSession | undefined>;

  /**
   * Persist a completed (or partial) set together with its rep array.
   *
   * Same `INSERT OR REPLACE` prohibition as `putSession`: the set row is
   * re-put on retry paths (force-end on disconnect followed by an explicit
   * re-end), and a delete-then-insert would take the set's `reps` with it on
   * any schema where that edge is declared. Upsert in place.
   *
   * A re-put never changes an existing row's `lifter` or `limb` ({@link patchSetLifter} and
   * {@link patchSetLimb} own them), and
   * one that carries no bilateral group keeps the group already stamped (VW-583).
   */
  putSet(s: StoredSet): Promise<void>;

  /** Look up a session by id; returns `undefined` when no row matches. */
  getSession(id: string): Promise<StoredSession | undefined>;

  /**
   * Look up a set by id; returns `undefined` when no row matches. Required by
   * set-level metrics pipelines (`vbt.set`, `quality.rep`, `fatigue.set`)
   * which receive a bare `setId` with no surrounding `sessionId`.
   */
  getSet(id: string): Promise<StoredSet | undefined>;

  /**
   * Relabel one stored set (VW-169) and return it as it now stands, or
   * `undefined` when no row matches. Writes the `lifter` column and nothing
   * else, so a relabel can never roll back reps another writer persisted
   * (VW-536). `null` hands the set back to the owner.
   */
  patchSetLifter(setId: string, lifter: string | null): Promise<StoredSet | undefined>;

  /**
   * Correct one stored set's stated limb (VW-1055) and return it as it now stands, or
   * `undefined` when no row matches. Writes the `limb` column and nothing else, as
   * {@link patchSetLifter} does. `null` clears it, so the set reads its unit's side again.
   */
  patchSetLimb(setId: string, limb: StoredLimb | null): Promise<StoredSet | undefined>;

  /**
   * Stamp one stored set's bilateral group and return it as it now stands, or `undefined` when
   * no row matches. Writes the two group columns and nothing else, so the stamp can never roll
   * back reps or a label another writer persisted (VW-583).
   */
  patchSetBilateralGroup(
    setId: string,
    groupId: string,
    source: 'live' | 'inferred',
  ): Promise<StoredSet | undefined>;

  /** Filtered/paginated session listing. */
  listSessions(filter: SessionListFilter): Promise<StoredSession[]>;

  /**
   * Every session with no `ended_at`, whoever the lifter and whatever the kind (VW-856).
   * `listSessions` narrows to the owner's training by default; the idle-close rule has to see
   * the guest's and the unreviewed ones too.
   */
  listOpenSessions(): Promise<StoredSession[]>;

  /**
   * The instant of the session's last rep (VW-856): the newest idle rep, or the end of the
   * newest set that holds a rep. `undefined` when it has neither. A MAX over the whole
   * session, which `listIdleReps` (oldest 100 first) cannot give.
   */
  getLastRepAt(sessionId: string): Promise<string | undefined>;

  /**
   * Number of sessions matching `filter`. Same predicates as `listSessions`
   * plus `userId`, and it counts the whole match rather than a page — asking
   * "how many sessions have I recorded" through `listSessions` means listing
   * every row and counting them in JS, which is both wasteful and silently
   * wrong the moment the default limit clips the result.
   */
  countSessions(filter?: SessionCountFilter): Promise<number>;

  /**
   * Earliest and latest `started_at` among sessions matching `filter`. Added
   * for the tier-signal MVP (VW-92), which needs the calendar span a user's
   * logged sessions cover without pulling every row into memory just to take
   * `Math.min`/`Math.max` in JS.
   */
  getSessionDateSpan(filter?: SessionCountFilter): Promise<SessionDateSpan>;

  /**
   * One instant per session that is a TRAINING DAY, oldest start first — the only
   * store read behind a training-day count (VW-460, VW-489).
   *
   * A session qualifies when `filter` matches it AND it holds at least one working
   * set. Its instant is `ended_at`, or the end of its LAST WORKING SET when the
   * session was never ended: the owner's store holds 24 such rows, and a real
   * workout that nobody closed is still a day he trained. A session with no working
   * set is never a training day, ended or not — an empty row is a bench test that
   * opened and closed, not a visit to the gym.
   *
   * `endedOnly` is NOT forced on here and callers do not set it: the rule above is
   * what replaced it.
   */
  listTrainingDayInstants(filter?: SessionCountFilter): Promise<string[]>;

  /**
   * The owner's sessions as review rows (VW-489), newest start first. Not an
   * analytic read: it deliberately shows the rows every analytic read hides, so
   * there is something to review.
   */
  listSessionReviewRows(filter?: { kind?: SessionReviewKindFilter }): Promise<SessionReviewRow[]>;

  /**
   * Mark sessions test or training and cascade to their sets (VW-489). Returns
   * the number of SESSION rows written. Idempotent; re-marking is how a mistake
   * is undone. Callers re-derive baselines and the RIR fit afterwards — this
   * writes the flag and nothing else.
   */
  setSessionKind(sessionIds: readonly string[], kind: SessionKind): Promise<number>;

  /**
   * Mark the named owner sessions `kind` in one transaction, judging each against its LIVE
   * kind (VW-586): an unmarked row is always written, a row of the other kind only when
   * `mayReclassify`, and a row already of `kind` never. Every named row that exists comes
   * back with the kind it held before the write and whether this call wrote it, so a
   * caller's counts describe the rows it actually changed.
   */
  setSessionKindWhere(
    sessionIds: readonly string[],
    kind: SessionKind,
    opts: { mayReclassify: boolean },
  ): Promise<SessionKindWrite>;

  /** Return every set persisted for the given session, oldest-first. */
  getSetsForSession(sessionId: string): Promise<StoredSet[]>;

  /** The rows sharing one bilateral group id (VW-1102): the two units of one effort. */
  getSetsInBilateralGroup(groupId: string): Promise<StoredSet[]>;

  /**
   * Every grouped row frozen as `rigid` whose set started in `[from, to)`, oldest first
   * (VW-1102). Either bound may be absent. Reads both units of each bar effort.
   */
  getRigidGroupedSets(window: { from?: string; to?: string }): Promise<StoredSet[]>;

  /**
   * The free-weight day session (VW-1039) started in `[from, to)` for `lifter` (absent: the
   * owner), or `undefined`. It is a session named {@link LOGGED_DAY_SESSION_NAME} with no
   * exercise and no device set.
   */
  findLoggedDaySession(range: LoggedDayRange): Promise<StoredSession | undefined>;

  /** Move a session's `ended_at`, which {@link putSession} never moves once stamped. */
  moveSessionEnd(sessionId: string, endedAt: string): Promise<void>;

  /** The most recent logged set started in `[from, to)` for `lifter`, never a device set. */
  findLastLoggedSet(range: LoggedDayRange): Promise<StoredSet | undefined>;

  /**
   * Delete one logged set, or return `undefined` and delete nothing when `setId` is not a
   * logged set. The session's end moves back to its last remaining set; a free-weight day
   * session left with no set is deleted, so the day is no longer a training day.
   */
  deleteLoggedSet(setId: string): Promise<LoggedSetRemoval | undefined>;

  /**
   * Number of sets matching `filter`, optionally collapsing bilateral pairs
   * into one — see {@link SetCountFilter.collapseBilateral}.
   */
  countSets(filter: SetCountFilter): Promise<number>;

  /**
   * Every set a user performed for one exercise, oldest-first (ascending on
   * `startedAt`, matching `getSetsForSession`), reps loaded.
   *
   * The per-exercise query had no key until schema v7 put `exercise_id` on the
   * set row: before that, "show me my last ten bench sets" could only be
   * answered by walking sessions and hoping each held one exercise. Every
   * optional member narrows further and they COMPOSE (AND).
   *
   * Filters on `side`, never `slot`: a slot id names a position at a moment in
   * time and `slot.swap` reassigns it, so a per-side series keyed on slot flips
   * sign across a swap with nothing erroring.
   */
  getSetsForExercise(filter: ExerciseSetsFilter): Promise<StoredSet[]>;

  /**
   * The session id of the MOST RECENT set a user performed for one
   * exercise, or `null` if none exists (VMCP-01.72b S5). A narrow,
   * SQL-level `ORDER BY started_at DESC LIMIT 1` — deliberately its own
   * method rather than a `sort`/`limit` option on `getSetsForExercise`
   * (which stays ascending-only, matching `getSetsForSession`), and
   * deliberately NOT built on `getSetsForExercise` at all: that method
   * hydrates every rep of every matching set, which is the wrong shape for
   * "I only need the session id of the last one" — `resolveBasisSession`
   * used to pull a user's ENTIRE set history for an exercise, reps
   * included, just to read `.at(-1)?.sessionId`.
   *
   * `excludeSessionIds` and `startedBefore` (VW-642) keep the current work out
   * of "last time": once an open session logs a set it would otherwise be its
   * own most recent session. `startedBefore` is exclusive, on the set's start.
   */
  getMostRecentSessionIdForExercise(filter: {
    userId: string;
    exerciseId: string;
    lifter?: string;
    kind?: SessionKindFilter;
    excludeSessionIds?: readonly string[];
    startedBefore?: string;
  }): Promise<string | null>;

  /**
   * Every working set the OWNER did of one exercise in training, oldest first, as its load and
   * when it ended: no reps, because a caller reading a whole history of loads needs none
   * (VW-1207). `startedBefore` is exclusive, on the set's start.
   */
  listOwnerWorkingLoads(filter: {
    userId: string;
    exerciseId: string;
    startedBefore?: string;
    excludeSessionIds?: readonly string[];
  }): Promise<WorkingLoad[]>;

  /**
   * The OWNER's training sets, oldest first, each with its rep count and no rep rows (VW-1298).
   * For a reader of whole histories: the rows are most of what such a read costs.
   */
  listSetHeads(filter: SetHeadsFilter): Promise<SetHead[]>;

  // --- Self-reports (VMCP-06.12 / B41) ---

  /**
   * Persist one self-report row. `session.checkin` (and `session.end`'s
   * `checkin` block, which calls the same writer) is the first caller: one
   * row per answer, `kind: 'checkin'`, `questionCode` naming the answer.
   * Every write generates a fresh id, so there is no legitimate re-put path
   * the way there is for `putSession`/`putSet` — a plain `INSERT` is enough.
   */
  putSelfReport(r: StoredSelfReport): Promise<void>;

  /**
   * Every self-report row for a session, oldest-first, optionally narrowed
   * to one `kind` (`session.get` passes `'checkin'` to compose the read
   * side without pulling in other report kinds a later feature might add).
   */
  getSelfReportsForSession(sessionId: string, kind?: string): Promise<StoredSelfReport[]>;

  /**
   * Self-reports for one user across every session, oldest first, optionally
   * windowed by `recordedAt` (w3-91) and/or narrowed to one `kind` (VW-374,
   * same rationale as the `kind` filter on `getSelfReportsForSession`).
   * `report.weekly` needs this cross-session view; `getSelfReportsForSession`
   * above is scoped to one session and can't answer "everything this user
   * reported in the last 7 days".
   */
  getSelfReportsForUser(filter: {
    userId: string;
    from?: string;
    to?: string;
    kind?: string;
  }): Promise<StoredSelfReport[]>;

  // --- Idle reps (v7 schema) ---

  /**
   * Persist one rep performed outside any armed set.
   *
   * Called from the per-frame detection path, which is synchronous and runs at
   * telemetry rate: callers MUST NOT await this on the hot path, and a
   * rejection must be caught and logged rather than allowed to disturb live
   * telemetry. Idle-rep capture is additive — the channel events and the live
   * ring buffer behave identically whether or not this write succeeds.
   *
   * Same `INSERT OR REPLACE` prohibition as `putSession` / `putSet`: `idle_reps`
   * hangs off `users` (`ON DELETE CASCADE`) and `sessions` (`ON DELETE SET
   * NULL`), and a delete-then-insert is the wrong primitive for a table whose
   * whole purpose is not losing recorded work (#79). Upsert in place.
   */
  putIdleRep(rep: StoredIdleRep): Promise<void>;

  /**
   * List idle reps, oldest-first, filtered by session and/or `observedAt`
   * window. A `sessionId` filter matches only reps recorded inside that
   * session; reps observed with no session (a normal case — see
   * {@link StoredIdleRep.sessionId}) are reachable only through an unfiltered
   * or time-windowed query.
   */
  listIdleReps(filter: {
    sessionId?: string;
    from?: string;
    to?: string;
    limit?: number;
  }): Promise<StoredIdleRep[]>;

  // --- Isometric assessments (v6 schema) ---

  /**
   * Persist a completed isometric assessment together with every trial both
   * limbs contributed.
   *
   * Same `INSERT OR REPLACE` prohibition as `putSession` / `putSet`:
   * `isometric_measurements` is the FK parent of `isometric_trials` with
   * `ON DELETE CASCADE`, so a delete-then-insert on a re-put would take the
   * trials with it (#79). Upsert the parent in place.
   */
  putIsometricMeasurement(m: StoredIsometricMeasurement): Promise<void>;

  /** Look up an isometric measurement by id; `undefined` when no row matches. */
  getIsometricMeasurement(id: string): Promise<StoredIsometricMeasurement | undefined>;

  /**
   * Return every isometric measurement in which `deviceId` recorded trials,
   * most recent first. Keyed on the device id because that is the only stable
   * identity: `side` is resolved per-run and `slot` is a position, not a unit.
   * Each returned measurement carries all of its sides, not just the matched
   * one, so the caller can compute the asymmetry for that run.
   */
  getIsometricMeasurementsForDevice(
    deviceId: string,
    opts?: { limit?: number },
  ): Promise<StoredIsometricMeasurement[]>;

  /**
   * The most recent isometric measurements, newest first, regardless of which
   * units recorded them (VW-270).
   *
   * The direction-consistency series needs every past test, and
   * `getIsometricMeasurementsForDevice` cannot supply it: a run on the mock
   * adapter, or on a unit that dropped mid-assessment, stores no device id at
   * all, so keying the series on one device silently drops those runs and
   * shortens the history that the consistent/fluctuating call is made from.
   * `filter` narrows the series to one lifter's tests of one exercise (VW-280);
   * without it the scope is the whole database, which is what the device-id
   * series above cannot supply and what a diagnostic dump wants. Rows written
   * before v21 carry no lifter key, so a filtered read can never include them:
   * they are excluded and counted in `legacyUnkeyed` rather than folded in
   * under a guessed owner.
   */
  listRecentIsometricMeasurements(opts?: {
    limit?: number;
    filter?: IsometricHistoryFilter;
  }): Promise<IsometricMeasurementHistory>;

  // --- Block-periodization planning (v3 schema) ---

  /** Upsert a training program (top-level planning container). */
  putTrainingProgram(p: StoredTrainingProgram): Promise<void>;
  /** Look up a training program by id. */
  getTrainingProgram(id: string): Promise<StoredTrainingProgram | undefined>;
  /** List training programs; archived rows are excluded by default. */
  listTrainingPrograms(opts?: { includeArchived?: boolean }): Promise<StoredTrainingProgram[]>;

  /** Upsert a block (mesocycle) within a program. */
  putTrainingBlock(b: StoredTrainingBlock): Promise<void>;
  /**
   * Upsert a block and append one schedule row for it in ONE transaction (VW-474): a dated
   * block's length and its live row's length must never disagree (I6), even after a failure.
   */
  putTrainingBlockWithSchedule(
    b: StoredTrainingBlock,
    schedule: AppendBlockScheduleInput,
  ): Promise<StoredBlockSchedule>;
  /**
   * Look up a block by id. One of the three by-id getters that make the
   * planning tree walkable UPWARD (set → planned exercise → template → week →
   * block → program); without them the only way from a leaf back to its
   * ancestors is to enumerate every program and scan.
   */
  getTrainingBlock(id: string): Promise<StoredTrainingBlock | undefined>;
  /** Return every block in a program, ordered by `orderIndex` ascending. */
  getTrainingBlocksForProgram(programId: string): Promise<StoredTrainingBlock[]>;

  /** Upsert a week within a block. */
  putTrainingWeek(w: StoredTrainingWeek): Promise<void>;
  /**
   * Upsert a block, append its dating row when one is given, and insert every week of its scaffold,
   * in one transaction. Throws a `WEEKS_EXIST` error, writing nothing, when the block already has
   * any week, so a retried create cannot double the weeks or leave the block edited without them.
   */
  scaffoldTrainingWeeks(
    block: StoredTrainingBlock,
    weeks: readonly StoredTrainingWeek[],
    schedule?: AppendBlockScheduleInput,
  ): Promise<StoredBlockSchedule | null>;
  /**
   * Find or create a program's block by name and give it one week per label, in one
   * transaction (VW-586). `span` receives the names of the weeks the block already holds and
   * returns every label it should hold, in order; weeks are matched by name and re-ordered in
   * place, and `weeks_count` only ever rises. `schedule` sees the block and the labels and
   * returns the dating row to append, or null; a throw from it writes nothing at all.
   */
  ensureImportWeeks(
    input: ImportWeeksInput,
    schedule: (
      world: readonly ScheduledBlock[],
      block: StoredTrainingBlock,
      labels: readonly string[],
    ) => AppendBlockScheduleInput | null,
  ): Promise<ImportWeeksResult>;
  /** Look up a week by id; `undefined` when no row matches. */
  getTrainingWeek(id: string): Promise<StoredTrainingWeek | undefined>;
  /** Return every week in a block, ordered by `orderIndex` ascending. */
  getTrainingWeeksForBlock(blockId: string): Promise<StoredTrainingWeek[]>;

  /** Upsert a workout template within a week. */
  putWorkoutTemplate(t: StoredWorkoutTemplate): Promise<void>;
  /** Look up a workout template by id. */
  getWorkoutTemplate(id: string): Promise<StoredWorkoutTemplate | undefined>;
  /** Return every template in a week, ordered by `orderIndex` ascending. */
  getWorkoutTemplatesForWeek(weekId: string): Promise<StoredWorkoutTemplate[]>;

  /** Upsert a planned exercise within a workout template. */
  putPlannedExercise(e: StoredPlannedExercise): Promise<void>;
  /** Look up a planned exercise by id; `undefined` when no row matches. */
  getPlannedExercise(id: string): Promise<StoredPlannedExercise | undefined>;
  /** Return every planned exercise in a template, ordered by `orderIndex` ascending. */
  getPlannedExercisesForTemplate(templateId: string): Promise<StoredPlannedExercise[]>;
  /**
   * Read a planned exercise, run the synchronous `apply` over it and write what it returns, all
   * under one write lock, so two patches to one row each see the other's result. A throw from
   * `apply` rolls back and reaches the caller unchanged. `undefined` when no row matches.
   */
  patchPlannedExercise(
    id: string,
    apply: (live: StoredPlannedExercise) => StoredPlannedExercise,
  ): Promise<StoredPlannedExercise | undefined>;

  /** Fetch a planning row by its authoring key, or `undefined` when nothing carries it. */
  getWorkoutTemplateByExternalId(externalId: string): Promise<StoredWorkoutTemplate | undefined>;

  getPlannedExerciseByExternalId(externalId: string): Promise<StoredPlannedExercise | undefined>;

  /**
   * Upsert a batch of externally-authored templates and their exercises in ONE
   * transaction, keyed by `externalId`. All-or-nothing: a partially-written
   * plan tree is worse than no plan tree, because the model would read it as
   * the coach's complete prescription.
   */
  importPlanTree(templates: readonly PlanImportTemplate[]): Promise<PlanImportResult>;
  /**
   * Remove one planned exercise. Resolves `true` when a row was removed and
   * `false` when no row matched, so a caller can 404 rather than report a
   * delete that deleted nothing.
   *
   * `program_assignments.planned_exercise_id` is `ON DELETE SET NULL`, so the
   * record of what was actually trained survives the plan row being pulled —
   * unplanning a lift never rewrites a past session (VW-121).
   */
  deletePlannedExercise(id: string): Promise<boolean>;

  /** Upsert a session-to-plan link. */
  putProgramAssignment(a: StoredProgramAssignment): Promise<void>;
  /**
   * Link a session to a workout or a planned lift once (VW-536). When the session already has
   * a link for that template (or planned exercise), returns it with `created: false` and writes
   * nothing; the check and the insert are one transaction, so two callers cannot both write.
   */
  putProgramAssignmentIfAbsent(
    a: StoredProgramAssignment,
  ): Promise<{ assignment: StoredProgramAssignment; created: boolean }>;
  /**
   * Remove these links, unless one of their sessions has a stored set, or the owner has any set
   * started at or after `since`: then nothing is removed and this resolves `false`. The check and
   * the removal are one transaction, made before the call returns (VW-1174).
   */
  removeUnusedAssignments(ids: readonly string[], since: string): Promise<boolean>;
  /** Take one link back. The session and the workout stay. */
  deleteProgramAssignment(id: string): Promise<void>;
  /** Return every assignment that links to a given session. */
  getAssignmentsForSession(sessionId: string): Promise<StoredProgramAssignment[]>;
  /**
   * Return every assignment that points at a given workout template (across
   * any session). Used by `plan.next_workout` to detect which templates have
   * already been completed in a program walk.
   */
  getAssignmentsForTemplate(templateId: string): Promise<StoredProgramAssignment[]>;

  // --- Guided loads that may still run on a unit (VW-1201) ---

  /** Mark the unit, or renew its mark. Both writes here happen before the call returns. */
  putGuidedLoadMark(deviceId: string, at: string): Promise<void>;
  removeGuidedLoadMark(deviceId: string): Promise<void>;
  listGuidedLoadMarks(): Promise<{ deviceId: string; at: string }[]>;

  // --- The load each unit was last seen with (VW-1281) ---

  /** One row a unit, replaced each time. Both writes here happen before the call returns. */
  putLoadRecord(record: StoredLoadRecord): Promise<void>;
  removeLoadRecord(deviceId: string): Promise<void>;
  /** A row whose detail cannot be read keeps its place, with no weight. */
  listLoadRecords(): Promise<StoredLoadRecord[]>;

  // --- Training profile (I4 / VW-96 Wave 3) ---

  /** Upsert a user's self-reported training background. */
  putTrainingProfile(p: StoredTrainingProfile): Promise<void>;
  /** Look up a user's training background; `undefined` when no row exists. */
  getTrainingProfile(userId: string): Promise<StoredTrainingProfile | undefined>;

  // --- Accountability protocol state (VW-286) ---

  /** Upsert the coach's protocol position for one user. */
  putAccountabilityState(s: AccountabilityState): Promise<void>;
  /**
   * Look up the protocol position; `undefined` when the user has never been
   * through the protocol, which is NOT the same as having come out `planned`.
   */
  getAccountabilityState(userId: string): Promise<AccountabilityState | undefined>;

  // --- Observed diet phase (VW-149 / VW-150) ---

  /**
   * Declare the observed phase running from `startedAt`, and leave the user's
   * timeline with EXACTLY ONE range covering any given instant.
   *
   * Atomic, because a partial application is a timeline that lies. In one
   * transaction it truncates the range that was open across `startedAt` to end
   * there, drops any range that started at or after `startedAt` (the new open
   * range covers all of it, and two covering ranges is the state this method
   * exists to make impossible), and inserts the new one.
   *
   * `startedAt` in the past is the RETROACTIVE CORRECTION path the
   * `diet_phases` DDL comment calls for, not an error. It rewrites the
   * timeline from that instant forward.
   *
   * Writes nothing to `training_weeks.phase_type`: that is the PRESCRIBED
   * phase and a different claim entirely.
   */
  declareDietPhase(input: DeclareDietPhaseInput): Promise<StoredDietPhase>;

  /**
   * Append one complete schedule snapshot for a block (VW-473). The store assigns `seq` as
   * the block's next number, so the history is gap-free, and refuses a `startsOn` that is not
   * a Monday. There is deliberately no update or delete: the table is append-only.
   */
  appendBlockSchedule(input: AppendBlockScheduleInput): Promise<StoredBlockSchedule>;

  /**
   * Append several schedule rows in ONE transaction: all land or none do. A cascaded move
   * writes one row per block, and a half-applied cascade would leave blocks overlapping.
   */
  appendBlockSchedules(inputs: readonly AppendBlockScheduleInput[]): Promise<StoredBlockSchedule[]>;

  /**
   * Read every block with its live row, derive the next rows from that view and write them, in
   * ONE transaction (VW-536): a row derived from a live row another writer has already replaced
   * would drop that writer's change while the history showed both. `derive` is synchronous; a
   * throw from it writes nothing and reaches the caller unchanged.
   */
  deriveBlockSchedules<T>(
    derive: (world: readonly ScheduledBlock[]) => DerivedBlockSchedules<T>,
  ): Promise<{ rows: StoredBlockSchedule[]; result: T }>;

  /** The block's live schedule row (highest `seq`), or `undefined` for an undated block. */
  getLiveBlockSchedule(blockId: string): Promise<StoredBlockSchedule | undefined>;

  /** One live row per block that has any schedule, `cleared` rows included. */
  listLiveBlockSchedules(): Promise<StoredBlockSchedule[]>;

  /** Every schedule row of one block, oldest `seq` first. */
  listBlockScheduleHistory(blockId: string): Promise<StoredBlockSchedule[]>;

  /**
   * Record one week's commitment (VW-505). Append-only per revision: a week already committed
   * to gains a row at the next `revision` and keeps the superseded one, and a declaration
   * identical to that week's latest revision writes nothing at all. Every revision row of a
   * week carries the same re-derived `effectiveTo`, so a correction filed for an earlier week
   * leaves the timeline sound.
   */
  declareCommitment(input: DeclareCommitmentInput): Promise<DeclaredCommitment>;

  /**
   * The commitment standing over `weekOf`: the latest revision of the greatest committed week
   * at or before it, or `undefined` when nothing has been committed to by then.
   */
  getCommitmentForWeek(userId: string, weekOf: string): Promise<StoredCommitment | undefined>;

  /**
   * Replace the user's whole milestone list in one transaction (VW-1010): the caller sends
   * every milestone still wanted, so one dropped from the list is gone. Every row gets
   * `declaredAt`.
   */
  replaceWeightMilestones(
    userId: string,
    milestones: readonly NewWeightMilestone[],
    declaredAt: string,
  ): Promise<StoredWeightMilestone[]>;

  /** The user's milestones, earliest start first. */
  listWeightMilestones(userId: string): Promise<StoredWeightMilestone[]>;

  /** Every declared range for a user, oldest-first. */
  listDietPhases(userId: string): Promise<StoredDietPhase[]>;

  /**
   * The single range covering every instant in `[from, to]`, or `undefined`
   * when none does. A window straddling two phases has NO covering range and
   * gets `undefined` — "half fat-loss" is not a phase. Pass `from === to` for
   * a point lookup.
   */
  getDietPhaseCovering(
    userId: string,
    from: string,
    to: string,
  ): Promise<StoredDietPhase | undefined>;

  /**
   * The observed phase for one session, or `undefined` when none is known.
   *
   * THE TABLE WINS. A range covering the session's `startedAt` answers this
   * even when `sessions.diet_phase` disagrees, because the table is the
   * retroactively-correctable source of truth and the column is a stamp taken
   * at write. The column is the fallback for a session whose covering range no
   * longer exists.
   *
   * A guest lifter's session (VW-169) always answers `undefined`: the owner's
   * declared phase is a claim about the OWNER's eating, and stamping it on
   * somebody else's set would fabricate data about a person who never
   * declared anything.
   */
  getSessionDietPhase(sessionId: string): Promise<string | undefined>;

  // --- Rigs (VW-1107) ---

  /**
   * Insert a rig, or update the one with this id. An update restates every set on that rig,
   * because sets hold only the rig's id.
   */
  putRig(rig: StoredRig): Promise<void>;

  /** One rig, or `undefined`. */
  getRig(id: string): Promise<StoredRig | undefined>;

  /** A user's rigs, oldest first. */
  listRigs(userId: string): Promise<StoredRig[]>;

  // --- Exercise chapters (VW-361) ---

  /**
   * Declare a new chapter for one exercise. INSERT ONLY: a declaration is a
   * fact about a moment, and a second one is a second row, so a correction is
   * made by retiring the wrong row and declaring again rather than by
   * overwriting. Nothing is deleted, hidden or recomputed.
   */
  markExerciseChapter(input: MarkExerciseChapterInput): Promise<StoredExerciseChapter>;

  /**
   * Undo a declaration. The row stays for the audit trail and stops counting
   * the instant `retiredAt` is set, so the exercise's full history becomes
   * comparable again. `undefined` when no such chapter exists.
   */
  retireExerciseChapter(id: string, retiredAt: string): Promise<StoredExerciseChapter | undefined>;

  /** A user's chapters, newest-first. Retired rows are included. */
  listExerciseChapters(userId: string, exerciseId?: string): Promise<StoredExerciseChapter[]>;

  /**
   * The latest non-retired `startedAt` for one exercise, or `null` when the
   * lifter has declared none. This is the one read every clamp goes through:
   * `from = max(windowStart, chapterStartedAt)`.
   */
  chapterStartedAt(userId: string, exerciseId: string): Promise<string | null>;

  // --- Body metrics (VW-327) ---

  /**
   * Upsert a bodyweight reading on `(userId, measuredAt)` — a second reading
   * logged for the same instant corrects the first rather than duplicating
   * it. `ON CONFLICT DO UPDATE`, never `INSERT OR REPLACE` (see `putSet`
   * #79). Returns the row as it now stands, which carries the ORIGINAL `id`
   * across a correcting call.
   */
  putBodyMetric(input: PutBodyMetricInput): Promise<StoredBodyMetric>;

  /** A user's bodyweight readings, newest-first. */
  listBodyMetrics(userId: string, filter?: ListBodyMetricsFilter): Promise<StoredBodyMetric[]>;

  // --- Advisory decisions (VW-350) ---

  /**
   * Record an advisory and, when the lifter has answered it, their answer.
   * Insert-only on a fresh `id`: an advisory that fired is a fact about a
   * moment, so a later answer is written as a second call carrying the same
   * `id` rather than as a new row (`ON CONFLICT DO UPDATE`).
   */
  putAdvisoryDecision(input: PutAdvisoryDecisionInput): Promise<StoredAdvisoryDecision>;

  /** A user's advisory decisions, newest first, narrowed by `filter`. */
  listAdvisoryDecisions(
    userId: string,
    filter?: ListAdvisoryDecisionsFilter,
  ): Promise<StoredAdvisoryDecision[]>;

  /**
   * Record `answer` only if the advisory is still unanswered, and then retire
   * `retire`'s target in the same transaction. `undefined` means another answer
   * got there first (or no such row): nothing was written, the target included.
   */
  answerAdvisoryIfOpen(
    decisionId: string,
    answer: AdvisoryAnswer,
    retire?: AdvisoryAnswerRetire,
  ): Promise<StoredAdvisoryDecision | undefined>;

  /**
   * Read the user's live decisions under `code`, derive what to write from them and write it,
   * in ONE transaction (VW-588): the goal target first, then the decision, so a dedupe or an
   * answer checked against the live rows holds at the write. `derive` is synchronous. With
   * `whileTargetLive`, nothing is derived or written once that target or its priority is
   * retired, and the call returns `undefined`.
   */
  putAdvisoryDerived<T>(
    userId: string,
    code: string,
    derive: (live: readonly StoredAdvisoryDecision[]) => AdvisoryDerivation<T>,
    options?: { whileTargetLive?: string },
  ): Promise<AdvisoryDerived<T> | undefined>;

  // --- UI action audit (VW-502) ---

  /**
   * Take ownership of one action id, or report who already holds it.
   *
   * This is the whole idempotency mechanism: the insert races on the primary
   * key, so exactly one caller is told `claimed` and every other is told
   * `taken` with the existing row. A `taken` caller never runs the handler.
   */
  claimUiAction(input: ClaimUiActionInput): Promise<ClaimUiActionOutcome>;

  /**
   * Record what a claimed action produced. The only legal write to an existing
   * row, and only from `pending`: a database trigger refuses every other
   * update and every delete, so the audit trail cannot be edited after the
   * fact.
   */
  completeUiAction(input: CompleteUiActionInput): Promise<StoredUiAction>;

  /** One action by its id, or `undefined`. The replay read. */
  getUiAction(actionId: string): Promise<StoredUiAction | undefined>;

  /**
   * Actions newest first. `flowId` narrows to one flow, which is what lets a
   * flow's history be rebuilt from this table alone; `status` narrows to the
   * `pending` rows a crashed run left behind; `deviceId` narrows to one display,
   * which is what makes two walls tellable apart (VW-521).
   */
  listUiActions(filter?: {
    flowId?: string;
    deviceId?: string;
    status?: UiActionStatus;
    limit?: number;
  }): Promise<StoredUiAction[]>;

  /**
   * The activity feed's read: newest first by `(createdAt, actionId)`, filtered, and paged
   * by `after` (the last row of the previous page). Default limit 50.
   */
  listActivity(filter?: ListActivityFilter): Promise<StoredUiAction[]>;

  // --- Priorities and goal targets (VW-349) ---

  /**
   * Upsert a declared priority on its `id` — `ON CONFLICT DO UPDATE`, never
   * `INSERT OR REPLACE`, because `priorities` is an FK parent and a REPLACE is
   * a DELETE, which would cascade every target off a row the caller only meant
   * to edit. `userId` is identity and is never updated.
   */
  putPriority(priority: StoredPriority): Promise<StoredPriority>;

  /**
   * Read the user's live priorities, derive the rows to write from them and upsert those rows,
   * in ONE transaction (VW-536): a re-declaration folds into the row it names, and a rule
   * checked against the live list holds only if nothing is written between the read and the
   * write. `derive` is synchronous; a throw from it writes nothing and reaches the caller.
   */
  putPrioritiesDerived(
    userId: string,
    derive: (live: readonly StoredPriority[]) => readonly StoredPriority[],
  ): Promise<StoredPriority[]>;

  /** A user's declared priorities, newest declaration first. */
  listPriorities(userId: string, options?: ListPrioritiesOptions): Promise<StoredPriority[]>;

  /**
   * Retire a priority and, in the same transaction, every target still live
   * under it — marked `retiredAt` with outcome `'abandoned'`.
   *
   * CASCADE ON RETIRE MEANS MARKED, NOT DELETED. A target the lifter worked
   * toward for five weeks is a fact about what was attempted; deleting it
   * would make the history read as though the goal was never set. `'abandoned'`
   * is the honest outcome for a target whose priority went away, and is
   * distinct from `'missed'`, which claims the lifter tried and fell short.
   *
   * Idempotent: an already-retired priority keeps its original `retiredAt`,
   * and so does an already-retired target. Returns `undefined` when no such
   * priority exists. `outcome` replaces `'abandoned'` on the targets this call retires.
   */
  retirePriority(
    id: string,
    retiredAt: string,
    outcome?: StoredGoalTargetOutcome,
  ): Promise<StoredPriority | undefined>;

  /**
   * Upsert a derived target on its `id`, `ON CONFLICT DO UPDATE`.
   *
   * REFUSES TO MOVE AN ACCEPTED TARGET: when the stored row already carries an
   * `acceptedBy`, a call that changes `committedValue` or `stretchValue` throws
   * with `code: 'GOAL_TARGET_FIXED'` rather than writing. That is the human
   * decision of 2026-09-13 — a target the lifter agreed to is the thing being
   * judged, so a coach that could quietly lower it would make every "met"
   * meaningless. The exits are retirement with an outcome, or
   * {@link SessionStore.setGoalTargetNewChapter}.
   */
  putGoalTarget(target: StoredGoalTarget): Promise<StoredGoalTarget>;

  /** Targets of one priority, or of every priority a user declared; newest derivation first. */
  listGoalTargets(
    selector: GoalTargetSelector,
    options?: ListGoalTargetsOptions,
  ): Promise<StoredGoalTarget[]>;

  /**
   * Retire one target with the outcome it ended on. Idempotent — an
   * already-retired target keeps its original `retiredAt` and `outcome`.
   * Returns `undefined` when no such target exists.
   */
  retireGoalTarget(
    id: string,
    outcome: StoredGoalTargetOutcome,
    retiredAt: string,
  ): Promise<StoredGoalTarget | undefined>;

  /**
   * Stamp a target's `newChapterAt` — a technique reform (the lifter's squat
   * depth changed) that makes the stored `startValue` a measurement of a
   * different movement. The target stays live and its numbers stay fixed; the
   * stamp tells the read model where the comparable series restarts. Returns
   * `undefined` when no such target exists.
   */
  setGoalTargetNewChapter(id: string, at: string): Promise<StoredGoalTarget | undefined>;

  // --- Atomic goal target writes (VW-589) ---

  /**
   * Accept a proposal only if it is still the one read: unaccepted, unretired and carrying
   * `expected.derivedAt`, else throw `GOAL_TARGET_CHANGED`. `claim` answers its offer in the
   * same transaction, so a lost claim or a changed target writes nothing, the answer included.
   */
  acceptGoalTarget(
    targetId: string,
    acceptance: GoalTargetAcceptance,
    expected: { derivedAt: string },
    claim?: GoalTargetOfferClaim,
  ): Promise<GoalTargetAcceptOutcome>;

  /**
   * Read every target of a live priority, derive the rows to write from them and upsert those
   * rows, in ONE transaction. Throws `PRIORITY_RETIRED` (or `NOT_FOUND`) before deriving, and
   * `GOAL_TARGET_CHANGED` when a derived row names an accepted or retired target. `derive` is
   * synchronous; a throw from it writes nothing.
   */
  putGoalTargetsDerived(
    priorityId: string,
    derive: (live: readonly StoredGoalTarget[]) => readonly StoredGoalTarget[],
  ): Promise<StoredGoalTarget[]>;

  /**
   * Insert `chapter` and stamp the target's `newChapterAt` with the latest live chapter's
   * `startedAt` for that exercise (a backdated chapter does not move it back), in one
   * transaction. `undefined`, with nothing written, when no such target exists.
   */
  startGoalChapter(
    targetId: string,
    chapter: MarkExerciseChapterInput,
  ): Promise<{ target: StoredGoalTarget; chapter: StoredExerciseChapter } | undefined>;

  // --- Exercise baselines (I5 / B56, VW-116) ---

  /**
   * Read the persisted baseline STATE for one key; `undefined` when the key
   * has never been recalculated. Never returns baseline values — those are
   * derived from stored reps by the analytics layer, on demand.
   *
   * `key.setupId`, when present, must name a setup row that exists — the ids
   * are generated by the ROM clustering (VW-119), so a caller inventing one is
   * working from a wrong mental model and would silently get a row that means
   * something else. Absent ⇒ the pooled, setup-agnostic baseline.
   */
  getBaseline(key: BaselineKey): Promise<StoredExerciseBaseline | undefined>;

  /**
   * Recompute the baseline state for one key from stored reps and failure
   * anchors, then upsert it (`ON CONFLICT DO UPDATE`, never `INSERT OR
   * REPLACE` — see `putSession`).
   *
   * Idempotent and cheap enough to run on every set close: it reads, derives,
   * and writes one row. The returned row is the freshly-written one.
   */
  recalcBaseline(key: BaselineKey): Promise<StoredExerciseBaseline>;

  /**
   * Which pool of failure anchors a recalculation of this key would read, and
   * whether a setup-keyed call fell back to the exercise's pooled anchors
   * (VW-204).
   *
   * Reported rather than inferable: an anchor from a different bench angle is
   * exactly the comparison the ROM clustering exists to prevent, so a caller
   * holding a setup-keyed baseline has to be able to tell whether the
   * confidence behind it came from that setup or from everything.
   */
  describeAnchorSelection(key: BaselineKey): Promise<AnchorSelectionReport>;

  // --- Failure anchors (B59 / VW-174) ---

  /**
   * Upsert one anchor row, keyed on `(setId, filterVersion)`: re-evaluating a
   * set under the SAME filter version rewrites its verdict in place, while a
   * new filter version adds a row beside the old one so a threshold change is
   * re-scorable against history rather than destructive of it.
   *
   * `ON CONFLICT DO UPDATE`, never `INSERT OR REPLACE` — see `putSession`.
   */
  putFailureAnchor(anchor: StoredFailureAnchor): Promise<void>;

  /**
   * Run the harvest filter over one closed set and persist the verdict when
   * the set was a candidate. Returns the verdict either way; `'not_candidate'`
   * writes nothing.
   *
   * Retrospective by construction: it reads reps that were recorded anyway and
   * never asks for a set to be taken anywhere.
   *
   * `reportedRir` stores the lifter's own reps in reserve with the verdict (VW-499),
   * replacing an earlier report. Left out, a stored report is kept. A set with a report is
   * written even when it is `'not_candidate'`.
   */
  harvestFailureAnchor(set: StoredSet, reportedRir?: number): Promise<FailureVerdict>;

  /**
   * The reps in reserve reported on a device set (VW-499), or undefined with no report.
   * An exact count is on the set's anchor row, where the RIR-velocity fit reads it.
   * "4 or more" is a `self_reports` row of kind {@link RIR_REPORT_KIND}, where it does not.
   */
  getReportedRir(setId: string): Promise<ReportedRir | undefined>;

  /** {@link getReportedRir} for many sets in one read. A set with no report has no entry. */
  getReportedRirs(setIds: readonly string[]): Promise<Map<string, ReportedRir>>;

  /** Replace the report on a set, or remove it with `null`. A harvested failure verdict stays. */
  putReportedRir(set: StoredSet, rir: ReportedRir | null): Promise<void>;

  /**
   * Re-run the harvest filter over every working set for one key. Idempotent
   * at a fixed filter version, so back-filling an existing corpus is safe to
   * repeat.
   */
  reharvestExercise(key: BaselineKey): Promise<FailureHarvestCounts>;

  /** The stored RIR-velocity fit for one lifter and exercise, if one exists. */
  getRirVelocityModel(
    userId: string,
    exerciseId: string,
  ): Promise<StoredRirVelocityModel | undefined>;

  /**
   * Re-fit one lifter's RIR-velocity curve for one exercise from their own
   * stored sets, persisting the result.
   *
   * A fit that does not clear its minimums DELETES any stored row rather than
   * leaving the previous one in place: the corpus it was fitted over is the
   * corpus that just failed to qualify, so keeping the old curve would answer
   * with a model the current rules say cannot be built.
   */
  refitRirVelocityModel(userId: string, exerciseId: string): Promise<RirVelocityFit>;

  /**
   * Re-fit every stored curve stamped with an older model version, once each.
   * Run at start, so a rule change reaches curves fitted under the old rule
   * (VW-538). Idempotent: a refitted curve carries the current version, and a
   * curve that no longer qualifies is deleted by the rule above.
   */
  refitStaleRirVelocityModels(): Promise<RirVelocityRefitCounts>;

  /**
   * Run `fn` as one caller-owned transaction (VW-512, VW-1301). `fn` gets `tx`, this same store
   * allowed inside, and must use nothing else: its writes commit when `fn` resolves and roll back
   * when it throws. Callers queue first-in first-out, one open transaction at a time.
   *
   * While one is open, every call on another store object throws `STORE_TRANSACTION_BUSY`, reads
   * too. `tx.transaction` is a savepoint with a `tx` of its own, and the outer `tx` is refused
   * until it ends. A second one opened beside it throws `STORE_TRANSACTION_OVERLAP`, and a `tx`
   * used after its transaction throws `STORE_TRANSACTION_OVER`.
   *
   * `fn` should await only the store: a transaction that spans an event-loop turn logs a warning,
   * and one still open after `TRANSACTION_STALL_WARN_MS` logs another.
   *
   * At that limit every caller still queued is refused with `STORE_TRANSACTION_BUSY`, and so is
   * each new one until the transaction ends. Without that, an `fn` that awaits `transaction` on the
   * outer store would wait for ever behind itself.
   */
  transaction<T>(fn: (tx: SessionStore) => Promise<T>): Promise<T>;

  /** Release the underlying database handle. Idempotent. */
  close(): Promise<void>;
}
