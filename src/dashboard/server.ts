// HTTP sidecar that exposes voltras-mcp live state to a local browser
// dashboard. Pure `node:http` — no framework, no extra dependencies.
//
// ── Loopback only ─────────────────────────────────────────────────────────
//
// The server binds to `127.0.0.1` (default), NOT `0.0.0.0`. This is a
// deliberate security posture: the MCP process itself is a single-user
// stdio process, and the dashboard exposes session-scoped data plus a
// session-history listing. Allowing connections from anywhere on the LAN
// would surface that data to other devices on the same network without
// any auth check.
//
// A paired phone or tablet comes in through a second loopback port, behind
// `tailscale serve`, with its own rules (`remote/listener.ts`, VW-854). Never
// widen this bind for it. CORS headers are intentionally absent today for the
// same reason — once cross-origin reads are allowed, the loopback bind is
// the only thing keeping the dashboard private.
//
// ── Lifecycle ─────────────────────────────────────────────────────────────
//
// `startDashboardServer({ port, state })` returns a `DashboardServerHandle`
// once the underlying `http.Server` has emitted `listening`. Failures
// (port-in-use, EACCES) reject the returned promise rather than throwing
// asynchronously through an `error` event listener nobody catches. The
// handle's `close()` releases the port; idempotent so `runServer`'s
// shutdown hook can call it without tracking whether `start` succeeded.
//
// ── Endpoints ─────────────────────────────────────────────────────────────
//
//   GET /                — 302 to `/app`. The root is what an operator types
//                          from memory, so it must land on the dashboard.
//   GET /app             — titan-design React SPA (Vite + react-native-web),
//                          served read-only from the vite-built bundle in
//                          `dist/spa` (js/css under `/app/assets/*`). The sole
//                          dashboard surface — always renders the live page.
//   GET /api/snapshot    — { session, devices, sets } JSON. Live view of
//                          the active session, every slot's device snapshot,
//                          and the active set if any.
//   GET /api/stream      — Server-Sent Events (`text/event-stream`) live
//                          overlay (VMCP-01.59): `phase` / `phaseflip` / `rep`
//                          / `set` / `isometric` (VW-198) / `isometric_result`
//                          (VW-264) derived signals + ~1 Hz `hb` keepalive.
//                          Additive to /api/snapshot (which stays the source of
//                          truth); the SPA degrades to poll-only without it.
//   GET /api/health      — { ok, version, uptimeMs } JSON.
//   GET /api/history     — { sessions: StoredSession[] } JSON. `?limit=N`
//                          query parameter, capped at 100.
//   GET /api/session-plan — the active session's prescription (sets/reps/load/
//                          tempo/rest + the planned-exercise rail), or `{ plan:
//                          null }` when the session carries no plan.
//
//   ── Plan builder (VW-120) ───────────────────────────────────────────────
//   GET  /api/exercises   — `{ exercises }` catalog browse. `?q=` free-text,
//                          `?muscle=` primary-muscle filter, `?limit=`.
//   GET  /api/plan-tree   — `{ programs, program, activeTemplateId,
//                          activeExerciseId }`. `?programId=` selects; default is
//                          the most recent non-archived program. Poll this to see
//                          an agent's `plan.*` writes appear live.
//   GET  /api/muscle-plan — `{ weekStart, weekIndex, isDeload, muscleMapVersion,
//                          muscles: [{ muscle, plannedSetsThisWeek, doneSetsThisWeek,
//                          plannedRemaining }] }` for the active training week (VW-331,
//                          B4 of the body-map plan) — every titan muscle group (VW-328),
//                          zeros included. 200 `null` when no training week is
//                          currently active (VW-948).
//   GET  /api/muscle-week — `{ weekStart, muscleMapVersion, landmarkBasis,
//                          muscles: [{ muscle, sets, status, landmarks,
//                          lastTrainedAt }] }` — weekly working sets per titan muscle
//                          group against the POPULATION volume landmarks (VW-329, B2 of
//                          the body-map plan). `?weekStart=` picks a week by any ISO
//                          instant inside it; default is the current week. Every titan
//                          muscle group, zeros included.
//   GET  /api/muscle-recovery — `{ muscleMapVersion, muscles: [{ muscle, lastTrainedAt,
//                          daysSince, isBreak, lastEntryDepression, lastSessionMatchedPrior,
//                          reason }] }` over a trailing 56-day window (VW-332, B5 of the
//                          body-map plan). Elapsed days, the entry-depression read from
//                          that session, and whether it matched or beat its previous
//                          comparable session. No recovery window is computed.
//
//   ── Goal coach (VW-352, G5 of the goal-coach plan) ──────────────────────
//   GET  /api/goals       — `{ priorities: [{ priority, targets, rollup }], mesocycle }`. Every
//                          declared priority (`goal.declare_priorities`), its ACCEPTED
//                          targets, and the `buildPriorityRollup` verdict across them
//                          (`null` when none are accepted yet).
//   GET  /api/goal-progress?priorityId= — `{ targets: GoalProgressView[] }`, one view per
//                          non-retired target under the priority, from `buildGoalProgressView`.
//                          404 `{ error: 'not_found' }` for an unknown or retired priorityId.
//   POST /api/plan/programs                      — create a program + its first
//                          block/week/workout (see `plan-api.ts` for why).
//   POST /api/plan/programs/:id/workouts         — add a workout template.
//   POST /api/plan/templates/:id/exercises       — append a planned exercise.
//   POST /api/plan/templates/:id/reorder         — rewrite exercise order.
//   PATCH /api/plan/exercises/:id                — edit one exercise's targets.
//   DELETE /api/plan/exercises/:id               — unplan one exercise and close
//                          the gap it leaves in the template's order (VW-121).
//
//                          All six carry the SAME guards — a loopback `Host`,
//                          a matching `Origin`, a JSON content type and the
//                          per-boot write token (VW-500, `write-guard.ts`).
//                          The guard runs before route matching, so a seventh
//                          write route cannot be added unguarded. None of the
//                          six needs the single-writer device lease: every one
//                          is a sqlite plan write through `plan-api.ts` with
//                          no device I/O. The route table is in
//                          site/reference/dashboard-api.md.
//
//   ── Rest taps (VW-1128) ─────────────────────────────────────────────────
//   POST /api/rest/extend — add 30 s to the running rest.
//   POST /api/rest/skip   — end it now. Both take `{ actionId, restId, skipped }`,
//                          pass the write guard above and are audited. See
//                          `rest-routes.ts`.
//
//   ── Release load (VW-848) ───────────────────────────────────────────────
//   POST /api/control/release-load — release every unit, with no lease. Refused
//                          unless `VMCP_DASHBOARD_CONTROL` is on. Answers
//                          `{ ok, sides }`. See `control/release-load.ts`.
//   GET /api/control/:id  — what became of a command this caller sent (VW-1143).
//                          Every other control route is a command handed to
//                          `control/run-command.ts`, as `control/end-workout.ts` is.
//
//   ── Phones and iPads (VW-854) ───────────────────────────────────────────
//   `/api/devices*` pairs, lists and revokes devices. Only this listener has
//   it, through `loopbackRoutes`; see `remote/pairing-routes.ts`.
//
//   GET /api/bootstrap    — `{ token, version }`. The SPA's recovery path for
//                          the write token when its page predates a restart.
//                          Same-origin only, and unreadable cross-origin
//                          because the sidecar sends no CORS headers.
//
//   ── Session completion (VW-120) ─────────────────────────────────────────
//   GET /api/session-summary/:sessionId — per-exercise VBT rollup + progression
//                          recommendation for a finished session. `:sessionId`
//                          may be `latest`, which answers 200 `null` on a store
//                          with no session (VW-948); an unknown id is a 404.
//
//   ── Body map (VW-330) ───────────────────────────────────────────────────
//   GET /api/muscle-strength — per titan muscle, its primary exercises with
//                          best e1RM, 12-week slope, PR flag and a
//                          multi-exercise agreement flag. One row per side.
//
//   ── Banners (VW-504, coach stage 1.5) ───────────────────────────────────
//   GET /api/banners      — `{ banner: BannerRecord | null }`: the single
//                          highest-priority banner that currently holds, or
//                          `null`. A store without the planning reads answers
//                          200 `{ banner: null }` — nothing to say is a valid
//                          answer here, unlike the plan routes' 501.
//
//   ── Command trail (VW-893, VW-849) ───────────────────────────────────────
//   GET /api/activity     — `{ rows, nextCursor }`: the audit trail, newest
//                          first, filtered by `sessionId`, `flowId`, `actor`,
//                          `since`, `until` and `status`, keyset-paged by
//                          `cursor`, `limit` clamped to 200. Rows carry only
//                          `ACTIVITY_ROW_FIELDS` (see `activity.ts`).
//
//   ── Day review (VW-899, VW-847) ──────────────────────────────────────────
//   GET /api/session-review — `{ days, unreviewedDays }`: the local days still
//                          waiting for a training or test mark, newest first
//                          (`kind=any` for every day), `limit` clamped to 200.
//                          See `session-review-api.ts`.
//
//   GET /<anything else> — 404 JSON `{ error: 'not_found' }`.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildFatigueAxesLookup,
  buildHistoryView,
  buildMusclePlanView,
  buildMuscleRecoveryView,
  buildDerivedPrescriptionView,
  buildMuscleWeekView,
  buildSessionPlanView,
  buildSessionSummary,
  buildSessionPaceView,
  buildSnapshotView,
  toSnapshotBarRig,
  type SnapshotBarRig,
  composeSessionTitle,
  deriveExerciseTargets,
  lastTimeEfforts,
  recordWithEffort,
  replayedOpenSet,
  replayedRecord,
  resolveCompletedSetName,
  withEffort,
  resolveSummarySessionId,
  startOfCalendarWeekIso,
  type CompletedWorkingSet,
  type DashboardSessionStore,
  type DeviceEntry,
  type MusclePlanTemplateRow,
  type MusclePlanView,
  type MuscleRecoveryView,
  type MuscleWeekView,
  type PrescriptionView,
  type SessionPaceView,
  type SessionPlanRows,
  type RestEffort,
  type SnapshotCompletedSet,
  type SnapshotRest,
  type SnapshotSet,
  type SnapshotResponse,
  type TierView,
} from './read-models/index.js';
import type { DashboardCatalogEntry } from './read-models/catalog-entry.js';
import {
  createPlannedExercise,
  createProgramWithScaffold,
  createWorkout,
  deletePlannedExercise,
  fetchPlanTree,
  PlanApiError,
  readLifts,
  reorderPlannedExercises,
  updatePlannedExercise,
  type DashboardPlanStore,
} from './plan-api.js';
import { fetchMuscleStrength, type MuscleStrengthStore } from './muscle-strength-api.js';
import {
  bootstrapFetchSiteAllowed,
  checkLoopbackRequest,
  checkWriteAccess,
  injectWriteToken,
  mintWriteToken,
  WRITE_TOKEN_HEADER,
  type RequestAccess,
  type WriteGuardHeaders,
  type WriteGuardRejection,
} from './write-guard.js';
import { isDeviceWriteAllowed } from './remote/device-writes.js';
import type { DeviceKind } from './remote/paired-devices.js';
import type { CapturedTools } from '../actions/capture-handlers.js';
import type { UiActionSurface } from '../store/types.js';
import {
  isUiActionDeviceId,
  UI_ACTION_DEVICE_ID_MAX_LENGTH,
} from '../store/ui-action-device-id.js';
import {
  commandSummaryJson,
  executeAction,
  executeAudited,
  hashInput,
  type ActionOutcome,
  type ActionRequest,
  type ActionStore,
  type HandlerOutcome,
} from '../actions/execute.js';

