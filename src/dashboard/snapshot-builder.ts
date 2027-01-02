// The live snapshot every screen draws from, stamped with its order: the gathering, the store
// reads that follow it, and nothing about how it is sent. The web server and the live feed
// both send what this returns, so a screen reads the same snapshot over either.

import {
  buildSessionPaceView,
  buildSnapshotView,
  recordWithEffort,
  replayedOpenSet,
  replayedRecord,
  resolveCompletedSetName,
  toSnapshotBarRig,
  withEffort,
  type CompletedWorkingSet,
  type DeviceEntry,
  type RestEffort,
  type SessionPaceView,
  type SnapshotBarRig,
  type SnapshotCompletedSet,
  type SnapshotResponse,
  type SnapshotRest,
  type SnapshotSet,
} from './read-models/index.js';
import { completedSetsForExercise, resolveRestLength } from '../analytics/rest-defaults.js';
import {
  getReferenceSetupCard,
  getStatedCoupling,
  getStatedRigId,
} from '../analytics/setup-cards.js';
import { readFreshness, type Freshness } from '../control/freshness.js';
import type { DashboardControl } from '../control/release-load.js';
import { readConfirmedLoadAt } from '../state/confirmed-load.js';
import type {
  ActiveSession,
  ActiveSet,
  CompletedSetRecord,
  DeviceSnapshot,
} from '../state/live-state.js';
import { shownLoadState, type LoadMemory, type RememberedLoad } from '../state/load-record.js';
import type { LoadStateSlot } from '../state/load-state.js';
import type { ReplayRecord } from '../state/replay-record.js';
import {
  adjustRest,
  RestAdjustment,
  type CurrentRest,
  type RestReading,
} from '../state/rest-adjustment.js';
import { exerciseFatigueStop, type FatigueStop } from '../state/velocity-loss-intent.js';
import { findPlannedExerciseForSession } from '../store/planned-exercise-for-session.js';
import { setPurposeOf } from '../store/set-purpose.js';
import {
  LOCAL_USER_ID,
  type SessionStore,
  type SetupCard,
  type StoredExerciseSetup,
  type StoredPlannedExercise,
  type StoredProgramAssignment,
  type StoredRig,
  type UnitCoupling,
} from '../store/types.js';
import { couplingAtClose } from '../tools/set-coupling.js';
import { recentBarRelease, type BarRelease } from '../state/bar-release.js';
/** The store reads behind a snapshot. Each is optional: one that is missing leaves its field out. */
export interface SnapshotStore {
  /** Plan assignments attached to a session — feeds the active-exercise prescription. */
  getAssignmentsForSession?(sessionId: string): Promise<StoredProgramAssignment[]>;
  getPlannedExercisesForTemplate?(templateId: string): Promise<StoredPlannedExercise[]>;
  getPlannedExercise?: SessionStore['getPlannedExercise'];
  /**
   * The active exercise's confirmed setup cards (VW-275), read for the
   * `expectedSetupCard` snapshot field. Optional for the same reason the plan
   * methods are — a fake without it degrades to the digest-seeded default
   * (or nothing) rather than failing.
   */
  listExerciseSetups?(filter: {
    userId: string;
    exerciseId: string;
  }): Promise<StoredExerciseSetup[]>;
  /** One rig (VW-1107), for the load on a shared bar. Optional for the same reason. */
  getRig?(id: string): Promise<StoredRig | undefined>;
  /** The reps in reserve reported on a set (VW-499). Without it the question is not asked. */
  getReportedRir?: SessionStore['getReportedRir'];
}

/** What a catalog entry gives the snapshot. */
export interface SnapshotCatalogEntry {
  name?: string;
  muscleGroups: string[];
  secondaryMuscleGroups?: string[];
  movementPattern?: string;
  /** False for a lift no unit measures (VW-1176). */
  cableEquivalent?: boolean;
  /** Feeds the digest-seeded {@link SetupCard} default (VW-275) when nothing is confirmed. */
  cableSetup?: { cablePath: string };
}

