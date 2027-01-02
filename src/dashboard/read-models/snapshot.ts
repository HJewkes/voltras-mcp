// Snapshot read-model: the pure derivation behind `GET /api/snapshot`.
//
// This module owns the *shaping* of already-gathered device/session state into
// the snapshot payload the dashboard consumes. It is deliberately framework-
// free and I/O-free: it never touches `node:http`, the BLE SDK, the store, or
// the live-state map. `server.ts` gathers the plain state (iterating slots,
// looking up the exercise catalog) and hands it here; this module decides the
// output shape. Keeping it pure makes the snapshot contract unit-testable
// without standing up an HTTP server (see `read-models/architecture` §3).
//
// Confidentiality boundary (NF-07): every value shaped here is plain fitness
// (weights, mode strings, muscle names). No protocol bytes, frame buffers, or
// command codes cross this seam — the caller only ever passes already-typed
// session/device/exercise state.

import type {
  DeviceSnapshot,
  ActiveSession,
  ActiveSet,
  CompletedSetRecord,
} from '../../state/live-state.js';
import type { SetEffort } from '@voltras/workout-analytics';

import type { Freshness } from '../../control/freshness.js';
import type { NextExercise } from '../../control/next-exercise.js';
import type { RestNext } from '../../control/rest-next.js';
import type { UnfinishedWorkout } from '../../control/continue-workout.js';
import type { WorkoutOffer } from '../../control/start-workout.js';
import type { OfferedLoad } from '../../control/offered-load.js';
import { effortForSet } from '../../analytics/effort-for-set.js';
import { log } from '../../logger.js';
import { describeBarCount } from '../../state/bar-count.js';
import type { ConnectProgress } from '../../state/connect-progress.js';
import { headlineRepCount } from '../../state/device-rep-count.js';
import type { ReportedRir } from '../../schemas/set.js';
import type { RememberedLoad } from '../../state/load-record.js';
import type { LoadState } from '../../state/load-state.js';
import type { ReplayRecord } from '../../state/replay-record.js';
import type { AdjustedRest } from '../../state/rest-adjustment.js';
import { exerciseFatigueStop, type FatigueStop } from '../../state/velocity-loss-intent.js';
import type { DashboardControlLevel } from '../../config.js';
import type { RigMethod, SetupCard, StoredRig, UnitCoupling } from '../../store/types.js';
import type { SessionPaceView } from './session-pace.js';

/**
 * A set as the snapshot sends it: the live set plus its resolved effort (VW-543). `null`
 * only when the resolver failed on it, or in a replay (see {@link replayedOpenSet}).
 * Nothing in the SPA reads `effort` yet.
 */
export type SnapshotSet = ActiveSet & { effort: SetEffort | null; repCount?: number };

/**
 * A finished set as the snapshot sends it, with its effort resolved at its close snapshot
 * and its headline rep count on the set (VW-1084).
 */
export type SnapshotCompletedSet = Omit<CompletedSetRecord, 'set' | 'barCount'> & {
  set: ActiveSet & { repCount?: number };
  effort: SetEffort | null;
  /**
   * On one unit of a bar the two units share, when the units disagree (VW-1102):
   * `units 8/9, counted 8 (left unit 8, right unit 9)`. The set's `repCount` is the bar's.
   */
  barNote?: string;
  /** `rigid` on one unit of a bar two units share (VW-1105); absent otherwise. */
  coupling?: 'rigid';
};

/**
 * Attach the resolved effort to a set, read against `device`, and the count the lifter
 * sees when the caller knows it (VW-1084): the unit's count, not the length of `reps`.
 */
export function withEffort(set: ActiveSet, device: DeviceSnapshot, repCount?: number): SnapshotSet {
  const counted = repCount === undefined ? {} : { repCount };
  try {
    return { ...set, ...counted, effort: effortForSet(set, device) };
  } catch (err) {
    log.warn('snapshot: effort could not be resolved for a set', err);
    return { ...set, ...counted, effort: null };
  }
}

/**
 * Attach the resolved effort and the headline rep count to a finished set. One unit of a
 * bar takes the bar's one count (VW-1102), with the units' note when they disagree.
 */