import {
  fetchGoalPriorityRows,
  fetchGoalProgressViews,
  type GoalProgressStore,
} from './goal-progress-api.js';
import { readUnreviewed } from '../analytics/session-review.js';
import { readOnlyTestSessions } from './read-models/test-only-sessions.js';
import { log } from '../logger.js';
import { getTierSignal, type TierSignalState } from '../tools/tier-signal.js';
import { setPurposeOf } from '../store/set-purpose.js';
import { readConfirmedLoadAt } from '../state/confirmed-load.js';
import type { LiveSignalHub } from '../state/live-signal.js';
import { shownLoadState, type LoadMemory, type RememberedLoad } from '../state/load-record.js';
import type { LoadStateSlot } from '../state/load-state.js';
import {
  adjustRest,
  RestAdjustment,
  type CurrentRest,
  type RestReading,
} from '../state/rest-adjustment.js';
import type { ReplayRecord } from '../state/replay-record.js';
import type { RestTimerRegistry } from '../state/rest-timer.js';
import type { ChannelPublisher } from '../state/channel-publisher.js';
import { readFreshness, type Freshness } from '../control/freshness.js';
import { controlIncludes } from '../control/control-level.js';
import type { DashboardControl } from '../control/release-load.js';
import type { CommandReport, CommandSource, ControlCommand } from '../control/run-command.js';
import { publishCommandEvent, publishUiAction } from '../state/ui-action-event.js';
import {
  matchCommandLookup,
  matchControlRoute,
  readReleaseRequest,
  recordRelease,
  submissionReply,
  RELEASE_LOAD_ACTION,
} from './control-routes.js';
import {
  executeRestTap,
  isRestAction,
  matchRestRoute,
  readRestTapInput,
  type RestActionName,
} from './rest-routes.js';
import type {
  DeviceSnapshot,
  ActiveSession,
  ActiveSet,
  CompletedSetRecord,
} from '../state/live-state.js';
import {
  LOCAL_USER_ID,
  type StoredDietPhase,
  type StoredSession,
  type StoredPlannedExercise,
  type StoredProgramAssignment,
  type StoredExerciseSetup,
  type StoredRig,
  type StoredPriority,
  type StoredSet,
  type StoredTrainingProfile,
  type StoredTrainingWeek,
  type SetupCard,
  type SessionStore,
  type UnitCoupling,
} from '../store/types.js';
import { statedCardCoupling } from '../store/bar-efforts.js';
import { scopeSessionSetsToExerciseId, scopeSetsToLifter } from '../store/set-scope.js';
import { completedSetsForExercise, resolveRestLength } from '../analytics/rest-defaults.js';
import {
  getReferenceSetupCard,
  getStatedCoupling,
  getStatedRigId,
} from '../analytics/setup-cards.js';
import type { LiftUnitsSource } from '../plan/lift-units.js';
import type { NextLoadStore } from '../tools/plan-tools.js';
import { couplingAtClose } from '../tools/set-coupling.js';
import { exerciseFatigueStop, type FatigueStop } from '../state/velocity-loss-intent.js';
import { findPlannedExerciseForSession } from '../store/planned-exercise-for-session.js';
import type { SessionKindFilter } from '../store/session-kind.js';
import { localDate, todayLocal } from '../analytics/training-days.js';
import { resolveCurrentBlock } from '../plan/current-block.js';
import { fetchMesocycle, type MesocycleStore } from './read-models/mesocycle.js';
import { readSessionCheckin, type SessionCheckinStore } from './read-models/session-checkin.js';
import { readTopBanner, type BannerStore } from './read-models/banners.js';
import { readWeightOverview, type WeightOverviewStore } from './read-models/weight-overview.js';
import { parseActivityQuery, readActivity } from './activity.js';
import { parseSessionReviewQuery, readSessionReview } from './session-review-api.js';

/** Default loopback port. Configurable via `VMCP_DASHBOARD_PORT`. */
export const DEFAULT_DASHBOARD_PORT = 7723;
/** Default bind address — loopback only. See module header for rationale. */
export const DEFAULT_DASHBOARD_HOST = '127.0.0.1';
/** Path the SPA is served at. `/` redirects here; `dashboardUrl` ends here. */
export const DASHBOARD_SPA_PATH = '/app';
/** `listen(0)` — let the OS assign a free port. Used by the EADDRINUSE retry. */
const EPHEMERAL_PORT = 0;
/** Hard cap on `?limit=` for `/api/history`. Anything larger is clamped. */
export const HISTORY_MAX_LIMIT = 100;
/** Default `?limit=` for `/api/history` when the query parameter is absent. */
export const HISTORY_DEFAULT_LIMIT = 20;

export interface DashboardServerOptions {
  /** TCP port. Pass `0` for auto-assignment. Defaults to {@link DEFAULT_DASHBOARD_PORT}. */
  port?: number;
  /** Bind address. Defaults to `127.0.0.1` (loopback). */
  host?: string;
  /**
   * On `EADDRINUSE`, retry once on an OS-assigned port instead of rejecting
   * (VW-167). Any idle session that spawned a server first holds 7723, and the
   * session actually driving the bench then got no dashboard at all. A
   * different port beats no dashboard; the caller reports {@link
   * DashboardServerHandle.port}, which is always the real bound port.
   */
  fallbackToEphemeralPort?: boolean;
  /** Live server state. Snapshot/history endpoints read from this. */
  state: DashboardServerState;
  /** Routes only this Mac may use, such as pairing a phone. The remote listener takes none. */
  loopbackRoutes?: LoopbackRoutes;
}

/**
 * Null when the path is not one of its own. It checks its own writes. The null comes at once
 * rather than from a promise: a refusal that waits a tick and leaves the body unread breaks the
 * next request on the same connection.
 */
export type LoopbackRoutes = (
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  access: RequestAccess,
) => Promise<void> | null;

/**
 * Narrow slice of `ServerState` the dashboard actually needs. Defining this
 * locally (rather than `Pick<ServerState, ...>`) keeps the test fakes simple
 * — they don't have to fabricate a full ServerState shape.
 */
export interface DashboardServerState {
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
    getPlannedExercisesForTemplate?(templateId: string): Promise<StoredPlannedExercise[]>;
    /** Plan assignments attached to a session — feeds the active-exercise prescription. */
    getAssignmentsForSession?(sessionId: string): Promise<StoredProgramAssignment[]>;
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
    /** The declared diet phase covering a window — `history.trend`'s own read (VW-330). */
    getDietPhaseCovering?(
      userId: string,
      from: string,
      to: string,
    ): Promise<StoredDietPhase | undefined>;
    /** Self-reported training background, read for the early-phase flag (VW-330). */
    getTrainingProfile?(userId: string): Promise<StoredTrainingProfile | undefined>;
    /** The reps in reserve reported on a set (VW-499). Without it the question is not asked. */
    getReportedRir?: SessionStore['getReportedRir'];
    /** Last time's session of an exercise, for the derived prescription (VW-642). */
    getMostRecentSessionIdForExercise?: SessionStore['getMostRecentSessionIdForExercise'];
    /** The action audit trail (VW-502). Optional for the same reason the rest are. */
    claimUiAction?: ActionStore['claimUiAction'];
    completeUiAction?: ActionStore['completeUiAction'];
    /** The feed behind `GET /api/activity` (VW-893). */
    listActivity?: SessionStore['listActivity'];
  } & Partial<DashboardPlanStore> &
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
    getById(id: string):
      | {
          name?: string;
          muscleGroups: string[];
          secondaryMuscleGroups?: string[];
          movementPattern?: string;
          /** False for a lift no unit measures (VW-1176). */
          cableEquivalent?: boolean;
          /** Feeds the digest-seeded {@link SetupCard} default (VW-275) when nothing is confirmed. */
          cableSetup?: { cablePath: string };
        }
      | undefined;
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
  /** The taps on the running rest (VW-1128). Optional: the rest routes answer 501 without it. */
  restAdjustment?: RestAdjustment;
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
  /** What a screen may do to the units (VW-848). Without it every control route refuses. */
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

/** Default `?limit=` for `/api/exercises`; the seed catalog is ~30 entries. */
export const CATALOG_DEFAULT_LIMIT = 200;

export interface DashboardServerHandle {
  /** The port the server actually bound to (resolved from `port: 0`). */
  readonly port: number;
  /**
   * The per-boot token every non-GET route requires (VW-500). Minted once per
   * `startDashboardServer` call, so the EADDRINUSE ephemeral-port retry keeps
   * the same one. The SPA reads it from the served `index.html` or from
   * `GET /api/bootstrap`; tests and non-browser callers read it here.
   */
  readonly writeToken: string;
  /** Stop accepting connections and free the port. Idempotent. */
  close(): Promise<void>;
}

/**
 * Start the dashboard HTTP sidecar. Resolves once the server is listening on
 * the resolved port; rejects on bind failure (port-in-use, EACCES, etc.).
 *
 * With `fallbackToEphemeralPort`, an `EADDRINUSE` on the requested port is
 * retried once on an OS-assigned port rather than surfacing (VW-167).
 */
export async function startDashboardServer(
  opts: DashboardServerOptions,
): Promise<DashboardServerHandle> {
  const port = opts.port ?? DEFAULT_DASHBOARD_PORT;
  const host = opts.host ?? DEFAULT_DASHBOARD_HOST;
  // Minted before the bind so the ephemeral-port retry below reuses it: a
  // browser tab that survives the fallback must not need a new token.
  const runtime: DashboardRuntime = {
    startedAt: Date.now(),
    access: { via: 'loopback', writeToken: mintWriteToken() },
  };
  const listen = async (onPort: number): Promise<DashboardServerHandle> => {
    const listener = await listenOnPort(onPort, host, (req, res) =>
      handleLoopbackRequest(req, res, opts, runtime),
    );
    return { ...listener, writeToken: runtime.access.writeToken };
  };
  try {
    return await listen(port);
  } catch (err) {
    const retryable =
      opts.fallbackToEphemeralPort === true && isAddressInUse(err) && port !== EPHEMERAL_PORT;
    if (!retryable) throw err;
    const handle = await listen(EPHEMERAL_PORT);
    log.warn(dashboardPortFallbackMessage(port, handle.port, host));
    return handle;
  }
}

/**
 * Per-boot facts the request handler needs beyond the live state: the uptime
 * clock and what a request on this listener may do. One object so the handler's
 * arity stops growing.
 */
export interface DashboardRuntime {
  readonly startedAt: number;
  readonly access: RequestAccess;
}

/** A bound port. `close` is idempotent. */
export type ListenerHandle = Pick<DashboardServerHandle, 'port' | 'close'>;