/** The live state a snapshot is built from. The web server's own state extends it. */
export interface SnapshotState {
  slots: ReadonlyMap<
    string,
    {
      live: {
        snapshotDevice(): DeviceSnapshot;
        snapshotSession(): ActiveSession | undefined;
        snapshotSet(): ActiveSet | undefined;
        /** VW-70 completed-set read. Optional so pre-VW-70 test fakes stay minimal. */
        snapshotCompletedSets?(): CompletedSetRecord[];
        /** The open set's headline rep count (VW-1084). Optional so test fakes stay minimal. */
        liveRepCount?(): number | undefined;
      };
    } & MaybeLoadState
  >;
  store: SnapshotStore;
  exercises?: { getById(id: string): SnapshotCatalogEntry | undefined };
  /** The taps on the running rest (VW-1128). Without it the rest reads as planned. */
  restAdjustment?: RestAdjustment;
  /** The latest release that reached two units (VW-1326). */
  barRelease?: BarRelease;
  /** What a screen may do to the units (VW-848). Without it the snapshot says `off`. */
  control?: DashboardControl;
  /** Set only while replaying a stored moment (VW-1060). */
  replay?: ReplayRecord;
  /** What was last seen on each unit (VW-1281). Without it a slot reads as it did before. */
  loadMemory?: LoadMemory;
  /** The units that are away and may hold a load. */
  rememberedLoads?: () => RememberedLoad[];
  /** The server has begun to stop. */
  isStopping?: boolean;
  /** That stop may leave a load on. */
  mayLeaveLoadOn?: boolean;
}

/** The synchronous slice of `buildSnapshotWithRev` — everything but the setup-card lookup. */
interface GatheredSnapshotState {
  devices: DeviceEntry[];
  session: ActiveSession | undefined;
  activeSet: SnapshotSet | undefined;
  completedSets: SnapshotCompletedSet[];
  activeExercise: SnapshotCatalogEntry | undefined;
  exerciseId: string | undefined;
  /** Read with the sets, so `rev` orders a rest tap like any other live state (VW-1128). */
  restReading: RestReading;
}

/** What a slot's load state is read from (VW-1143). Test fakes leave the client out. */
type MaybeLoadState = Omit<LoadStateSlot, 'client'> & Partial<Pick<LoadStateSlot, 'client'>>;

function hasClient(slot: MaybeLoadState): slot is LoadStateSlot {
  return slot.client !== undefined;
}

/**
 * Gather the live device/session/set state (and the active exercise's catalog
 * entry) from every slot. Synchronous, which is what lets `buildSnapshotWithRev`
 * stamp `rev` immediately after this runs — see its own docstring for why that
 * ordering matters. It sends nothing to a unit; reading a load state may drop a
 * load doubt that the unit has already settled (`readSlotLoadState`).
 */
function gatherSnapshotState(state: SnapshotState): GatheredSnapshotState {
  const devices: DeviceEntry[] = [];
  let session: ActiveSession | undefined;
  let activeSet: SnapshotSet | undefined;
  let completedSets: SnapshotCompletedSet[] = [];
  for (const [slotId, slot] of state.slots) {
    // Per-slot sets (VW-71): each slot's OWN active + completed sets ride on its
    // device entry so a bilateral (dual-Voltra) view reads per-limb telemetry. The
    // top-level `sets` below still reports the primary slot's for the single view.
    const device = slot.live.snapshotDevice();
    const liveSet = slot.live.snapshotSet();
    const replayed = state.replay?.slots[slotId] !== undefined;
    const slotActive =
      liveSet === undefined
        ? undefined
        : replayed
          ? replayedOpenSet(liveSet)
          : withEffort(liveSet, device, slot.live.liveRepCount?.());
    const shape = replayed ? replayedRecord : recordWithEffort;
    const slotCompleted = (slot.live.snapshotCompletedSets?.() ?? []).map((record) =>
      resolveCompletedSetName(shape(record), catalogEntry(state, record.exerciseId)),
    );
    const loadConfirmedAt = state.control?.level === 'load' ? readConfirmedLoadAt(slot) : undefined;
    devices.push({
      slotId,
      device,
      sets: { active: slotActive ?? null, completed: slotCompleted },
      ...(loadConfirmedAt === undefined ? {} : { loadConfirmedAt }),
      ...(replayed || !hasClient(slot) ? {} : { loadState: shownLoadState(state, slot) }),
    });
    // First slot wins for session/set — single-session contract today; if
    // a future slot has its own active session/set, the snapshot still
    // reports the primary one (devices[] always carries every slot).
    if (session === undefined) {
      const slotSession = slot.live.snapshotSession();
      if (slotSession !== undefined) {
        session = slotSession;
        // Completed sets belong to the session that owns them — read them from
        // the same slot (VW-70). Optional-chained so a minimal test fake without
        // the method degrades to no completed sets rather than throwing.
        completedSets = slotCompleted;
      }
    }
    if (activeSet === undefined) {
      activeSet = slotActive;
    }
  }
  const exerciseId = session?.exerciseId;
  const activeExercise = catalogEntry(state, exerciseId);
  const restReading = readRest(state, completedSets, activeSet !== undefined);
  return { devices, session, activeSet, completedSets, activeExercise, exerciseId, restReading };
}