export function recordWithEffort(record: CompletedSetRecord): SnapshotCompletedSet {
  const { barCount, ...rest } = record;
  return {
    ...rest,
    set: { ...record.set, repCount: barCount?.count ?? headlineRepCount(record.set) },
    effort: withEffort(record.set, record.device).effort,
    ...(barCount?.unitsDisagree === true ? { barNote: describeBarCount(barCount) } : {}),
    ...(barCount !== undefined ? { coupling: 'rigid' as const } : {}),
  };
}

/**
 * An open set in a replay (VW-1060). Its settings and training mode are unknown, and the
 * effort resolver and the headline count would each fill them with a default.
 */
export function replayedOpenSet(set: ActiveSet): SnapshotSet {
  return { ...set, effort: null };
}

/** A finished set in a replay: with no stored effort context, its effort would be a default. */
export function replayedRecord(record: CompletedSetRecord): SnapshotCompletedSet {
  const shown = recordWithEffort(record);
  return record.set.effortContext === undefined ? { ...shown, effort: null } : shown;
}

/**
 * Snapshot fields a replay cannot answer, by their path in {@link SnapshotResponse}. Each one
 * rests on the session's exercise, the plan as it reads now, or this machine's clock.
 */
export const REPLAY_UNKNOWN_FIELDS = [
  'activeExercise',
  'expectedSetupCard',
  'sessionPace',
  'fatigueStop',
  'rest',
  'unitCoupling',
  'barRig',
  'nextExercise',
  'restNext',
  'workoutOffer',
  'unfinishedWorkout',
  'offeredLoad',
  'sets.active.effort',
  'sets.active.repCount',
] as const satisfies readonly (keyof SnapshotResponse | `sets.active.${keyof SnapshotSet}`)[];

/** What a replayed snapshot does not know, so no reader takes a default for a fact. */
export interface SnapshotReplay extends ReplayRecord {
  /** Fields of the snapshot itself. Each slot's own list names the live state's. */
  unknown: typeof REPLAY_UNKNOWN_FIELDS;
}

/** One slot's device snapshot, tagged with its slot id. */
export interface DeviceEntry {
  slotId: string;
  device: DeviceSnapshot;
  /**
   * This slot's OWN active + completed sets (VW-71). The top-level `sets` reports
   * only the primary (first) slot's sets — a single-session convenience; this
   * per-slot field is what a bilateral (dual-Voltra) view reads so each limb
   * reflects its own device rather than the primary's. Optional so a slot with no
   * set state (and pre-VW-71 callers/test fakes) simply omit it — a consumer then
   * shows an awaiting state for that side rather than a fabricated one.
   */
  sets?: { active: SnapshotSet | null; completed: SnapshotCompletedSet[] };
  /**
   * When a load was last set on this unit and read back, on this connection, in this server's epoch
   * ms (VW-1143). Only at `VMCP_DASHBOARD_CONTROL=load`.
   */
  loadConfirmedAt?: number;
  /**
   * Whether the cable is loaded, apart from the weight the unit is set to (VW-1143). `unknown` may
   * be loaded. Absent in a replay.
   */
  loadState?: LoadState;
}

/**
 * The active session's target muscle groups (primary + secondary), joined from
 * the exercise catalog for the dashboard BodyMap. Plain fitness metadata —
 * never protocol data.
 */
export interface ActiveExerciseMuscles {
  primaryMuscles: string[];
  secondaryMuscles: string[];
}

/** The set a rest follows, as the effort question reads it (VW-499). */
export interface RestEffort {
  /** What the lifter already reported, or null before they answer. */
  reported: ReportedRir | null;
}

/** The running rest, with the question about the set before it. */
export interface SnapshotRest extends AdjustedRest {
  /** Null when that set takes no report: a warm-up, or one with no exercise. */
  effort: RestEffort | null;
}