/** One bind attempt: a fresh `http.Server` listening on exactly `port`. */
export function listenOnPort(
  port: number,
  host: string,
  handle: (req: IncomingMessage, res: ServerResponse) => Promise<void>,
): Promise<ListenerHandle> {
  const server = createServer((req, res) => {
    handle(req, res).catch((err) => {
      log.warn('dashboard: handler threw', err);
      if (!res.headersSent) {
        sendJson(res, 500, { error: 'internal_error' });
      } else {
        res.end();
      }
    });
  });

  return new Promise<ListenerHandle>((resolve, reject) => {
    const onListenError = (err: Error): void => {
      server.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = (): void => {
      server.removeListener('error', onListenError);
      const address = server.address();
      const boundPort = typeof address === 'object' && address !== null ? address.port : port;
      resolve(makeHandle(server, boundPort));
    };
    server.once('error', onListenError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

/**
 * True when a {@link startDashboardServer} rejection is a port-already-bound
 * (`EADDRINUSE`) failure — i.e. another process already holds the dashboard
 * port. Callers use this to escalate the log severity (see `server.ts`): a
 * port conflict is the one bind failure that silently hands the operator a
 * different server's dashboard, so it must be loud, not routine warn noise.
 */
export function isAddressInUse(err: unknown): boolean {
  return (
    typeof err === 'object' && err !== null && (err as { code?: string }).code === 'EADDRINUSE'
  );
}

/**
 * Operator-facing explanation for the `EADDRINUSE` fallback (VW-167): the
 * requested port was taken, so this session bound an OS-assigned one instead.
 * Names both ports because the operator's muscle memory (and any stale browser
 * tab) points at the requested one, which now belongs to another server.
 */
export function dashboardPortFallbackMessage(
  requestedPort: number,
  boundPort: number,
  host: string,
): string {
  return (
    `dashboard sidecar could not bind ${host}:${requestedPort} — another process ` +
    `already holds it, so THIS session bound ${host}:${boundPort} instead. Open ` +
    `http://${host}:${boundPort}${DASHBOARD_SPA_PATH}; a dashboard on ` +
    `${host}:${requestedPort} belongs to the OTHER server and will NOT reflect this ` +
    `session's live set data. \`server.health\` reports the URL for this session.`
  );
}

/**
 * Operator-facing explanation for an `EADDRINUSE` dashboard bind failure that
 * even the port-0 fallback could not rescue (VW-167 narrowed this from every
 * port conflict to that residual case). THIS session gets no dashboard, and the
 * dashboard visible on the requested port belongs to the OTHER server. That
 * exact confusion — an operator watching a dead server's dashboard while live
 * set data flowed to a portless one — is the incident VW-68 addresses. Emitted
 * at error level so it can't be mistaken for the routine warn on the
 * deliberately non-fatal bind path.
 */
export function dashboardPortInUseMessage(port: number, host: string): string {
  return (
    `dashboard sidecar could NOT bind ${host}:${port} — another voltras-mcp ` +
    `instance already holds it, and the fallback to an OS-assigned port failed too. ` +
    `THIS session has NO dashboard; any dashboard open on ${host}:${port} belongs to ` +
    `the OTHER server and will NOT reflect this session's live set data. Stop the ` +
    `other instance, or set VMCP_DASHBOARD_PORT to a free port for this session. ` +
    `(VW-68: one shared daemon removes this race.)`
  );
}

function makeHandle(server: Server, port: number): ListenerHandle {
  let closed = false;
  return {
    port,
    close(): Promise<void> {
      if (closed) {
        return Promise.resolve();
      }
      closed = true;
      return new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err) reject(err);
          else resolve();
        });
        // Force-close any keep-alive connections so a hung browser tab
        // doesn't keep the listener alive past process shutdown. Tests
        // also rely on this to avoid leaking handles.
        server.closeAllConnections?.();
      });
    },
  };
}

async function handleLoopbackRequest(
  req: IncomingMessage,
  res: ServerResponse,
  { state, loopbackRoutes }: DashboardServerOptions,
  runtime: DashboardRuntime,
): Promise<void> {
  // Before anything else, so no read, static file or stream can skip it.
  const refusal = checkLoopbackRequest(req.headers);
  if (refusal !== null) {
    sendRejection(res, refusal);
    return;
  }
  const url = requestUrl(req);
  await (loopbackRoutes?.(req, res, url, runtime.access) ??
    serveDashboardRequest(req, res, url, state, runtime));
}

/** Parsed once per request, so a check on the path and its handler read the same one. */
export function requestUrl(req: IncomingMessage): URL {
  // The first arg to URL must be a full URL — synth a base because
  // IncomingMessage.url is a path-only string.
  return new URL(req.url ?? '/', 'http://localhost');
}

/** Serve a request its listener has already admitted, as `runtime.access` allows. */
export async function serveDashboardRequest(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  state: DashboardServerState,
  runtime: DashboardRuntime,
): Promise<void> {
  const { access } = runtime;
  const method = req.method ?? 'GET';
  if (method !== 'GET' && method !== 'POST' && method !== 'PATCH' && method !== 'DELETE') {
    sendJson(res, 405, { error: 'method_not_allowed' });
    return;
  }

  const pathname = url.pathname;

  // Mutating plan routes are handled first: they are the only non-GET surface,
  // so everything below can assume a read.
  if (method === 'POST' || method === 'PATCH' || method === 'DELETE') {
    await handleWrite(req, res, state, access, method, pathname);
    return;
  }

  // The root is what an operator types from memory; the SPA lives at `/app`,
  // and `/` used to answer `{"error":"not_found"}` (VW-167). Exact path only —
  // every other unmatched path keeps its honest 404.
  if (pathname === '/') {
    res.writeHead(302, { Location: DASHBOARD_SPA_PATH });
    res.end();
    return;
  }

  // React SPA (VMCP-01.44), served read-only under `/app` from the vite-built
  // bundle in `dist/spa` — the sole dashboard surface.
  if (pathname === DASHBOARD_SPA_PATH || pathname === `${DASHBOARD_SPA_PATH}/`) {
    serveSpaIndex(res, access.writeToken);
    return;
  }
  if (pathname.startsWith(`${DASHBOARD_SPA_PATH}/`)) {
    serveSpaAsset(res, pathname);
    return;
  }
  if (pathname === '/api/health') {
    sendJson(res, 200, {
      ok: true,
      version: VMCP_VERSION,
      uptimeMs: Date.now() - runtime.startedAt,
    });
    return;
  }
  // The SPA's recovery path for its write token (VW-500): a tab left open
  // across a server restart re-reads it here rather than making the human
  // reload. A cross-origin page can SEND this request but cannot read the
  // reply — the sidecar answers with no CORS headers — and `Sec-Fetch-Site`
  // lets us refuse it outright when the browser says it is cross-site.
  if (pathname === '/api/bootstrap') {
    if (!bootstrapFetchSiteAllowed(headerValue(req.headers['sec-fetch-site']))) {
      sendJson(res, 403, { error: 'foreign_origin', message: 'bootstrap is same-origin only' });
      return;
    }
    sendJson(res, 200, { token: access.writeToken, version: VMCP_VERSION });
    return;
  }
  if (pathname === '/api/snapshot') {
    sendJson(res, 200, await buildSnapshotWithRev(state));
    return;
  }
  if (pathname === '/api/stream') {
    serveStream(res, state);
    return;
  }
  if (pathname === '/api/history') {
    const sessions = await fetchHistory(state, url);
    sendJson(res, 200, { sessions });
    return;
  }
  if (pathname === '/api/session-plan') {
    const plan = await fetchSessionPlan(state);
    sendJson(res, 200, { plan });
    return;
  }
  if (pathname === '/api/todays-workout') {
    // A replay shows a stored moment, and today's plan is not part of it (VW-1060).
    const isLive = state.replay === undefined;
    const workout = isLive ? ((await state.control?.todaysWorkout()) ?? null) : null;
    sendJson(res, 200, { workout });
    return;
  }
  if (pathname === '/api/exercises') {
    sendJson(res, 200, { exercises: fetchCatalog(state, url) });
    return;
  }
  if (pathname === '/api/plan-tree') {
    await servePlanTree(res, state, url);
    return;
  }
  if (pathname === '/api/muscle-plan') {
    await serveMusclePlan(res, state);
    return;
  }
  if (pathname === '/api/muscle-week') {
    await serveMuscleWeek(res, state, url);
    return;
  }
  if (pathname === '/api/muscle-strength') {
    await serveMuscleStrength(res, state);
    return;
  }
  if (pathname === '/api/muscle-recovery') {
    await serveMuscleRecovery(res, state);
    return;
  }
  if (pathname === '/api/goals') {
    await serveGoals(res, state);
    return;
  }
  if (pathname === '/api/goal-progress') {
    await serveGoalProgress(res, state, url);
    return;
  }
  if (pathname === '/api/weight') {
    await serveWeight(res, state);
    return;
  }
  if (pathname === '/api/banners') {
    await serveBanners(res, state);
    return;
  }
  if (pathname === '/api/activity') {
    await serveActivity(res, state, url);
    return;
  }
  if (pathname === '/api/session-review') {
    await serveSessionReview(res, state, url);
    return;
  }
  const summaryMatch = /^\/api\/session-summary\/([^/]+)$/.exec(pathname);
  if (summaryMatch !== null) {
    await serveSessionSummary(res, state, decodeURIComponent(summaryMatch[1]));
    return;
  }
  const actionId = matchCommandLookup(pathname);
  if (actionId !== null) {
    serveCommandResult(res, state, access, actionId);
    return;
  }
  sendJson(res, 404, { error: 'not_found' });
}

/**
 * Every write passes the same guard before any route matching, so a new write
 * route cannot be added unguarded (VW-500). The path is then matched once, and
 * the matched route is what gets dispatched, so a check on the route and the
 * handler that runs it cannot disagree about an encoded path.
 */
async function handleWrite(
  req: IncomingMessage,
  res: ServerResponse,
  state: DashboardServerState,
  access: RequestAccess,
  method: PlanMutationMethod,
  pathname: string,
): Promise<void> {
  const rejection = checkWriteAccess(writeGuardHeaders(req), access);
  if (rejection !== null) {
    sendRejection(res, rejection);
    return;
  }
  const route = matchWriteRoute(method, pathname, state.control);
  if (route === null) {
    sendJson(res, 404, { error: 'not_found' });
    return;
  }
  const neededLevel = controlLevelOf(route);
  if (neededLevel !== null && !controlIncludes(state.control?.level ?? 'off', neededLevel)) {
    sendJson(res, 403, {
      error: 'control_off',
      message: 'dashboard control is switched off on this server',
    });
    return;
  }
  if (access.via === 'remote' && !isDeviceWriteAllowed(access.device.kind, actionNameOf(route))) {
    sendJson(res, 403, {
      error: 'device_not_allowed',
      message: 'a paired device may not make this change',
    });
    return;
  }
  if (route.kind === 'control') {
    await handleReleaseLoad(req, res, state, access);
    return;
  }
  if (route.kind === 'command') {
    await handleCommand(req, res, state, access, route);
    return;
  }
  if (route.kind === 'action') {
    await handleAction(req, res, state, access, route);
    return;
  }
  if (route.kind === 'rest') {
    await handleRestTap(req, res, state, access, route);
    return;
  }
  await handlePlanMutation(req, res, state, access, route);
}

/** The control level a write needs, or null for one that is not a control route. */
function controlLevelOf(route: WriteRoute): 'release' | ControlCommand['level'] | null {
  if (route.kind === 'control') return 'release';
  return route.kind === 'command' ? route.command.level : null;
}

/** The name a write is audited under, and the one the device policy checks. */
function actionNameOf(route: WriteRoute): string {
  return 'name' in route ? route.name : PLAN_ROUTE_ACTION_NAMES[route.kind];
}

/** The headers every write is judged by. */
export function writeGuardHeaders(req: IncomingMessage): WriteGuardHeaders {
  return {
    host: req.headers.host,
    origin: headerValue(req.headers.origin),
    contentType: req.headers['content-type'],
    token: headerValue(req.headers[WRITE_TOKEN_HEADER]),
  };
}

export function sendRejection(res: ServerResponse, rejection: WriteGuardRejection): void {
  sendJson(res, rejection.status, { error: rejection.error, message: rejection.message });
}

// ── Plan builder + session completion (VW-120) ────────────────────────────

/**
 * True when the wired store carries the whole planning surface. The dashboard
 * state types every planning method as optional (test fakes supply none), so
 * this is the one place that narrows it; routes 501 when it fails rather than
 * throwing on a missing method halfway through a tree walk.
 */