/** The last completed set with reps, which is the set a rest follows. */
function lastSetWithReps(completedSets: readonly SnapshotCompletedSet[]): ActiveSet | undefined {
  return completedSets
    .map((record) => record.set)
    .filter((set) => set.endedAt !== undefined && set.reps.length > 0)
    .at(-1);
}

/** The rest after {@link lastSetWithReps}, or undefined before the session's first one. */
function findCurrentRest(completedSets: readonly SnapshotCompletedSet[]): CurrentRest | undefined {
  const last = lastSetWithReps(completedSets);
  if (last?.endedAt === undefined) return undefined;
  return { restId: last.setId, endedAtMs: Date.parse(last.endedAt) };
}

/**
 * The rest as the page may show it: none while a set is open on any unit, the same rule a tap
 * is held to. The adjustment is read either way, so an armed set that closes with no reps
 * gives the lifter's taps back.
 */
function readRest(
  state: SnapshotState,
  completedSets: readonly SnapshotCompletedSet[],
  isSetOpen: boolean,
): RestReading {
  const reading = (state.restAdjustment ?? new RestAdjustment()).read(
    findCurrentRest(completedSets),
  );
  return isSetOpen ? { restId: null, elapsedMs: null, taps: [] } : reading;
}

/** The catalog entry for an exercise id, or undefined with no id, no catalog, or no match. */
function catalogEntry(
  state: SnapshotState,
  exerciseId: string | undefined,
): GatheredSnapshotState['activeExercise'] {
  return exerciseId && state.exercises ? state.exercises.getById(exerciseId) : undefined;
}

/**
 * The active exercise's reference setup card at exercise start (VW-275).
 * `undefined` with no active exercise, no wired `listExerciseSetups`, or no
 * catalog lookup — the snapshot then shows no card rather than a fabricated one.
 */
async function resolveExpectedSetupCard(
  state: SnapshotState,
  exerciseId: string | undefined,
): Promise<SetupCard | undefined> {
  if (exerciseId === undefined) return undefined;
  // Bound rather than destructured: `SqliteSessionStore#listExerciseSetups` reads
  // `this.db`, so calling the detached method loses its receiver.
  const listExerciseSetups = state.store.listExerciseSetups?.bind(state.store);
  if (listExerciseSetups === undefined || state.exercises === undefined) return undefined;
  return getReferenceSetupCard({ listExerciseSetups }, state.exercises, {
    userId: LOCAL_USER_ID,
    exerciseId,
  });
}

/**
 * How the active exercise's two units are joined (VW-1105), by the rule a closing set
 * freezes: the card's stated coupling, else the catalog's bar default. The wall reads it to
 * draw one lane for a shared bar; nothing that arms, loads or releases a unit reads it. A
 * failed card read falls back to the catalog default rather than failing the snapshot.
 */
async function resolveUnitCoupling(
  state: SnapshotState,
  exerciseId: string | undefined,
): Promise<UnitCoupling | undefined> {
  if (exerciseId === undefined) return undefined;
  const listExerciseSetups = state.store.listExerciseSetups?.bind(state.store);
  const stated =
    listExerciseSetups === undefined
      ? undefined
      : await getStatedCoupling(
          { listExerciseSetups },
          { userId: LOCAL_USER_ID, exerciseId },
        ).catch(() => undefined);
  return couplingAtClose(stated, exerciseId, false);
}

/**
 * The rig the active exercise's card names on a shared bar (VW-1112), for the wall's load on
 * the bar. `null` on a bar that names no rig, or whose rig cannot be read: the wall then says
 * the bar weight is not measured. `undefined` off a bar. Display only.
 */
async function resolveBarRig(
  state: SnapshotState,
  exerciseId: string | undefined,
  unitCoupling: UnitCoupling | undefined,
): Promise<SnapshotBarRig | null | undefined> {
  if (unitCoupling !== 'rigid' || exerciseId === undefined) return undefined;
  const listExerciseSetups = state.store.listExerciseSetups?.bind(state.store);
  const getRig = state.store.getRig?.bind(state.store);
  if (listExerciseSetups === undefined || getRig === undefined) return null;
  try {
    const rigId = await getStatedRigId(
      { listExerciseSetups },
      { userId: LOCAL_USER_ID, exerciseId },
    );
    const rig = rigId === undefined ? undefined : await getRig(rigId);
    return rig === undefined ? null : toSnapshotBarRig(rig);
  } catch {
    return null;
  }
}

