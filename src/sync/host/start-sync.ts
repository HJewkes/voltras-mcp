// Sync on one device, whatever its host (VW-1304): the real store, the real server and the kinds of
// document, put together. The host brings the key and decides when to start and stop.

import { sha256Hex } from '../../host/hash.js';
import { type ServerState } from '../../state/server-state.js';
import { type SqlDriver } from '../../store/driver.js';
import { type SqliteSessionStore } from '../../store/sqlite-store.js';
import { type DeviceCredential } from '../device-auth.js';
import { type ParkedList, type SyncServer } from '../engine/ports.js';
import { WORKOUT_RULES } from '../engine/rules.js';
import { StopRun } from '../engine/run.js';
import { createSyncEngine, syncedKind, type SyncedKind } from '../engine/sync.js';
import { RIG_RULES } from '../rig/rules.js';
import { rederive } from '../store/rederive.js';
import { RigSyncStore } from '../store/rig-store.js';
import { WorkoutSyncStore } from '../store/workout-store.js';
import { createHttpSyncServer } from './http-sync-server.js';
import { isWorkoutOpen } from './open-workout.js';
import { SyncRunner, type SyncRunnerOptions } from './sync-runner.js';

export interface SyncSetup {
  readonly origin: string;
  readonly credential: DeviceCredential;
}

export function startSync(
  state: ServerState,
  store: SqliteSessionStore,
  setup: SyncSetup,
  options: SyncRunnerOptions,
): SyncRunner {
  const { kinds, parked, isOpen } = openKinds(state, store);
  const server = onlyBetweenWorkouts(createHttpSyncServer(setup), isOpen);
  return new SyncRunner(createSyncEngine({ kinds, parked, server, sha256: sha256Hex }), options);
}

interface OpenKinds {
  readonly kinds: readonly SyncedKind[];
  readonly parked: ParkedList;
  readonly isOpen: () => Promise<boolean>;
}

function openKinds(state: ServerState, store: SqliteSessionStore): OpenKinds {
  const base = {
    store,
    isWorkoutOpen: (db: SqlDriver) => isWorkoutOpen(state, db, new Date()),
  };
  const workouts = new WorkoutSyncStore({
    ...base,
    rederive: async (exerciseIds) => {
      for (const id of exerciseIds) {
        // The store asks again for all of them when this stops early.
        if (await isOpen()) throw new StopRun('workout_open');
        await rederive(store, [id]);
      }
    },
  });
  const isOpen = (): Promise<boolean> => workouts.isWorkoutOpen();
  return {
    // One line for each kind that syncs.
    kinds: [syncedKind(WORKOUT_RULES, workouts), syncedKind(RIG_RULES, new RigSyncStore(base))],
    parked: workouts,
    isOpen,
  };
}

/** Ends the run before its next request when a workout has started since the last one. */
function onlyBetweenWorkouts(server: SyncServer, isOpen: () => Promise<boolean>): SyncServer {
  const ask = async <Reply>(request: () => Promise<Reply>): Promise<Reply> => {
    if (await isOpen()) throw new StopRun('workout_open');
    return request();
  };
  return {
    deviceId: server.deviceId,
    push: (push) => ask(() => server.push(push)),
    changes: (after) => ask(() => server.changes(after)),
    version: (versionId) => ask(() => server.version(versionId)),
    documents: () => ask(() => server.documents()),
  };
}