function hasPlanStore(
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
function hasSessionStore(
  store: DashboardServerState['store'],
): store is DashboardServerState['store'] & DashboardSessionStore {
  return (
    typeof store.getSession === 'function' &&
    typeof store.getSetsForSession === 'function' &&
    typeof store.getSetsForExercise === 'function'
  );
}

/** @see hasPlanStore — same narrowing, for the reads behind the summary's next load (VW-1212). */
function hasNextLoadStore(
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
function hasCheckinStore(
  store: DashboardServerState['store'],
): store is DashboardServerState['store'] & SessionCheckinStore {
  return (
    typeof store.getSession === 'function' &&
    typeof store.getSelfReportsForSession === 'function' &&
    typeof store.listTrainingDayInstants === 'function'
  );
}

/** Catalog name lookup handed to the plan read-models. */
function catalogNameLookup(state: DashboardServerState): (id: string) => string | undefined {
  return (id) => state.exercises?.getById(id)?.name;
}

/** The live session's id + exercise, used to flag "training now" in the plan tree. */
function activeSessionContext(state: DashboardServerState): {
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

/**
 * `GET /api/exercises` — catalog browse for the plan builder. `?q=` runs the
 * catalog's own free-text search, `?muscle=` its primary-muscle filter, and
 * neither returns everything. Filters compose: `?q=press&muscle=chest` searches
 * then narrows. `?equipment=free_weight` browses the free-weight lifts instead of
 * the cable ones (VW-1041). Returns `[]` (never 500) when no catalog is wired.
 */
function fetchCatalog(state: DashboardServerState, url: URL): DashboardCatalogEntry[] {
  const catalog = state.exercises;
  if (catalog === undefined) return [];
  const query = url.searchParams.get('q')?.trim() ?? '';
  const muscle = url.searchParams.get('muscle')?.trim() ?? '';
  const freeWeight = url.searchParams.get('equipment') === 'free_weight';

  let entries = freeWeight
    ? (catalog.freeWeight?.(query) ?? [])
    : cableCatalog(catalog, query, muscle);
  if (muscle !== '' && (query !== '' || freeWeight)) {
    entries = entries.filter((e) => e.muscleGroups.includes(muscle));
  }
  const limit = parsePositiveInt(url.searchParams.get('limit'), CATALOG_DEFAULT_LIMIT);
  return [...entries].sort((a, b) => a.name.localeCompare(b.name)).slice(0, limit);
}

function cableCatalog(
  catalog: NonNullable<DashboardServerState['exercises']>,
  query: string,
  muscle: string,
): DashboardCatalogEntry[] {
  if (query !== '' && catalog.search !== undefined) return catalog.search(query);
  if (muscle !== '' && catalog.byMuscleGroup !== undefined) return catalog.byMuscleGroup(muscle);
  return catalog.list?.() ?? [];
}

async function servePlanTree(
  res: ServerResponse,
  state: DashboardServerState,
  url: URL,
): Promise<void> {
  if (!hasPlanStore(state.store)) {
    sendJson(res, 501, { error: 'plan_store_unavailable' });
    return;
  }
  const programId = url.searchParams.get('programId') ?? undefined;
  const tree = await fetchPlanTree(state.store, liftUnitsSource(state), catalogNameLookup(state), {
    programId,
    active: activeSessionContext(state),
  });
  sendJson(res, 200, tree);
}

/** The active week's plan structure, resolved by `findActiveWeek`. */
interface ActiveWeek {
  week: StoredTrainingWeek;
  templates: MusclePlanTemplateRow[];
}

/**
 * The active training week — the same "first template with no assignment" walk
 * `plan.next_workout` (`plan-tools.ts`) runs, reimplemented here against
 * `DashboardPlanStore` for the same reason `fetchPlanTree` reimplements its own
 * tree walk rather than importing the MCP-bound tool handler (VW-331). The plan
 * in force comes from the shared current-block rule (VW-475): only a current
 * block is walked, and a gap has no active week.
 */
async function findActiveWeek(store: DashboardPlanStore): Promise<ActiveWeek | null> {
  const read = await resolveCurrentBlock(store, todayLocal());
  if (read.program === null || read.state === 'gap' || read.state === 'upcoming') return null;
  const blocks =
    read.state === 'current' && read.block !== null
      ? [read.block]
      : await store.getTrainingBlocksForProgram(read.program.id);
  for (const block of blocks) {
    for (const week of await store.getTrainingWeeksForBlock(block.id)) {
      const templates: MusclePlanTemplateRow[] = [];
      let hasIncomplete = false;
      for (const template of await store.getWorkoutTemplatesForWeek(week.id)) {
        const completed = (await store.getAssignmentsForTemplate(template.id)).length > 0;
        if (!completed) hasIncomplete = true;
        templates.push({
          id: template.id,
          name: template.name,
          completed,
          ...(template.dayLabel !== undefined ? { dayLabel: template.dayLabel } : {}),
        });
      }
      if (hasIncomplete) return { week, templates };
    }
  }
  return null;
}

/**
 * Generous cap on sessions fetched for one calendar week — matches the
 * convention `HISTORY_WEEKLY_VOLUME_SESSION_LIMIT` sets in `metrics-tools.ts`.
 */
const MUSCLE_PLAN_SESSION_LIMIT = 200;

/**
 * `GET /api/muscle-plan` (VW-331, B4 of the body-map plan): planned vs done
 * working sets this week per titan muscle group, plus the upcoming planned
 * exercises per muscle, for the active training week. Answers 200 `null` when
 * no training week is active: lifting without a program is a normal state, and
 * a 404 there logs a console error on every Body page load (VW-948).
 */
async function serveMusclePlan(res: ServerResponse, state: DashboardServerState): Promise<void> {
  if (!hasPlanStore(state.store) || !hasSessionStore(state.store)) {
    sendJson(res, 501, { error: 'plan_store_unavailable' });
    return;
  }
  const active = await findActiveWeek(state.store);
  if (active === null) {
    sendJson(res, 200, null);
    return;
  }
  const { week, templates } = active;
  const plannedExercises: StoredPlannedExercise[] = [];
  for (const template of templates) {
    plannedExercises.push(...(await state.store.getPlannedExercisesForTemplate(template.id)));
  }

  const now = new Date();
  const weekStart = startOfCalendarWeekIso(now);
  // Slack past the exact week boundary — `buildMusclePlanView` applies the
  // authoritative filter, so this only needs to not miss a session.
  const queryEnd = new Date(weekStart);
  queryEnd.setUTCDate(queryEnd.getUTCDate() + 8);
  const sessions = await state.store.listSessions({
    sort: 'startedAt:asc',
    limit: MUSCLE_PLAN_SESSION_LIMIT,
    offset: 0,
    from: weekStart,
    to: queryEnd.toISOString(),
  });
  const completedSets: StoredSet[] = [];
  for (const session of sessions) {
    completedSets.push(...(await state.store.getSetsForSession(session.id)));
  }

  const view: MusclePlanView = buildMusclePlanView({
    week,
    templates,
    plannedExercises,
    completedSets,
    catalog: (id) => state.exercises?.getById(id),
    now,
  });
  sendJson(res, 200, view);
}

/**
 * How far back of `lastTrainedAt` the muscle-week route can see. A muscle not
 * trained inside this window reports `lastTrainedAt: null` rather than a date,
 * which is the honest answer for a figure that only dims by staleness.
 */
const MUSCLE_WEEK_LOOKBACK_DAYS = 56;

/** Generous cap on sessions fetched for the lookback window. @see MUSCLE_PLAN_SESSION_LIMIT */
const MUSCLE_WEEK_SESSION_LIMIT = 500;

/**
 * The instant `?weekStart=` names, or `null` when the query parameter is
 * present but unparseable. Absent means now, i.e. the current week.
 */
function parseWeekStartParam(url: URL): Date | null {
  const raw = url.searchParams.get('weekStart');
  if (raw === null || raw === '') return new Date();
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * `GET /api/muscle-week` (VW-329, B2 of the body-map plan): weekly working sets
 * per titan muscle group against the population volume landmarks. `?weekStart=`
 * selects a week by any ISO instant inside it; the default is the current week.
 */
async function serveMuscleWeek(
  res: ServerResponse,
  state: DashboardServerState,
  url: URL,
): Promise<void> {
  if (!hasSessionStore(state.store)) {
    sendJson(res, 501, { error: 'session_store_unavailable' });
    return;
  }
  const now = parseWeekStartParam(url);
  if (now === null) {
    sendJson(res, 400, { error: 'invalid_input', message: 'weekStart is not an ISO date' });
    return;
  }

  const weekStart = startOfCalendarWeekIso(now);
  const from = new Date(weekStart);
  from.setUTCDate(from.getUTCDate() - MUSCLE_WEEK_LOOKBACK_DAYS);
  // Slack past the exact week boundary — `buildMuscleWeekView` applies the
  // authoritative filter, so this only needs to not miss a session.
  const to = new Date(weekStart);
  to.setUTCDate(to.getUTCDate() + 8);
  const sessions = await state.store.listSessions({
    sort: 'startedAt:asc',
    limit: MUSCLE_WEEK_SESSION_LIMIT,
    offset: 0,
    from: from.toISOString(),
    to: to.toISOString(),
  });
  const sets: StoredSet[] = [];
  for (const session of sessions) {
    sets.push(...(await state.store.getSetsForSession(session.id)));
  }

  const view: MuscleWeekView = buildMuscleWeekView({
    sets,
    catalog: (id) => state.exercises?.getById(id),
    now,
  });
  const onlyTestSessions = await readOnlyTestSessions(state.store);
  sendJson(res, 200, { ...view, onlyTestSessions });
}

/**
 * How far back the muscle-recovery route can see — the same trailing window
 * `/api/muscle-week` uses. A muscle not trained inside it reports
 * `lastTrainedAt: null`, and a benchmark whose prior session fell outside it
 * reports `reason: 'insufficient history'` rather than a verdict built on a
 * partial view.
 */
const MUSCLE_RECOVERY_LOOKBACK_DAYS = 56;

/** Generous cap on sessions fetched for the lookback window. @see MUSCLE_PLAN_SESSION_LIMIT */
const MUSCLE_RECOVERY_SESSION_LIMIT = 500;

/**
 * `GET /api/muscle-recovery` (VW-332, B5 of the body-map plan): per titan
 * muscle group, when it was last trained, how many days ago, that session's
 * entry-depression read, and whether it matched or beat its previous comparable
 * session. No recovery window is computed — see the read-model's header.
 */
async function serveMuscleRecovery(
  res: ServerResponse,
  state: DashboardServerState,
): Promise<void> {
  if (!hasSessionStore(state.store)) {
    sendJson(res, 501, { error: 'session_store_unavailable' });
    return;
  }
  const now = new Date();
  const from = new Date(now);
  from.setUTCDate(from.getUTCDate() - MUSCLE_RECOVERY_LOOKBACK_DAYS);
  const sessions = await state.store.listSessions({
    sort: 'startedAt:asc',
    limit: MUSCLE_RECOVERY_SESSION_LIMIT,
    offset: 0,
    from: from.toISOString(),
  });
  const sets: StoredSet[] = [];
  for (const session of sessions) {
    sets.push(...(await state.store.getSetsForSession(session.id)));
  }

  const view: MuscleRecoveryView = buildMuscleRecoveryView({
    sessions,
    sets,
    fatigueBySession: buildFatigueAxesLookup(sets),
    catalog: (id) => state.exercises?.getById(id),
    now,
  });
  sendJson(res, 200, view);
}

/** @see hasPlanStore — same narrowing, for the goal-coach routes (VW-352). */
function hasGoalStore(
  store: DashboardServerState['store'],
): store is DashboardServerState['store'] & GoalProgressStore & MesocycleStore {
  return (
    typeof store.listPriorities === 'function' &&
    typeof store.listGoalTargets === 'function' &&
    typeof store.getTrainingProfile === 'function' &&
    typeof store.listTrainingDayInstants === 'function' &&
    typeof store.getSessionDateSpan === 'function' &&
    typeof store.getTrainingWeeksForBlock === 'function' &&
    typeof store.getDietPhaseCovering === 'function' &&
    typeof store.getTrainingBlock === 'function' &&
    typeof store.getTrainingBlocksForProgram === 'function' &&
    typeof store.listBodyMetrics === 'function' &&
    typeof store.getSetsForExercise === 'function' &&
    typeof store.getBaseline === 'function' &&
    typeof store.chapterStartedAt === 'function' &&
    typeof store.getLiveBlockSchedule === 'function' &&
    typeof store.listTrainingPrograms === 'function' &&
    typeof store.getWorkoutTemplatesForWeek === 'function' &&
    typeof store.getAssignmentsForTemplate === 'function'
  );
}

/** The declared priority named by `id`, or `undefined` for an unknown or retired one. */
async function findGoalPriority(
  store: GoalProgressStore,
  id: string,
): Promise<StoredPriority | undefined> {
  const priorities = await store.listPriorities(LOCAL_USER_ID);
  return priorities.find((priority) => priority.id === id);
}

/**
 * `GET /api/goals` (VW-352, G5 of the goal-coach plan): every declared
 * priority, its accepted targets, and the `buildPriorityRollup` verdict
 * across them, plus `mesocycle`: the dated block the page is in (VW-480),
 * `null` while no block has dates.
 */
async function serveGoals(res: ServerResponse, state: DashboardServerState): Promise<void> {
  if (!hasGoalStore(state.store)) {
    sendJson(res, 501, { error: 'goal_store_unavailable' });
    return;
  }
  const now = new Date();
  const rows = await fetchGoalPriorityRows(state.store, now);
  const mesocycle = await fetchMesocycle(state.store, localDate(now.toISOString()));
  // VW-489: every count on this page excludes unreviewed history, so the page has
  // to be able to say so rather than render an unexplained zero. Server field
  // only — the goals SPA reads it in its own change (PR #454 owns that tree).
  const review = await readUnreviewed(state.store);
  const onlyTestSessions = await readOnlyTestSessions(state.store);
  sendJson(res, 200, { priorities: rows, mesocycle, review: { ...review, onlyTestSessions } });
}

/**
 * `GET /api/goal-progress?priorityId=` (VW-352, G5 of the goal-coach plan):
 * `buildGoalProgressView` for every non-retired target under one priority.
 */
async function serveGoalProgress(
  res: ServerResponse,
  state: DashboardServerState,
  url: URL,
): Promise<void> {
  if (!hasGoalStore(state.store)) {
    sendJson(res, 501, { error: 'goal_store_unavailable' });
    return;
  }
  const priorityId = url.searchParams.get('priorityId');
  if (priorityId === null || priorityId === '') {
    sendJson(res, 400, { error: 'invalid_input', message: 'priorityId is required' });
    return;
  }
  const priority = await findGoalPriority(state.store, priorityId);
  if (priority === undefined) {
    sendJson(res, 404, { error: 'not_found' });
    return;
  }
  const targets = await fetchGoalProgressViews(state.store, priority, new Date());
  sendJson(res, 200, { targets });
}

/** @see hasPlanStore — same narrowing, for the banner read (VW-504). */
function hasBannerStore(
  store: DashboardServerState['store'],
): store is DashboardServerState['store'] & BannerStore {
  return (
    typeof store.listTrainingPrograms === 'function' &&
    typeof store.getTrainingBlocksForProgram === 'function' &&
    typeof store.getTrainingWeeksForBlock === 'function' &&
    typeof store.getWorkoutTemplatesForWeek === 'function' &&
    typeof store.getAssignmentsForTemplate === 'function' &&
    typeof store.getLiveBlockSchedule === 'function' &&
    typeof store.listTrainingDayInstants === 'function'
  );
}

/**
 * `GET /api/banners` (VW-504): the one banner the wall should show, or `null`.
 * A store without the planning reads has nothing to raise, which is an answer
 * rather than a failure, so this 200s with `null` instead of 501ing.
 */
/**
 * `GET /api/weight` (VW-1010, V1): the `#/weight` page's read model. A store without the
 * body-metric reads answers 501, as the plan routes do: an empty payload would claim no
 * weigh-in was ever logged.
 */
async function serveWeight(res: ServerResponse, state: DashboardServerState): Promise<void> {
  if (!hasWeightStore(state.store)) {
    sendJson(res, 501, { error: 'weight_store_unavailable' });
    return;
  }
  sendJson(res, 200, await readWeightOverview(state.store, new Date()));
}

function hasWeightStore(
  store: DashboardServerState['store'],
): store is DashboardServerState['store'] & WeightOverviewStore {
  return (
    typeof store.listBodyMetrics === 'function' &&
    typeof store.listWeightMilestones === 'function' &&
    typeof store.listDietPhases === 'function' &&
    typeof store.listGoalTargets === 'function'
  );
}

async function serveBanners(res: ServerResponse, state: DashboardServerState): Promise<void> {
  if (!hasBannerStore(state.store)) {
    sendJson(res, 200, { banner: null });
    return;
  }
  const now = new Date();
  const banner = await readTopBanner(state.store, localDate(now.toISOString()), now.toISOString());
  sendJson(res, 200, { banner });
}

/**
 * `GET /api/activity` (VW-893): one page of the audit trail. Same auth as
 * every other read. A store without the feed answers 501, as the plan routes
 * do, because an empty page would claim nothing was ever recorded.
 */
async function serveActivity(
  res: ServerResponse,
  state: DashboardServerState,
  url: URL,
): Promise<void> {
  const { listActivity } = state.store;
  if (listActivity === undefined) {
    sendJson(res, 501, { error: 'activity_unavailable' });
    return;
  }
  const query = parseActivityQuery(url.searchParams);
  if ('error' in query) {
    sendJson(res, 400, { error: 'invalid_input', message: query.error });
    return;
  }
  const store = { listActivity: listActivity.bind(state.store) };
  sendJson(res, 200, await readActivity(store, query));
}

/**
 * `GET /api/session-review` (VW-899): the days to mark training or test. A
 * store without the review read answers 501, as `/api/goals` does, because an
 * empty list would claim every day is already marked.
 */
async function serveSessionReview(
  res: ServerResponse,
  state: DashboardServerState,
  url: URL,
): Promise<void> {
  const { listSessionReviewRows } = state.store;
  if (listSessionReviewRows === undefined) {
    sendJson(res, 501, { error: 'session_review_unavailable' });
    return;
  }
  const query = parseSessionReviewQuery(url.searchParams);
  if ('error' in query) {
    sendJson(res, 400, { error: 'invalid_input', message: query.error });
    return;
  }
  const store = { listSessionReviewRows: listSessionReviewRows.bind(state.store) };
  sendJson(res, 200, await readSessionReview(store, query));
}

async function serveSessionSummary(
  res: ServerResponse,
  state: DashboardServerState,
  requestedId: string,
): Promise<void> {
  const { store } = state;
  if (!hasPlanStore(store) || !hasSessionStore(store) || !hasNextLoadStore(store)) {
    sendJson(res, 501, { error: 'plan_store_unavailable' });
    return;
  }
  const sessionId = await resolveSummarySessionId(store, requestedId);
  if (sessionId === undefined) {
    // No session at all is an answer for `latest` (VW-948); a named id that is gone is not.
    if (requestedId === 'latest') sendJson(res, 200, null);
    else sendJson(res, 404, { error: 'not_found' });
    return;
  }
  const summary = await buildSessionSummary(
    { store, nameOf: catalogNameLookup(state), units: liftUnitsSource(state) },
    sessionId,
  );
  if (summary === undefined) {
    sendJson(res, 404, { error: 'not_found' });
    return;
  }
  const checkin = hasCheckinStore(store)
    ? await readSessionCheckin(store, sessionId, new Date())
    : undefined;
  sendJson(res, 200, checkin === undefined ? summary : { ...summary, checkin });
}

/** @see hasPlanStore — same narrowing, for the per-muscle strength reads (VW-330). */
function hasMuscleStrengthStore(
  store: DashboardServerState['store'],
): store is DashboardServerState['store'] & MuscleStrengthStore {
  return (
    typeof store.getSetsForSession === 'function' &&
    typeof store.getSetsForExercise === 'function' &&
    typeof store.getDietPhaseCovering === 'function' &&
    typeof store.getTrainingProfile === 'function'
  );
}

/**
 * `GET /api/muscle-strength` — per titan muscle, its primary exercises with
 * best e1RM, 12-week slope and PR flag (VW-330). Owner-only working sets, one
 * row per side. 501s rather than half-answering when the store cannot serve it.
 */
async function serveMuscleStrength(
  res: ServerResponse,
  state: DashboardServerState,
): Promise<void> {
  if (!hasMuscleStrengthStore(state.store)) {
    sendJson(res, 501, { error: 'strength_store_unavailable' });
    return;
  }
  const view = await fetchMuscleStrength({
    store: state.store,
    catalog: (id) => state.exercises?.getById(id),
    now: new Date(),
  });
  sendJson(res, 200, view);
}

/** Hard cap on a request body, so a runaway client can't buy unbounded memory. */
const MAX_BODY_BYTES = 64 * 1024;

/**
 * `POST /api/actions/:name` — the action layer (VW-502).
 *
 * The body is `{ actionId, input, actor?, surface?, flowId?, flowStep? }`. The
 * name is looked up in the allowlist, its tool's own schema validates `input`,
 * and its own handler runs it. An unknown or non-allowlisted name answers 403,
 * never 404: probing the layer reveals nothing about what exists.
 *
 * Only POST. A PATCH or DELETE to this path is a client that has misunderstood
 * the layer, not an action, and it answers 405 rather than being coerced.
 */
async function handleAction(
  req: IncomingMessage,
  res: ServerResponse,
  state: DashboardServerState,
  access: RequestAccess,
  { method, name }: ActionRoute,
): Promise<void> {
  if (method !== 'POST') {
    sendJson(res, 405, { error: 'method_not_allowed', message: 'actions are POSTed' });
    return;
  }
  if (state.actionTools === undefined || !hasActionStore(state.store)) {
    sendJson(res, 501, { error: 'actions_unavailable' });
    return;
  }
  let body: Record<string, unknown>;
  try {
    body = await readWriteBody(req, access);
  } catch (err) {
    sendJson(res, 400, { error: 'invalid_input', message: (err as Error).message });
    return;
  }
  const request = readActionRequest(name, body);
  if ('error' in request) {
    sendJson(res, 400, { error: 'invalid_input', message: request.error });
    return;
  }
  const { sessionId } = activeSessionContext(state);
  const outcome = await executeAction(
    { ...request, sessionId },
    {
      store: state.store,
      tools: state.actionTools,
      now: () => new Date(),
    },
  );
  await tellCoach(state, { ...request, sessionId }, outcome);
  sendActionOutcome(res, outcome);
}

/** `POST /api/rest/extend` and `/api/rest/skip`: the action envelope around a rest tap (VW-1128). */
async function handleRestTap(
  req: IncomingMessage,
  res: ServerResponse,
  state: DashboardServerState,
  access: RequestAccess,
  { name }: RestRoute,
): Promise<void> {
  const { store, restAdjustment } = state;
  if (restAdjustment === undefined || !hasActionStore(store)) {
    sendJson(res, 501, { error: 'rest_unavailable' });
    return;
  }
  let body: Record<string, unknown>;
  try {
    body = await readWriteBody(req, access);
  } catch (err) {
    sendJson(res, 400, { error: 'invalid_input', message: (err as Error).message });
    return;
  }
  const input = readRestTapInput(body);
  if ('error' in input) {
    sendJson(res, 400, { error: 'invalid_input', message: input.error });
    return;
  }
  const request = readActionRequest(name, { ...body, input });
  if ('error' in request) {
    sendJson(res, 400, { error: 'invalid_input', message: request.error });
    return;
  }
  const { sessionId } = activeSessionContext(state);
  const outcome = await executeRestTap(name, { ...request, sessionId }, input, {
    store,
    adjustment: restAdjustment,
    currentRest: () => runningRest(state),
    cancelRestTicks: () => {
      for (const slotId of state.slots.keys()) state.restTimers?.cancel(slotId, 'skipped');
    },
    liveSignals: state.liveSignals,
  });
  await tellCoach(state, { ...request, sessionId }, outcome);
  sendActionOutcome(res, outcome);
}

/**
 * `POST /api/control/release-load` (VW-848). The answer goes out before the audit row, so a
 * slow or failed audit cannot hold it up or change it. The coach hears last.
 */
async function handleReleaseLoad(
  req: IncomingMessage,
  res: ServerResponse,
  state: DashboardServerState,
  access: RequestAccess,
): Promise<void> {
  const { control, store } = state;
  if (control === undefined) throw new Error('the control route ran with no control wired');
  const { hasUnknownField, actionId } = await readReleaseRequest(req);
  if (hasUnknownField) {
    sendJson(res, 400, { error: 'invalid_input', message: 'the body takes only actionId' });
    return;
  }
  const report = await control.releaseLoad();
  sendJson(res, 200, report);
  const { sessionId } = activeSessionContext(state);
  const source = { ...tapSource(access), sessionId };
  const isRepeat = hasActionStore(store) && (await recordRelease(store, actionId, source, report));
  // A repeated id released again, so a repeat that was not confirmed is still news.
  if (isRepeat && report.ok) return;
  publishCommandEvent(state.channels, () => ({
    action: RELEASE_LOAD_ACTION,
    surface: source.surface,
    sessionId,
    confirmed: report.ok,
    unconfirmedSlots: report.sides
      .filter(({ verdict }) => verdict !== 'confirmed')
      .map(({ slot }) => slot),
  }));
}

/** One control command (VW-1143). The run does not depend on the connection staying open. */
async function handleCommand(
  req: IncomingMessage,
  res: ServerResponse,
  { control }: DashboardServerState,
  access: RequestAccess,
  { command }: CommandRoute,
): Promise<void> {
  if (control === undefined) throw new Error('a command route ran with no control wired');
  let body: Record<string, unknown>;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    sendJson(res, 400, { error: 'invalid_input', message: (err as Error).message });
    return;
  }
  const submission = await control.commands.submit(command, body, tapSource(access));
  const reply = submissionReply(submission);
  sendJson(res, reply.status, reply.body);
}

/** `GET /api/control/:id`: what became of a command this caller sent. */
function serveCommandResult(
  res: ServerResponse,
  { control }: DashboardServerState,
  access: RequestAccess,
  actionId: string,
): void {
  const nothing: CommandReport = { actionId, outcome: 'unknown' };
  sendJson(res, 200, control?.commands.lookup(actionId, tapSource(access)) ?? nothing);
}

/** Who a tap came from, as far as this server can tell. The body has no say. */
function tapSource(access: RequestAccess): CommandSource {
  if (access.via === 'loopback') return { surface: 'wall' };
  const { id, kind } = access.device;
  return { surface: DEVICE_SURFACES[kind], deviceId: id };
}

/**
 * Push one `ui_action` event for a write that changed something (VW-1129): not a replay, a
 * refusal or a dry run. A failure here is logged, because the write itself already holds.
 */
async function tellCoach(
  state: DashboardServerState,
  { name, surface, sessionId }: Pick<ActionRequest, 'name' | 'surface' | 'sessionId'>,
  { body }: ActionOutcome,
): Promise<void> {
  if (state.channels === undefined || !body.ok || body.replayed !== false) return;
  if ((body.result as { dryRun?: unknown } | null)?.dryRun === true) return;
  try {
    const restRemainingS = isRestAction(name) ? await restSecondsLeft(state) : undefined;
    publishUiAction(state.channels, { action: name, surface, sessionId, restRemainingS });
  } catch (err) {
    log.warn(`dashboard: ${name} saved, but its ui_action event failed`, err);
  }
}

/** What the ring shows now, or undefined with no rest running. */
async function restSecondsLeft(state: DashboardServerState): Promise<number | undefined> {
  const { rest } = await resolveSetGuidance(state, gatherSnapshotState(state));
  if (rest === undefined || rest.elapsedMs === null) return undefined;
  return Math.max(0, Math.ceil(rest.seconds - rest.elapsedMs / 1000));
}

/** The rest a tap may change: none while a set is open on any unit. */
function runningRest(state: DashboardServerState): CurrentRest | undefined {
  const { activeSet, completedSets } = gatherSnapshotState(state);
  return activeSet === undefined ? findCurrentRest(completedSets) : undefined;
}

function sendActionOutcome(res: ServerResponse, outcome: ActionOutcome): void {
  sendJson(res, outcome.status, outcome.body);
}

/**
 * Surfaces a request over HTTP can honestly claim. Both are the human's own
 * browser; `voice` and `telegram` do not reach the server this way.
 *
 * The surface is a LABEL, not an authorization input. It is the client's own
 * assertion and the server cannot check it, so nothing may ever branch on it
 * to decide what a request is allowed to do.
 */
const BROWSER_SURFACES = ['wall', 'phone'] as const;

/** The claimed surface, or `null` when it is not one a browser can be. */
function readBrowserSurface(claimed: unknown): UiActionSurface | null {
  const surface = claimed ?? 'wall';
  return isOneOf(surface, BROWSER_SURFACES) ? surface : null;
}

/**
 * Which display sent this (VW-521). Absent is valid and is the common case: `surface` says
 * `wall`, and more than one wall can stand in one house, so a client that wants its rows
 * tellable apart names itself and one that does not is no worse off than before.
 *
 * A LABEL, exactly as `surface` is. The server cannot check the name and nothing branches
 * on it; the only thing refused here is a string the audit trail could not usefully store.
 */
function readDeviceId(claimed: unknown): { deviceId?: string } | { error: string } {
  if (claimed === undefined || claimed === null) return {};
  if (!isUiActionDeviceId(claimed)) {
    return {
      error:
        `deviceId is up to ${UI_ACTION_DEVICE_ID_MAX_LENGTH} characters of letters, digits, ` +
        `'.', '_', ':' or '-', starting with a letter or digit`,
    };
  }
  return { deviceId: claimed };
}

/**
 * Read the envelope around an action's input. `actionId` is required and has
 * no server-side default: a client that cannot produce one cannot have retry
 * safety, and silently minting one here would hand it a guarantee it does not
 * have.
 *
 * ── Why the actor is not the client's to assert ──────────────────────────
 *
 * A request reaching this route came from a page in a browser on this machine
 * — that is what the VW-500 guard establishes. It is therefore a human tap, and
 * the actor is `user`. The coach and the tick do not arrive this way: they run
 * in-process and call `executeAudited` directly, stamping their own actor
 * there. So a body claiming `actor: 'coach'` is either a confused client or one
 * trying to file a human tap as an agent decision, and it is REFUSED rather
 * than honoured or silently downgraded. Without this the audit trail's actor
 * column would be forgeable by anyone holding the write token, which is a
 * weaker claim than an audit trail should make.
 *
 * The surface stays the client's to say, narrowed to the two browser surfaces:
 * wall and phone are both the owner's own browser and the server cannot tell
 * them apart, so nothing is gained by refusing the distinction and a later
 * read would lose it.
 */
function readActionRequest(
  name: string,
  body: Record<string, unknown>,
): ActionRequest | { error: string } {
  const actionId = body.actionId;
  if (typeof actionId !== 'string' || actionId.trim() === '') {
    return { error: 'actionId is required, and must be a non-empty string' };
  }
  if (body.actor !== undefined && body.actor !== 'user') {
    return {
      error: `an action over HTTP is a human tap and is recorded as 'user'; ${String(
        body.actor,
      )} cannot be claimed`,
    };
  }
  const surface = readBrowserSurface(body.surface);
  if (surface === null) {
    return { error: `a browser action is 'wall' or 'phone', not ${String(body.surface)}` };
  }
  const device = readDeviceId(body.deviceId);
  if ('error' in device) return device;
  return {
    name,
    actionId,
    actor: 'user',
    surface,
    ...device,
    ...(typeof body.flowId === 'string' ? { flowId: body.flowId } : {}),
    ...(typeof body.flowStep === 'string' ? { flowStep: body.flowStep } : {}),
    input: body.input ?? {},
  };
}

function isOneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value);
}

/** @see hasPlanStore — same narrowing, for the action audit methods. */
function hasActionStore(
  store: DashboardServerState['store'],
): store is DashboardServerState['store'] & ActionStore {
  return (
    typeof store.claimUiAction === 'function' &&
    typeof store.completeUiAction === 'function' &&
    'transaction' in store &&
    typeof store.transaction === 'function'
  );
}

/**
 * Route the plan-builder writes. Every branch resolves to a `plan-api.ts` call;
 * `PlanApiError.code` maps onto the HTTP status (`invalid_input` → 400,
 * `not_found` → 404) so the handlers never hand-roll a response shape.
 */
async function handlePlanMutation(
  req: IncomingMessage,
  res: ServerResponse,
  state: DashboardServerState,
  access: RequestAccess,
  route: PlanRoute,
): Promise<void> {
  if (!hasPlanStore(state.store)) {
    sendJson(res, 501, { error: 'plan_store_unavailable' });
    return;
  }
  let body: Record<string, unknown>;
  try {
    body = await readWriteBody(req, access);
  } catch (err) {
    sendJson(res, 400, { error: 'invalid_input', message: (err as Error).message });
    return;
  }
  const { store } = state;
  // `actionId` is the audit envelope's, never the plan payload's. Stripped so
  // `plan-api.ts` sees exactly the body it saw before this route was audited.
  const {
    actionId: submittedId,
    surface: submittedSurface,
    deviceId: submittedDeviceId,
    ...payload
  } = body;
  const surface = readBrowserSurface(submittedSurface);
  if (surface === null) {
    sendJson(res, 400, {
      error: 'invalid_input',
      message: `a browser action is 'wall' or 'phone', not ${String(submittedSurface)}`,
    });
    return;
  }
  const device = readDeviceId(submittedDeviceId);
  if ('error' in device) {
    sendJson(res, 400, { error: 'invalid_input', message: device.error });
    return;
  }
  const runOn = (planStore: typeof store): Promise<HandlerOutcome> =>
    runPlanRoute(
      planStore,
      liftUnitsSource({ store: planStore, exercises: state.exercises }),
      route,
      payload,
    );
  const actionName = PLAN_ROUTE_ACTION_NAMES[route.kind];
  const summaryJson = commandSummaryJson(actionName, payload);
  const { sessionId } = activeSessionContext(state);
  if (!hasActionStore(store)) {
    // No audit table (a test fake, an older store): the write still happens.
    // Degrading to an unaudited write is better than refusing the plan builder,
    // and every real store has the methods.
    sendPlanOutcome(res, await runOn(store));
    return;
  }
  const outcome = await executeAudited(
    {
      actionName,
      // A client that sends no id gets a minted one, which records the write
      // but buys NO retry safety: a retry mints another id and runs again.
      // The SPA sends its own; see `spa/api-client.ts`.
      actionId: typeof submittedId === 'string' ? submittedId : randomUUID(),
      // Forced, never read from the body: see `readActionRequest`.
      actor: 'user',
      surface,
      ...device,
      ...(summaryJson === undefined ? {} : { summaryJson }),
      ...(sessionId === undefined ? {} : { sessionId }),
      inputHash: hashInput({ route: route.kind, id: 'id' in route ? route.id : null, payload }),
      run: (tx) => runOn(tx),
    },
    { store, tools: state.actionTools ?? new Map(), now: () => new Date() },
  );
  await tellCoach(state, { name: actionName, surface, sessionId }, outcome);
  // The plan routes keep their ORIGINAL response shape — the plan-api payload,
  // not the action envelope — because the SPA reads it directly and this PR
  // does not change what any route returns.
  sendJson(res, outcome.status, outcome.body.result);
}

/** Audit names for the six plan routes. Not tools, so not in the allowlist. */
export const PLAN_ROUTE_ACTION_NAMES: Record<PlanRoute['kind'], string> = {
  createProgram: 'plan.program.create',
  createWorkout: 'plan.workout.create',
  createExercise: 'plan.exercise.create',
  reorderExercises: 'plan.exercise.reorder',
  updateExercise: 'plan.exercise.update',
  deleteExercise: 'plan.exercise.delete',
};

/** What a planned weight's reading needs. No card store reads as unreadable, never as no card. */
function liftUnitsSource(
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
        const cableEquivalent = state.exercises?.getById(id)?.cableEquivalent;
        return cableEquivalent === undefined ? undefined : { id, cableEquivalent };
      },
    },
  };
}

