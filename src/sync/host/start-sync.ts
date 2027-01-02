// Sync on one device, whatever its host (VW-1304): the real store, the real server and the kinds of
// document, put together. The host brings the key and decides when to start and stop.

import { sha256Hex } from '../../host/hash.js';
import { type ServerState } from '../../state/server-state.js';
import { type SqlDriver } from '../../store/driver.js';
import { type SqliteSessionStore } from '../../store/sqlite-store.js';
import { type DeviceCredential } from '../device-auth.js';
import { type SyncServer } from '../engine/ports.js';
import { WORKOUT_RULES } from '../engine/rules.js';
import { StopRun } from '../engine/run.js';
import { createSyncEngine, syncedKind, type SyncedKind } from '../engine/sync.js';
import { PLAN_RULES } from '../plan/rules.js';
import { RIG_RULES } from '../rig/rules.js';
import { PlanSyncStore } from '../store/plan-store.js';
import { rederive } from '../store/rederive.js';
import { RigSyncStore } from '../store/rig-store.js';
import { WorkoutSyncStore } from '../store/workout-store.js';
import { createHttpSyncServer, type Fetch } from './http-sync-server.js';
import { isWorkoutOpen } from './open-workout.js';
import { SyncRunner, type SyncRunnerOptions } from './sync-runner.js';

export interface SyncSetup {
  readonly origin: string;
  readonly credential: DeviceCredential;
}

export interface StartSyncOptions extends Omit<SyncRunnerOptions, 'cutOff'> {
  /** See `SyncParts`. */
  readonly fetchOnly?: boolean;
  readonly fetch?: Fetch | undefined;
}

export function startSync(
  state: ServerState,
  store: SqliteSessionStore,
  setup: SyncSetup,
  { fetchOnly = false, fetch, ...options }: StartSyncOptions,
): SyncRunner {
  const cut = new AbortController();
  const mayGoOn = async (): Promise<void> => {
    if (cut.signal.aborted) throw new StopRun('stopped');
    if (await workouts.isWorkoutOpen()) throw new StopRun('workout_open');
  };
  const { kinds, workouts } = openKinds(state, store, mayGoOn);
  const http = createHttpSyncServer({ ...setup, signal: cut.signal, ...(fetch && { fetch }) });
  const engine = createSyncEngine({
    kinds,
    parked: workouts,
    server: askFirst(http, mayGoOn, cut.signal),
    sha256: sha256Hex,
    fetchOnly,
  });
  return new SyncRunner(engine, { ...options, cutOff: () => cut.abort() });
}

interface OpenKinds {
  readonly kinds: readonly SyncedKind[];
  /** Also holds the parked documents of every kind. */
  readonly workouts: WorkoutSyncStore;
}

function openKinds(
  state: ServerState,
  store: SqliteSessionStore,
  mayGoOn: () => Promise<void>,
): OpenKinds {
  const base = {
    store,
    isWorkoutOpen: (db: SqlDriver) => isWorkoutOpen(state, db, new Date()),
  };
  const workouts = new WorkoutSyncStore({
    ...base,
    rederive: async (exerciseIds) => {
      for (const id of exerciseIds) {
        // The store asks again for all of them when this stops early.
        await mayGoOn();
        await rederive(store, [id]);
      }
    },
  });
  return {
    // One line for each kind that syncs.
    kinds: [
      syncedKind(WORKOUT_RULES, workouts),
      syncedKind(RIG_RULES, new RigSyncStore(base)),
      syncedKind(PLAN_RULES, new PlanSyncStore(base)),
    ],
    workouts,
  };
}

/** Ends the run before its next request when a workout was started, or the host has cut it off. */
function askFirst(
  server: SyncServer,
  mayGoOn: () => Promise<void>,
  cutOff: AbortSignal,
): SyncServer {
  const ask = async <Reply>(request: () => Promise<Reply>): Promise<Reply> => {
    await mayGoOn();
    try {
      return await request();
    } catch (error) {
      // The server is not to blame for a request that was cut off.
      throw cutOff.aborted ? new StopRun('stopped') : error;
    }
  };
  return {
    deviceId: server.deviceId,
    push: (push) => ask(() => server.push(push)),
    changes: (after) => ask(() => server.changes(after)),
    version: (versionId) => ask(() => server.version(versionId)),
    documents: () => ask(() => server.documents()),
  };
}
