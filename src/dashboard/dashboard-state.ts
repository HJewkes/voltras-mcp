// What the dashboard's reads need of the running engine, and the checks on how much of its store is
// there. Nothing here knows how a screen is reached: the web server uses it, and so does the app.

import type { ActionStore } from '../actions/execute.js';
import type { CapturedTools } from '../actions/capture-handlers.js';
import type { LiftUnitsSource } from '../plan/lift-units.js';
import type { ChannelPublisher } from '../state/channel-publisher.js';
import type { LiveSignalHub } from '../state/live-signal.js';
import type { RestTimerRegistry } from '../state/rest-timer.js';
import type { SessionKindFilter } from '../store/session-kind.js';
import type {
  SessionStore,
  StoredDietPhase,
  StoredSession,
  StoredTrainingProfile,
} from '../store/types.js';
import type { NextLoadStore } from '../tools/plan-tools.js';
import type { GoalProgressStore } from './goal-progress-api.js';
import type { DashboardPlanStore } from './plan-api.js';
import type { DashboardCatalogEntry } from './read-models/catalog-entry.js';
import type { DashboardSessionStore } from './read-models/index.js';
import type { SessionCheckinStore } from './read-models/session-checkin.js';
import type { WeightOverviewStore } from './read-models/weight-overview.js';
import type { SnapshotCatalogEntry, SnapshotState, SnapshotStore } from './snapshot-builder.js';

/**
 * Narrow slice of `ServerState` the dashboard actually needs. Defining this
 * locally (rather than `Pick<ServerState, ...>`) keeps the test fakes simple
 * — they don't have to fabricate a full ServerState shape.
 */
export interface DashboardServerState extends SnapshotState {
  /**
   * The store slice the dashboard reads. `listSessions` is the only hard
   * requirement; the planning + session-read methods are optional so the server
   * test fakes (and any store build without planning) degrade to a disabled
   * route rather than failing. The real sqlite store supplies all of them, so
   * `hasPlanStore` / `hasSessionStore` pass in production.
   */
  store: {
    listSessions(filter: {
      sort: 'startedAt:desc' | 'startedAt:asc';
      limit: number;
      offset: number;
      exerciseId?: string;
      /** Inclusive/exclusive ISO bounds — the muscle-plan route's calendar-week scope (VW-331). */
      from?: string;
      to?: string;
      kind?: SessionKindFilter;
    }): Promise<StoredSession[]>;
    /** The declared diet phase covering a window — `history.trend`'s own read (VW-330). */
    getDietPhaseCovering?(
      userId: string,
      from: string,
      to: string,
    ): Promise<StoredDietPhase | undefined>;
    /** Self-reported training background, read for the early-phase flag (VW-330). */
    getTrainingProfile?(userId: string): Promise<StoredTrainingProfile | undefined>;
    /** Last time's session of an exercise, for the derived prescription (VW-642). */
    getMostRecentSessionIdForExercise?: SessionStore['getMostRecentSessionIdForExercise'];
    /** The action audit trail (VW-502). Optional for the same reason the rest are. */
    claimUiAction?: ActionStore['claimUiAction'];
    completeUiAction?: ActionStore['completeUiAction'];
    /** The feed behind `GET /api/activity` (VW-893). */
    listActivity?: SessionStore['listActivity'];
  } & SnapshotStore &
    Partial<DashboardPlanStore> &
    Partial<DashboardSessionStore> &
    Partial<NextLoadStore> &
    Partial<SessionCheckinStore> &
    Partial<GoalProgressStore> &
    Partial<WeightOverviewStore>;
  /**
   * Exercise catalog lookup, used to join the active session's `exerciseId` to
   * its display name and its target muscle groups for the dashboard BodyMap
   * (VMCP-01.47). Optional so the server test fakes need not fabricate a
   * catalog; the real `ServerState` always supplies it. Names and muscle groups
   * are plain fitness metadata (not protocol data), so surfacing them in the
   * loopback snapshot JSON respects confidentiality NF-07.
   */
  exercises?: {
    getById(id: string): SnapshotCatalogEntry | undefined;
    /**
     * Catalog browse/search for the plan builder (VW-120). Optional for the same
     * reason `exercises` itself is — a fake without them yields an empty catalog
     * list, never a 500.
     */
    list?(): DashboardCatalogEntry[];
    search?(query: string): DashboardCatalogEntry[];
    byMuscleGroup?(muscleGroup: string): DashboardCatalogEntry[];
    /** The free-weight lifts, all or those matching a query (VW-1041). */
    freeWeight?(query: string): DashboardCatalogEntry[];
  };
  /**
   * Fan-out hub for the derived live signal, feeding the `GET /api/stream` SSE
   * endpoint (VMCP-01.59). Optional so the server test fakes (and any wiring
   * that never opens a telemetry source) can omit it — the stream route still
   * serves a valid, heartbeat-only `text/event-stream` in that case.
   */
  liveSignals?: LiveSignalHub;
  /** The opt-in `rest_status` ticks, which a skip cancels. */
  restTimers?: Pick<RestTimerRegistry, 'cancel'>;
  /** Where the coach hears a dashboard write (VW-1129). Optional: without it none is published. */
  channels?: ChannelPublisher;
  /**
   * Tool schemas and handlers for `POST /api/actions/:name` (VW-502), captured
   * once at boot. Optional so every existing test fake and the preview harness
   * keep working — the action route answers 501 without it, rather than 500.
   */
  actionTools?: CapturedTools;
}