/** Run one plan route, mapping `PlanApiError` onto the status it always had. */
async function runPlanRoute(
  store: DashboardServerState['store'] & DashboardPlanStore,
  units: LiftUnitsSource,
  route: PlanRoute,
  body: Record<string, unknown>,
): Promise<HandlerOutcome> {
  try {
    switch (route.kind) {
      case 'createProgram':
        return created(await createProgramWithScaffold(store, body));
      case 'createWorkout':
        return created(await createWorkout(store, route.id, body));
      case 'createExercise':
        return created(await createPlannedExercise(store, units, route.id, body));
      case 'reorderExercises':
        return { ok: true, result: await reorderPlannedExercises(store, route.id, body) };
      case 'updateExercise':
        return { ok: true, result: await updatePlannedExercise(store, units, route.id, body) };
      case 'deleteExercise':
        return { ok: true, result: await deletePlannedExercise(store, route.id) };
    }
  } catch (err) {
    if (err instanceof PlanApiError) {
      return {
        ok: false,
        code: err.code,
        result: {
          error: err.code,
          message: err.message,
          ...(err.field !== undefined ? { field: err.field } : {}),
        },
        errorStatus: err.code === 'not_found' ? 404 : 400,
      };
    }
    throw err;
  }
}

function created(result: unknown): HandlerOutcome {
  return { ok: true, result, okStatus: 201 };
}