/**
 * The session's pace against its attached plan (VW-290). `undefined` — and so a
 * null `sessionPace` and a hidden rail footer — whenever there is nothing to
 * estimate from: no session, no planning store wired, or no template attached.
 *
 * Only TEMPLATE assignments are costed, the same ones `fetchSessionPlan`
 * prescribes from: a lone planned-exercise assignment prescribes one exercise,
 * which is not a session's worth of plan to pace against.
 */
async function resolveSessionPace(
  state: SnapshotState,
  gathered: GatheredSnapshotState,
): Promise<SessionPaceView | undefined> {
  const { session, completedSets, activeSet } = gathered;
  const { getAssignmentsForSession, getPlannedExercisesForTemplate } = state.store;
  if (session === undefined || !getAssignmentsForSession || !getPlannedExercisesForTemplate) {
    return undefined;
  }
  const assignments = await getAssignmentsForSession.call(state.store, session.sessionId);
  const planned: StoredPlannedExercise[] = [];
  for (const assignment of assignments) {
    if (assignment.workoutTemplateId === undefined) continue;
    planned.push(
      ...(await getPlannedExercisesForTemplate.call(state.store, assignment.workoutTemplateId)),
    );
  }
  const pace = buildSessionPaceView(
    {
      startedAt: session.startedAt,
      nowMs: Date.now(),
      planned,
      completedWorkingSets: workingSetsForPace(completedSets),
      liveSetActive: activeSet !== undefined,
    },
    state.exercises,
  );
  return pace ?? undefined;
}

/**
 * The active exercise's stop threshold (VW-440) and the rest to count down (VW-441).
 * Rest follows `timer.start`'s rule exactly: the exercise of the last completed set,
 * else the session's, through the same {@link resolveRestLength}. The lifter's taps go on
 * top (VW-1128).
 */
async function resolveSetGuidance(
  state: SnapshotState,
  gathered: GatheredSnapshotState,
): Promise<{ fatigueStop: FatigueStop; rest?: SnapshotRest }> {
  const { session, completedSets, restReading } = gathered;
  if (session === undefined) return { fatigueStop: exerciseFatigueStop(undefined) };
  const planned = (exerciseId: string | undefined) =>
    exerciseId === undefined
      ? Promise.resolve(undefined)
      : findPlannedForDashboard(state.store, session.sessionId, exerciseId);
  const fatigueStop = exerciseFatigueStop((await planned(session.exerciseId))?.trainingIntent);
  const sets = completedSets.map((record) => record.set);
  const restExerciseId = lastSetWithReps(completedSets)?.exerciseId ?? session.exerciseId;
  if (restExerciseId === undefined) {
    const unplanned = resolveRestLength({ planned: undefined, exerciseSets: [] });
    return { fatigueStop, rest: { ...adjustRest(unplanned, restReading), effort: null } };
  }
  const rest = resolveRestLength({
    planned: await planned(restExerciseId),
    exerciseSets: completedSetsForExercise(sets, session.exerciseId, restExerciseId),
  });
  const effort = await resolveRestEffort(state, completedSets, restReading);
  return { fatigueStop, rest: { ...adjustRest(rest, restReading), effort } };
}

/** The effort question about the set this rest follows, when that set can take an answer. */
async function resolveRestEffort(
  state: SnapshotState,
  completedSets: readonly SnapshotCompletedSet[],
  { restId }: RestReading,
): Promise<RestEffort | null> {
  const set = lastSetWithReps(completedSets);
  if (restId === null || set?.exerciseId === undefined || setPurposeOf(set) !== 'working') {
    return null;
  }
  if (state.store.getReportedRir === undefined) return null;
  return { reported: (await state.store.getReportedRir(restId)) ?? null };
}

/** The shared planned-exercise lookup, when the store slice carries all three reads it needs. */
function findPlannedForDashboard(
  store: SnapshotStore,
  sessionId: string,
  exerciseId: string,
): Promise<StoredPlannedExercise | undefined> {
  const { getAssignmentsForSession, getPlannedExercisesForTemplate, getPlannedExercise } = store;
  if (!getAssignmentsForSession || !getPlannedExercisesForTemplate || !getPlannedExercise) {
    return Promise.resolve(undefined);
  }
  return findPlannedExerciseForSession(
    {
      getAssignmentsForSession: (id) => getAssignmentsForSession.call(store, id),
      getPlannedExercisesForTemplate: (id) => getPlannedExercisesForTemplate.call(store, id),
      getPlannedExercise: (id) => getPlannedExercise.call(store, id),
    },
    sessionId,
    exerciseId,
  );
}