/** The `/api/snapshot` response body. */
export interface SnapshotResponse {
  session: ActiveSession | null;
  devices: DeviceEntry[];
  /**
   * `active` is the in-progress set (null between sets); `completed` is the
   * current session's finished sets, oldest-first (VW-70). Exposing `completed`
   * makes the rail / rest recap / session totals durable — a consumer no longer
   * has to have watched the live active→null transition to see a finished set.
   */
  sets: { active: SnapshotSet | null; completed: SnapshotCompletedSet[] };
  activeExercise: ActiveExerciseMuscles | null;
  /**
   * The active exercise's reference setup card (VW-275) — the most recently
   * confirmed card for this exercise, or a digest-seeded landmark default when
   * none has been confirmed. Null with no active session/exercise, same as
   * {@link activeExercise}.
   */
  expectedSetupCard: SetupCard | null;
  /**
   * The session's pace against its attached plan (VW-290) — planned vs elapsed
   * minutes, planned sets left, and the projected end. Null whenever the caller
   * resolved no pace: no session, or no plan attached to estimate from. The rail
   * footer renders only when this is present, never from a fabricated budget.
   */
  sessionPace: SessionPaceView | null;
  /**
   * The velocity-loss % at which a set of the active exercise reads as "stop" when the set
   * pinned no threshold of its own (VW-440): the plan's intent, else the named default.
   */
  fatigueStop: FatigueStop;
  /**
   * The rest to count down after the last set (VW-441), from the same resolver
   * `timer.start` uses, with its provenance, and the lifter's +30 s and skip taps on top
   * (VW-1128): `seconds` is the adjusted total. Null with no session open.
   */
  rest: SnapshotRest | null;
  /**
   * How the active exercise's two units are joined (VW-1105): the card's stated coupling,
   * else `rigid` for a catalog bar lift. `rigid` with two units bound draws one lane, one
   * count and one load on the wall. Null with no active exercise or nothing stated.
   */
  unitCoupling: UnitCoupling | null;
  /**
   * The rig a shared bar names (VW-1112): its weight, how sure, and how it was found, for the
   * load on the bar. Null off a bar, or on a bar that names no rig; a rig nobody weighed has no
   * `movingMassLbs`. The wall never shows a bar number without one.
   */
  barRig: SnapshotBarRig | null;
  /**
   * What this snapshot was read from and when (VW-1143). A screen sends it back untouched
   * with a command. Null in a replay, or with no dashboard control wired.
   */
  freshness: Freshness | null;
  /**
   * The lift "Next exercise" would move to (VW-1162), from the function the command itself uses.
   * Null when the command would refuse, in a replay, or with no dashboard control wired.
   */
  nextExercise: NextExercise | null;
  /**
   * The planned set this rest leads into, and whether to move on to it (VW-1273). Null when that
   * is not certain, while a set is open, in a replay, or with no dashboard control wired.
   */
  restNext: RestNext | null;
  /**
   * The workout "Start workout" would open (VW-1143). Null with no unit connected, a workout
   * already open or nothing planned, in a replay, and below `VMCP_DASHBOARD_CONTROL=workout`.
   */
  workoutOffer: WorkoutOffer | null;
  /**
   * The workout a restart cut off (VW-1282), which a tap can continue or end. Null while a session
   * is open, in a replay, and below `VMCP_DASHBOARD_CONTROL=workout`.
   */
  unfinishedWorkout: UnfinishedWorkout | null;
  /**
   * The load a tap could put on each unit for the lift in hand (VW-1143), or why there is none.
   * Null in a replay, and below `VMCP_DASHBOARD_CONTROL=load`.
   */
  offeredLoad: OfferedLoad | null;
  /**
   * Set only while the server replays a stored moment (VW-1060): the moment, every field the
   * store cannot answer, and the dated facts it can. A field named here is missing, null or a
   * default, so check it before reading absence as "the owner", "a working set" or "lost".
   */
  replay: SnapshotReplay | null;
  /**
   * What a screen may do to the units (VW-848). `off` means every control route refuses, so
   * the page draws no button.
   */
  control: DashboardControlLevel;
  /**
   * Whether any unit may hold a load (VW-848). False only when every unit reads unloaded: an
   * unknown load, and an offline unit that may have dropped loaded, are both true.
   */
  mayBeLoaded: boolean;
  /**
   * How far a tapped Connect is (VW-1303), on whichever screen it was tapped: `side` is null while it
   * looks for units, then the side of the unit it waits on. Null while none runs.
   */
  connecting: ConnectProgress | null;
  /**
   * Units that are not connected and may hold a load, with what was last seen on each (VW-1281).
   * Empty when there is none, and in a replay.
   */
  rememberedLoads: RememberedLoad[];
  /** The server is about to end, and leaves any load on (VW-1281). */
  isStopping: boolean;
  /**
   * With `isStopping`: whether a unit may hold a load, decided as the stop began. A unit whose load
   * is not known counts. It says nothing before a stop.
   */
  mayLeaveLoadOn: boolean;
}