function sendPlanOutcome(res: ServerResponse, outcome: HandlerOutcome): void {
  const status = outcome.ok ? (outcome.okStatus ?? 200) : (outcome.errorStatus ?? 400);
  sendJson(res, status, outcome.result);
}

/** The HTTP verbs the plan-write surface answers. */
export type PlanMutationMethod = 'POST' | 'PATCH' | 'DELETE';

type PlanRoute =
  | { kind: 'createProgram' }
  | {
      kind:
        | 'createWorkout'
        | 'createExercise'
        | 'reorderExercises'
        | 'updateExercise'
        | 'deleteExercise';
      id: string;
    };

/** `/api/actions/:name`. Carries the method so `handleAction` can answer 405. */
interface ActionRoute {
  kind: 'action';
  method: PlanMutationMethod;
  name: string;
}

interface RestRoute {
  kind: 'rest';
  name: RestActionName;
}

interface ControlRoute {
  kind: 'control';
  name: typeof RELEASE_LOAD_ACTION;
}

interface CommandRoute {
  kind: 'command';
  name: ControlCommand['name'];
  command: ControlCommand;
}

type WriteRoute = ActionRoute | RestRoute | ControlRoute | CommandRoute | PlanRoute;

/** The one path → route match every write goes through. Null means no match. */
function matchWriteRoute(
  method: PlanMutationMethod,
  pathname: string,
  screenControl: DashboardControl | undefined,
): WriteRoute | null {
  const action = /^\/api\/actions\/([^/]+)$/.exec(pathname);
  if (action !== null) return { kind: 'action', method, name: decodeURIComponent(action[1]) };
  const rest = method === 'POST' ? matchRestRoute(pathname) : null;
  if (rest !== null) return { kind: 'rest', name: rest };
  const control = method === 'POST' ? matchControlRoute(pathname) : null;
  if (control !== null) return { kind: 'control', name: control };
  const command = method === 'POST' ? screenControl?.commands.commandAt(pathname) : null;
  if (command) return { kind: 'command', name: command.name, command };
  return matchPlanRoute(method, pathname);
}