/**
 * Logged sets that advance the plan. Warm-up / probe / technique rungs do not
 * (VW-260), and neither does a 0-rep set — an armed-then-abandoned set the
 * inactivity watchdog force-closed, which the rail already drops from its own
 * "sets done" tally. Counting one would make the two disagree.
 */
function workingSetsForPace(completed: readonly CompletedSetRecord[]): CompletedWorkingSet[] {
  return completed
    .filter(
      (record) =>
        record.set.reps.length > 0 &&
        (record.set.setPurpose === undefined || record.set.setPurpose === 'working'),
    )
    .map((record) => ({
      exerciseId: record.set.exerciseId,
      endedAtMs: Date.parse(record.set.endedAt ?? record.set.startedAt),
    }));
}

/**
 * Monotonic send-order sequence stamped on every snapshot the server hands out —
 * over both `/api/snapshot` (poll) and the `snapshot` SSE push. Assigned
 * synchronously, immediately after {@link gatherSnapshotState} runs and BEFORE
 * the async setup-card lookup — JS is single-threaded, so nothing can interleave
 * between gathering the live state and stamping `rev` for it, and a higher `rev`
 * therefore always reflects live state gathered no earlier. (The setup-card
 * lookup below is the one part of this response NOT captured by that ordering —
 * confirmed setups change far less often than device/session state, so a rare
 * stale card is the acceptable side of that trade.) The client keeps the last
 * `rev` it applied and drops anything not strictly newer, so a slow in-flight
 * poll can never clobber a fresh push (or vice-versa), and the completed-set
 * fold never sees a set boundary twice.
 */
let snapshotRev = 0;

/** The authoritative snapshot plus its ordering stamp — the shape both channels send. */
export type RevSnapshot = SnapshotResponse & { rev: number };

export async function buildSnapshotWithRev(state: SnapshotState): Promise<RevSnapshot> {
  const gathered = gatherSnapshotState(state);
  const rev = ++snapshotRev;
  const control = state.control?.level ?? 'off';
  // Both before any wait, so they are as old as the live state above.
  const freshness = snapshotFreshness(state);
  const remembered = state.rememberedLoads?.() ?? [];
  const { isStopping, mayLeaveLoadOn } = state;
  const mayBeLoaded = remembered.length > 0 || state.control?.mayBeLoaded();
  const barRelease = recentBarRelease(state);
  const connecting = state.control?.connecting();
  // Every field resolved below is one a replay names as unknown (VW-1060).
  if (state.replay !== undefined) {
    return { ...buildSnapshotView({ ...gathered, replay: state.replay, control }), rev };
  }
  const expectedSetupCard = await resolveExpectedSetupCard(state, gathered.exerciseId);
  const sessionPace = await resolveSessionPace(state, gathered);
  const guidance = await resolveSetGuidance(state, gathered);
  const unitCoupling = await resolveUnitCoupling(state, gathered.exerciseId);
  const barRig = await resolveBarRig(state, gathered.exerciseId, unitCoupling);
  const nextExercise = await state.control?.nextExercise();
  const restNext = await state.control?.restNext(nextExercise ?? null);
  const workoutOffer = await state.control?.workoutOffer();
  const offeredLoad = await state.control?.offeredLoad();
  return {
    ...buildSnapshotView({
      ...gathered,
      ...guidance,
      control,
      mayBeLoaded,
      barRelease,
      connecting,
      rememberedLoads: remembered,
      isStopping,
      mayLeaveLoadOn,
      freshness,
      nextExercise,
      restNext,
      workoutOffer,
      offeredLoad,
      ...(unitCoupling !== undefined ? { unitCoupling } : {}),
      ...(barRig !== undefined ? { barRig } : {}),
      ...(expectedSetupCard !== undefined ? { expectedSetupCard } : {}),
      ...(sessionPace !== undefined ? { sessionPace } : {}),
    }),
    rev,
  };
}

function snapshotFreshness({ control, slots }: SnapshotState): Freshness | undefined {
  return control && readFreshness(slots.values(), control.bootId, Date.now());
}

/** What the ring shows now, or undefined with no rest running. */
export async function restSecondsLeft(state: SnapshotState): Promise<number | undefined> {
  const { rest } = await resolveSetGuidance(state, gatherSnapshotState(state));
  if (rest === undefined || rest.elapsedMs === null) return undefined;
  return Math.max(0, Math.ceil(rest.seconds - rest.elapsedMs / 1000));
}

/** The rest a tap may change: none while a set is open on any unit. */
export function runningRest(state: SnapshotState): CurrentRest | undefined {
  const { activeSet, completedSets } = gatherSnapshotState(state);
  return activeSet === undefined ? findCurrentRest(completedSets) : undefined;
}