/** The rig fields the wall reads (VW-1112). Absent fields are unknown, never 0. */
export interface SnapshotBarRig {
  id: string;
  movingMassLbs?: number;
  uncertaintyLbs?: number;
  frictionLbs?: number;
  method?: RigMethod;
}

/** The wall's copy of a stored rig: the weight fields only, never its name or dates. */
export function toSnapshotBarRig(rig: StoredRig): SnapshotBarRig {
  return {
    id: rig.id,
    ...(rig.movingMassLbs !== undefined ? { movingMassLbs: rig.movingMassLbs } : {}),
    ...(rig.uncertaintyLbs !== undefined ? { uncertaintyLbs: rig.uncertaintyLbs } : {}),
    ...(rig.frictionLbs !== undefined ? { frictionLbs: rig.frictionLbs } : {}),
    ...(rig.method !== undefined ? { method: rig.method } : {}),
  };
}

/**
 * The exercise-catalog entry the caller resolved from the active session's
 * `exerciseId` — the minimal slice the snapshot needs: the display `name` and
 * the BodyMap's muscle groups. `undefined` when there is no active session, no
 * `exerciseId`, no catalog wired, or the exercise is unknown; the derivation
 * collapses all of those to a null BodyMap and an absent `exerciseName`.
 */
export interface ExerciseMeta {
  name?: string;
  muscleGroups: string[];
  secondaryMuscleGroups?: string[];
}

/** The plain, already-gathered state the snapshot is shaped from. */
export interface SnapshotInput {
  /** Every slot's device snapshot, in slot-iteration order. */
  devices: DeviceEntry[];
  /** The primary active session (first slot that has one), if any. */
  session: ActiveSession | undefined;
  /** The primary active set (first slot that has one), if any. */
  activeSet: SnapshotSet | undefined;
  /**
   * The current session's finished sets (first slot that has a session),
   * oldest-first. Optional so callers/tests that predate VW-70 default to none.
   */
  completedSets?: SnapshotCompletedSet[];
  /** The catalog entry for the active session's exercise, if resolved. */
  activeExercise: ExerciseMeta | undefined;
  /** The active exercise's reference setup card (VW-275), if one was resolved. */
  expectedSetupCard?: SetupCard;
  /** The session's plan-derived pace (VW-290), if one was resolved. */
  sessionPace?: SessionPaceView;
  /** The active exercise's stop threshold (VW-440); the named default when absent. */
  fatigueStop?: FatigueStop;
  /** The resolved rest (VW-441), if a session is open. */
  rest?: SnapshotRest;
  /** How the active exercise's two units are joined (VW-1105), if it resolves. */
  unitCoupling?: UnitCoupling;
  /** The shared bar's rig (VW-1112); null on a bar naming none. */
  barRig?: SnapshotBarRig | null;
  /** What the snapshot was read from (VW-1143), when dashboard control is wired. */
  freshness?: Freshness | undefined;
  /** The next planned lift (VW-1162), when a tap could move to it. */
  nextExercise?: NextExercise | null | undefined;
  /** The planned set the rest leads into (VW-1273). */
  restNext?: RestNext | null | undefined;
  /** The workout a tap could start (VW-1143). */
  workoutOffer?: WorkoutOffer | null | undefined;
  /** The workout a restart cut off (VW-1282). */
  unfinishedWorkout?: UnfinishedWorkout | null | undefined;
  /** The load a tap could apply, or why there is none (VW-1143). */
  offeredLoad?: OfferedLoad | null | undefined;
  /** What the replay recorded about its slots (VW-1060); absent on a live server. */
  replay?: ReplayRecord;
  /** The control level this server runs at (VW-848); `off` when the caller names none. */
  control?: DashboardControlLevel;
  /** Whether any unit may hold a load (VW-848); true when the caller cannot say. */
  mayBeLoaded?: boolean | undefined;
  connecting?: ConnectProgress | null | undefined;
  rememberedLoads?: RememberedLoad[] | undefined;
  isStopping?: boolean | undefined;
  mayLeaveLoadOn?: boolean | undefined;
}