/** Path → route match for the six plan-write endpoints. Null means no match. */
function matchPlanRoute(method: PlanMutationMethod, pathname: string): PlanRoute | null {
  const exerciseId = /^\/api\/plan\/exercises\/([^/]+)$/.exec(pathname);
  if (method === 'PATCH') {
    return exerciseId === null
      ? null
      : { kind: 'updateExercise', id: decodeURIComponent(exerciseId[1]) };
  }
  if (method === 'DELETE') {
    return exerciseId === null
      ? null
      : { kind: 'deleteExercise', id: decodeURIComponent(exerciseId[1]) };
  }
  if (pathname === '/api/plan/programs') return { kind: 'createProgram' };
  const workout = /^\/api\/plan\/programs\/([^/]+)\/workouts$/.exec(pathname);
  if (workout !== null) return { kind: 'createWorkout', id: decodeURIComponent(workout[1]) };
  const exercise = /^\/api\/plan\/templates\/([^/]+)\/exercises$/.exec(pathname);
  if (exercise !== null) return { kind: 'createExercise', id: decodeURIComponent(exercise[1]) };
  const reorder = /^\/api\/plan\/templates\/([^/]+)\/reorder$/.exec(pathname);
  if (reorder !== null) return { kind: 'reorderExercises', id: decodeURIComponent(reorder[1]) };
  return null;
}

/** `ui_actions.surface` has no tablet value; `deviceId` tells an iPad from the wall. */
const DEVICE_SURFACES: Readonly<Record<DeviceKind, UiActionSurface>> = {
  phone: 'phone',
  ipad: 'wall',
};

/**
 * The body of a write route. On the remote listener the surface and device come
 * from the pairing, replacing whatever the body claimed, so the audit row can be
 * trusted (VW-854).
 */
async function readWriteBody(
  req: IncomingMessage,
  access: RequestAccess,
): Promise<Record<string, unknown>> {
  const body = await readJsonBody(req);
  if (access.via === 'loopback') return body;
  return { ...body, ...tapSource(access) };
}

/**
 * Read and parse a JSON request body. An empty body is `{}` — every write route
 * validates its own required fields, so "missing name" reads the same whether
 * the client sent nothing or sent `{}`.
 */
export async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    size += buf.length;
    if (size > MAX_BODY_BYTES) throw new Error('request body too large');
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (raw === '') return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('request body is not valid JSON');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('request body must be a JSON object');
  }
  return parsed as Record<string, unknown>;
}

/** SSE keepalive cadence (~1 Hz). Doubles as the client's stream-staleness clock. */
const STREAM_HEARTBEAT_MS = 1000;

/**
 * `GET /api/stream` — the VMCP-01.59 Server-Sent Events endpoint. Registers the
 * response as a subscriber on the live-signal hub and streams `phase` /
 * `phaseflip` / `rep` / `set` / `isometric` / `isometric_result` events plus a ~1 Hz
 * `hb` keepalive, in `text/event-stream`.
 *
 * Structural push (VMCP-03.04): each `set` lifecycle boundary — the structural
 * transition the dashboard cares about (session/set start & end) — also pushes a
 * `snapshot` event carrying the fresh authoritative snapshot + its `rev`, so the
 * client reflects structure changes immediately instead of waiting for the (now
 * slow, ~2 s) reconciliation poll. The poll stays the correctness backstop;
 * losing the stream only costs latency on those transitions, never data.
 *
 * A `rest` event (VW-1128) pushes one too, so every open screen shows a +30 s or a skip. So does
 * `stopping` (VW-1281): it is the last thing a screen hears before the server ends.
 *
 * Multi-client-safe (the hub's subscriber set costs nothing) and self-cleaning:
 * the heartbeat timer and hub subscription are torn down when the socket
 * closes. Fitness-units-only payloads — no protocol data crosses the wire
 * (NF-07). When no hub is wired the stream is still valid, just heartbeat-only.
 */
function serveStream(res: ServerResponse, state: DashboardServerState): void {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-store',
    connection: 'keep-alive',
  });
  // `retry:` hints the browser's EventSource auto-reconnect backoff (3 s).
  res.write('retry: 3000\n\n');
  writeSseEvent(res, 'hb', { t: Date.now() });
  // VW-70: replay the current authoritative snapshot immediately on connect so a
  // late-joining or reconnecting client catches up on the active set AND the
  // session's completed sets without waiting for the next `set` boundary — SSE
  // has no event backlog, so without this a client that connects between sets
  // sees only heartbeats until the next set starts.
  pushSnapshot(res, state);

  const unsubscribe = state.liveSignals?.subscribe((event) => {
    // Verbatim forwarder. The originating slot (VW-48) is already a field ON
    // the payload — stamped by `LiveSignalEmitter` — so there is nothing to
    // merge here, and no way for a future signal field to go missing because
    // someone forgot to add it to a per-event-type merge. Additive for existing
    // single-Voltra clients (`live-stream.ts`), which JSON.parse the body and
    // simply ignore the extra `slot` key; a dual-aware client demuxes on it.
    writeSseEvent(res, event.type, event.data);
    // A set lifecycle boundary is a structural transition: push the fresh
    // snapshot so the client updates structure without waiting for the poll.
    if (event.type === 'set' || event.type === 'rest' || event.type === 'stopping') {
      pushSnapshot(res, state);
    }
  });
  const heartbeat = setInterval(() => {
    writeSseEvent(res, 'hb', { t: Date.now() });
  }, STREAM_HEARTBEAT_MS);
  // Don't let the keepalive timer hold the event loop / process open.
  heartbeat.unref?.();

  res.on('close', () => {
    clearInterval(heartbeat);
    unsubscribe?.();
  });
}