/**
 * True when the wired store carries the whole planning surface. The dashboard
 * state types every planning method as optional (test fakes supply none), so
 * this is the one place that narrows it; routes 501 when it fails rather than
 * throwing on a missing method halfway through a tree walk.
 */
export function hasPlanStore(
  store: DashboardServerState['store'],
): store is DashboardServerState['store'] & DashboardPlanStore {
  return (
    typeof store.listTrainingPrograms === 'function' &&
    typeof store.putPlannedExercise === 'function' &&
    typeof store.getPlannedExercise === 'function' &&
    typeof store.getWorkoutTemplate === 'function' &&
    typeof store.getAssignmentsForTemplate === 'function' &&
    typeof store.getAssignmentsForSession === 'function' &&
    typeof store.getPlannedExercisesForTemplate === 'function' &&
    typeof store.deletePlannedExercise === 'function' &&
    typeof store.getTrainingBlocksForProgram === 'function' &&
    typeof store.getTrainingWeeksForBlock === 'function' &&
    typeof store.getWorkoutTemplatesForWeek === 'function' &&
    typeof store.putTrainingProgram === 'function' &&
    typeof store.putTrainingBlock === 'function' &&
    typeof store.putTrainingWeek === 'function' &&
    typeof store.putWorkoutTemplate === 'function' &&
    typeof store.getTrainingProgram === 'function' &&
    typeof store.getLiveBlockSchedule === 'function'
  );
}

/** @see hasPlanStore — same narrowing, for the session-read methods. */
export function hasSessionStore(
  store: DashboardServerState['store'],
): store is DashboardServerState['store'] & DashboardSessionStore {
  return (
    typeof store.getSession === 'function' &&
    typeof store.getSetsForSession === 'function' &&
    typeof store.getSetsForExercise === 'function'
  );
}

/** @see hasPlanStore — same narrowing, for the reads behind the summary's next load (VW-1212). */
export function hasNextLoadStore(
  store: DashboardServerState['store'],
): store is DashboardServerState['store'] & NextLoadStore {
  return (
    typeof store.getSession === 'function' &&
    typeof store.getSetsForSession === 'function' &&
    typeof store.getSetsInBilateralGroup === 'function' &&
    typeof store.getMostRecentSessionIdForExercise === 'function' &&
    typeof store.getDietPhaseCovering === 'function' &&
    typeof store.getSelfReportsForUser === 'function' &&
    typeof store.getTrainingProfile === 'function' &&
    typeof store.listOwnerWorkingLoads === 'function' &&
    typeof store.listTrainingDayInstants === 'function'
  );
}

/** @see hasPlanStore — same narrowing, for the summary's check-in read (VW-1131). */
export function hasCheckinStore(
  store: DashboardServerState['store'],
): store is DashboardServerState['store'] & SessionCheckinStore {
  return (
    typeof store.getSession === 'function' &&
    typeof store.getSelfReportsForSession === 'function' &&
    typeof store.listTrainingDayInstants === 'function'
  );
}

/** Catalog name lookup handed to the plan read-models. */
export function catalogNameLookup(state: DashboardServerState): (id: string) => string | undefined {
  return (id) => state.exercises?.getById(id)?.name;
}

/** The live session's id + exercise, used to flag "training now" in the plan tree. */
export function activeSessionContext(state: DashboardServerState): {
  sessionId?: string | undefined;
  exerciseId?: string | undefined;
} {
  for (const [, slot] of state.slots) {
    const session = slot.live.snapshotSession();
    if (session !== undefined) {
      return { sessionId: session.sessionId, exerciseId: session.exerciseId };
    }
  }
  return {};
}

/** @see hasPlanStore — same narrowing, for the action audit methods. */
export function hasActionStore(
  store: DashboardServerState['store'],
): store is DashboardServerState['store'] & ActionStore {
  return (
    typeof store.claimUiAction === 'function' &&
    typeof store.completeUiAction === 'function' &&
    'transaction' in store &&
    typeof store.transaction === 'function'
  );
}

/** What a planned weight's reading needs. No card store reads as unreadable, never as no card. */
export function liftUnitsSource(
  state: Pick<DashboardServerState, 'store'> & {
    exercises?: DashboardServerState['exercises'] | undefined;
  },
): LiftUnitsSource {
  const list = state.store.listExerciseSetups?.bind(state.store);
  return {
    store: {
      listExerciseSetups:
        list ?? (() => Promise.reject(new Error('this store holds no setup cards'))),
    },
    exercises: {
      getById: (id) => {
        const { cableEquivalent, equipment } = state.exercises?.getById(id) ?? {};
        const isKnown = cableEquivalent !== undefined && equipment !== undefined;
        return isKnown ? { id, cableEquivalent, equipment } : undefined;
      },
    },
  };
}