/**
 * Pure: map a resolved exercise-catalog entry to the BodyMap muscle view.
 * Returns null when no exercise was resolved (no session / unknown exercise /
 * no catalog) — the client renders an empty BodyMap in every such case.
 */
export function resolveActiveExerciseMuscles(
  exercise: ExerciseMeta | undefined,
): ActiveExerciseMuscles | null {
  if (!exercise) return null;
  return {
    primaryMuscles: exercise.muscleGroups ?? [],
    secondaryMuscles: exercise.secondaryMuscleGroups ?? [],
  };
}

/**
 * Pure: join the catalog's display name onto the active session.
 *
 * `session.start` enforces "exerciseId XOR exerciseName" (R21) and drops the
 * name whenever an id is given, so id-started sessions reach here nameless and
 * every consumer renders a placeholder. Resolving the name here — rather than
 * per-consumer — keeps `exerciseId` authoritative on the wire while giving the
 * dashboard something to display.
 *
 * An unresolvable id leaves `exerciseName` absent: a prettified id would be
 * invented data, and an honest blank is the better failure. A session that
 * already carries its own name (name-started, or an auto-created guided-load
 * session) keeps it — the catalog never overwrites what the caller supplied.
 */
export function resolveSessionView(
  session: ActiveSession | undefined,
  exercise: ExerciseMeta | undefined,
): ActiveSession | null {
  if (!session) return null;
  if (session.exerciseName !== undefined || exercise?.name === undefined) return session;
  return { ...session, exerciseName: exercise.name };
}

/**
 * Pure: join the catalog's display name onto a finished set's own exercise (VW-1030), by
 * the same rule {@link resolveSessionView} applies to the session: a name the set closed
 * with is kept, an unresolvable id stays nameless. `exercise` is the catalog entry for
 * `record.exerciseId`, never the session's current exercise.
 */
export function resolveCompletedSetName<T extends CompletedSetRecord>(
  record: T,
  exercise: ExerciseMeta | undefined,
): T {
  if (record.exerciseName !== undefined || exercise?.name === undefined) return record;
  return { ...record, exerciseName: exercise.name };
}

/**
 * Pure: shape gathered device/session state into the `/api/snapshot` payload.
 * A missing session/set becomes an explicit `null` (the wire contract), and the
 * active exercise is joined to both its display name and its muscle groups.
 */
export function buildSnapshotView(input: SnapshotInput): SnapshotResponse {
  return {
    session: resolveSessionView(input.session, input.activeExercise),
    devices: input.devices,
    sets: { active: input.activeSet ?? null, completed: input.completedSets ?? [] },
    activeExercise: resolveActiveExerciseMuscles(input.activeExercise),
    expectedSetupCard: input.expectedSetupCard ?? null,
    sessionPace: input.sessionPace ?? null,
    fatigueStop: input.fatigueStop ?? exerciseFatigueStop(undefined),
    rest: input.rest ?? null,
    unitCoupling: input.unitCoupling ?? null,
    barRig: input.barRig ?? null,
    freshness: input.freshness ?? null,
    nextExercise: input.nextExercise ?? null,
    restNext: input.restNext ?? null,
    workoutOffer: input.workoutOffer ?? null,
    unfinishedWorkout: input.unfinishedWorkout ?? null,
    offeredLoad: input.offeredLoad ?? null,
    replay: input.replay === undefined ? null : { ...input.replay, unknown: REPLAY_UNKNOWN_FIELDS },
    control: input.control ?? 'off',
    mayBeLoaded: input.mayBeLoaded ?? true,
    connecting: input.connecting ?? null,
    rememberedLoads: input.rememberedLoads ?? [],
    isStopping: input.isStopping ?? false,
    mayLeaveLoadOn: input.mayLeaveLoadOn ?? true,
  };
}