/** Serialize one SSE frame: a named `event:` plus its JSON `data:` payload. */
function writeSseEvent(res: ServerResponse, event: string, data: unknown): void {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

/**
 * Fire-and-forget a `snapshot` SSE push. `buildSnapshotWithRev` is async (the
 * VW-275 setup-card lookup), but the stream itself is not — a socket-open
 * callback returns immediately and this write lands whenever the snapshot
 * resolves, same as any other out-of-band push on this connection.
 */
function pushSnapshot(res: ServerResponse, state: DashboardServerState): void {
  void buildSnapshotWithRev(state).then((snapshot) => writeSseEvent(res, 'snapshot', snapshot));
}

/** The synchronous slice of `buildSnapshotWithRev` — everything but the setup-card lookup. */
interface GatheredSnapshotState {
  devices: DeviceEntry[];
  session: ActiveSession | undefined;
  activeSet: SnapshotSet | undefined;
  completedSets: SnapshotCompletedSet[];
  activeExercise: ReturnType<NonNullable<DashboardServerState['exercises']>['getById']>;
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
function gatherSnapshotState(state: DashboardServerState): GatheredSnapshotState {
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
  state: DashboardServerState,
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
  state: DashboardServerState,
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
  state: DashboardServerState,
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
  state: DashboardServerState,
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
  state: DashboardServerState,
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
  state: DashboardServerState,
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
  state: DashboardServerState,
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
  state: DashboardServerState,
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
  store: DashboardServerState['store'],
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
type RevSnapshot = SnapshotResponse & { rev: number };

async function buildSnapshotWithRev(state: DashboardServerState): Promise<RevSnapshot> {
  const gathered = gatherSnapshotState(state);
  const rev = ++snapshotRev;
  const control = state.control?.level ?? 'off';
  // Both before any wait, so they are as old as the live state above.
  const freshness = snapshotFreshness(state);
  const remembered = state.rememberedLoads?.() ?? [];
  const { isStopping, mayLeaveLoadOn } = state;
  const mayBeLoaded = remembered.length > 0 || state.control?.mayBeLoaded();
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

function snapshotFreshness({ control, slots }: DashboardServerState): Freshness | undefined {
  return control && readFreshness(slots.values(), control.bootId, Date.now());
}

async function fetchHistory(
  state: DashboardServerState,
  url: URL,
): Promise<readonly StoredSession[]> {
  const limit = parseLimit(url.searchParams.get('limit'));
  const sessions = await state.store.listSessions({
    sort: 'startedAt:desc',
    limit,
    offset: 0,
  });
  return buildHistoryView({ sessions });
}

/**
 * The active exercise's prescription, when the live session is attached to a
 * plan (plan.attach_to_session): a whole workout template, or one planned
 * exercise. The first assignment covering the active exercise wins, as in
 * `findPlannedExerciseForSession`. With no attachment covering it, the targets
 * are derived from the lifter's last training session of the exercise and
 * labelled `derived` (VW-642). Returns null when the plan store isn't
 * available, no session/exercise is active, or neither source knows anything.
 * Plan metadata only (NF-07).
 */
async function fetchSessionPlan(state: DashboardServerState): Promise<PrescriptionView | null> {
  const { store } = state;
  if (
    store.getAssignmentsForSession === undefined ||
    store.getPlannedExercisesForTemplate === undefined
  ) {
    return null;
  }
  const live = findLiveSessionForPlan(state);
  if (live === undefined) return null;
  const { session, exerciseId } = live;
  const attached = await resolveAttachedPlan(store, session.sessionId, exerciseId);
  if (attached === undefined) return fetchDerivedPrescription(state, live);
  // VW-669: the tier signal is the owner's; a guest or partner on the cable gets no tier.
  const tier = live.lifter === undefined ? await readTierView(store) : undefined;
  const rows: SessionPlanRows = {
    activeExerciseId: exerciseId,
    match: attached.match,
    planned: attached.planned,
    liftUnits: await readLifts(liftUnitsSource(state), attached.planned),
    title: await resolveSessionTitle(store, attached.match.workoutTemplateId),
    ...(tier !== undefined && { tier }),
  };
  return buildSessionPlanView(rows, state.exercises);
}

/** The live session a prescription is for; `lifter` absent means the owner is lifting. */
interface LiveSessionForPlan {
  session: ActiveSession;
  exerciseId: string;
  lifter?: string;
}

/** The first slot's open session with an active exercise, and who is lifting on it. */
function findLiveSessionForPlan(state: DashboardServerState): LiveSessionForPlan | undefined {
  for (const [, slot] of state.slots) {
    const session = slot.live.snapshotSession();
    if (session === undefined) continue;
    if (session.exerciseId === undefined) return undefined;
    const lifter = slot.live.snapshotSet()?.lifter ?? session.lifter;
    return { session, exerciseId: session.exerciseId, ...(lifter !== undefined && { lifter }) };
  }
  return undefined;
}

/** Every slot's open session id: none of them is "last time" (VW-642). */
function openSessionIds(state: DashboardServerState): string[] {
  const ids: string[] = [];
  for (const [, slot] of state.slots) {
    const session = slot.live.snapshotSession();
    if (session !== undefined) ids.push(session.sessionId);
  }
  return ids;
}

/**
 * Last time's targets for the live exercise (VW-642): this lifter's most recent
 * training session of it, before the live one and excluding every open session.
 * A guest reads only the guest's history and the owner only the owner's.
 */
async function fetchDerivedPrescription(
  state: DashboardServerState,
  live: LiveSessionForPlan,
): Promise<PrescriptionView | null> {
  const { store } = state;
  const { getMostRecentSessionIdForExercise, getSession, getSetsForSession } = store;
  if (!getMostRecentSessionIdForExercise || !getSession || !getSetsForSession) return null;
  const { session, exerciseId, lifter } = live;
  const lastId = await getMostRecentSessionIdForExercise.call(store, {
    userId: LOCAL_USER_ID,
    exerciseId,
    ...(lifter !== undefined && { lifter }),
    excludeSessionIds: openSessionIds(state),
    startedBefore: session.startedAt,
  });
  if (lastId === null) return null;
  const last = await getSession.call(store, lastId);
  if (last === undefined) return null;
  const sessionSets = await getSetsForSession.call(store, lastId);
  const sets = scopeSetsToLifter(scopeSessionSetsToExerciseId(sessionSets, exerciseId), lifter);
  const card = await statedCardCoupling(store, { userId: LOCAL_USER_ID, exerciseId });
  const targets = deriveExerciseTargets(lastTimeEfforts(sets, card));
  if (targets === null) return null;
  return buildDerivedPrescriptionView(
    {
      activeExerciseId: exerciseId,
      targets,
      derivedFromStartedAt: last.startedAt,
      today: localDate(session.startedAt),
    },
    state.exercises,
  );
}

/** The planned row covering `exerciseId` and the rail it sits in: its whole template, or itself alone. */
async function resolveAttachedPlan(
  store: DashboardServerState['store'],
  sessionId: string,
  exerciseId: string,
): Promise<
  { match: StoredPlannedExercise; planned: readonly StoredPlannedExercise[] } | undefined
> {
  if (
    store.getAssignmentsForSession === undefined ||
    store.getPlannedExercisesForTemplate === undefined
  ) {
    return undefined;
  }
  for (const assignment of await store.getAssignmentsForSession(sessionId)) {
    if (assignment.workoutTemplateId !== undefined) {
      const planned = await store.getPlannedExercisesForTemplate(assignment.workoutTemplateId);
      const match = planned.find((p) => p.exerciseId === exerciseId);
      if (match !== undefined) return { match, planned };
    } else if (assignment.plannedExerciseId !== undefined && store.getPlannedExercise) {
      const match = await store.getPlannedExercise(assignment.plannedExerciseId);
      if (match?.exerciseId === exerciseId) return { match, planned: [match] };
    }
  }
  return undefined;
}

/** @see hasPlanStore — same narrowing, for the tier read on the plan channel (VW-668). */
function hasTierStore(
  store: DashboardServerState['store'],
): store is DashboardServerState['store'] & TierSignalState['store'] {
  return (
    typeof store.getTrainingProfile === 'function' &&
    typeof store.listTrainingDayInstants === 'function' &&
    typeof store.getSessionDateSpan === 'function' &&
    typeof store.listSessionReviewRows === 'function'
  );
}

/** The tier signal as of now; fails soft, so a tier-read error never blanks the prescription. */
async function readTierView(store: DashboardServerState['store']): Promise<TierView | undefined> {
  if (!hasTierStore(store)) return undefined;
  try {
    const { tier, confidence, source } = await getTierSignal({ store });
    return { tier, confidence, source };
  } catch (err) {
    log.debug('session-plan: tier read failed; omitting the tier', err);
    return undefined;
  }
}

/**
 * Walk the template → week → block chain (VW-43) and compose the session title.
 * Each hop is optional on the store slice and each lookup can miss — either yields
 * null, never a fabricated title.
 */
async function resolveSessionTitle(
  store: DashboardServerState['store'],
  workoutTemplateId: string,
): Promise<string | null> {
  if (
    store.getWorkoutTemplate === undefined ||
    store.getTrainingWeek === undefined ||
    store.getTrainingBlock === undefined
  ) {
    return null;
  }
  const template = await store.getWorkoutTemplate(workoutTemplateId);
  if (template === undefined) return null;
  const week = await store.getTrainingWeek(template.weekId);
  const block = week === undefined ? undefined : await store.getTrainingBlock(week.blockId);
  return composeSessionTitle({
    templateName: template.name,
    blockName: block?.name,
    focus: block?.focus,
  });
}

function parseLimit(raw: string | null): number {
  if (raw === null || raw === '') return HISTORY_DEFAULT_LIMIT;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return HISTORY_DEFAULT_LIMIT;
  if (parsed > HISTORY_MAX_LIMIT) return HISTORY_MAX_LIMIT;
  return parsed;
}

/** `?limit=`-style query parse with no hard cap — absent/invalid falls back to `fallback`. */
function parsePositiveInt(raw: string | null, fallback: number): number {
  if (raw === null || raw === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return parsed;
}

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
  });
  res.end(text);
}

export function sendHtml(res: ServerResponse, status: number, body: string): void {
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
}

/**
 * Directory holding the vite-built Phase 0 SPA bundle (VMCP-01.44). Populated by
 * `npm run build:dashboard`. Resolved relative to this compiled module
 * (`dist/dashboard/server.js` → `dist/spa`) so it works from the published dist.
 */
const SPA_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'spa');

/** Shown at `/app` when the SPA hasn't been built yet (no `dist/spa`). */
const SPA_NOT_BUILT_HTML =
  '<!doctype html><meta charset="utf-8"><title>SPA not built</title>' +
  '<body style="font-family:system-ui;background:#101010;color:#f3f4f6;padding:32px">' +
  '<h1>Dashboard SPA not built</h1>' +
  '<p>Run <code>npm run build:dashboard</code> to generate <code>dist/spa</code>, then reload.</p>';

function serveSpaIndex(res: ServerResponse, writeToken: string): void {
  try {
    const html = readFileSync(join(SPA_DIR, 'index.html'), 'utf8');
    // `sendHtml` already sets `cache-control: no-store`, which is what keeps
    // the token out of a shared cache or a saved page.
    sendHtml(res, 200, injectWriteToken(html, writeToken));
  } catch {
    sendHtml(res, 503, SPA_NOT_BUILT_HTML);
  }
}

/** `node:http` types a repeated header as `string[]`; a repeat is never valid here. */
function headerValue(raw: string | string[] | undefined): string | undefined {
  return Array.isArray(raw) ? undefined : raw;
}

export function serveSpaAsset(res: ServerResponse, pathname: string): void {
  const relative = pathname.slice('/app/'.length);
  const target = normalize(join(SPA_DIR, relative));
  // Path-traversal guard: the resolved file must stay inside SPA_DIR.
  if (target !== SPA_DIR && !target.startsWith(SPA_DIR + sep)) {
    sendJson(res, 404, { error: 'not_found' });
    return;
  }
  try {
    sendAsset(res, readFileSync(target), contentTypeFor(target));
  } catch {
    sendJson(res, 404, { error: 'not_found' });
  }
}

function sendAsset(res: ServerResponse, body: Buffer, contentType: string): void {
  res.writeHead(200, {
    'content-type': contentType,
    'content-length': body.length,
    'cache-control': 'no-store',
  });
  res.end(body);
}

function contentTypeFor(filePath: string): string {
  switch (extname(filePath)) {
    case '.js':
      return 'text/javascript; charset=utf-8';
    case '.css':
      return 'text/css; charset=utf-8';
    case '.html':
      return 'text/html; charset=utf-8';
    case '.json':
    case '.map':
      return 'application/json; charset=utf-8';
    case '.svg':
      return 'image/svg+xml';
    case '.png':
      return 'image/png';
    case '.webmanifest':
      return 'application/manifest+json; charset=utf-8';
    case '.woff2':
      return 'font/woff2';
    default:
      return 'application/octet-stream';
  }
}

interface PackageJsonShape {
  name?: string;
  version?: string;
}

/**
 * Walk up from this module to find voltras-mcp's `package.json` and return
 * its `version`. Mirrors the lookup in `tools/server-tools.ts` — duplicated
 * intentionally so the dashboard module has no dependency on the tool layer.
 */
function readVoltrasMcpVersion(): string {
  try {
    const here = fileURLToPath(import.meta.url);
    let dir = dirname(here);
    for (let i = 0; i < 6; i += 1) {
      const candidate = join(dir, 'package.json');
      try {
        const body = readFileSync(candidate, 'utf8');
        const parsed = JSON.parse(body) as PackageJsonShape;
        if (parsed.name === 'voltras-mcp' && typeof parsed.version === 'string') {
          return parsed.version;
        }
      } catch {
        // not a manifest — keep walking
      }
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  } catch {
    // fall through
  }
  return 'unknown';
}

const VMCP_VERSION = readVoltrasMcpVersion();
