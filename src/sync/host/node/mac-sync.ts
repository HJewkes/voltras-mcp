// Sync on this server (VW-1304). Off unless a server address and a key are set, and then nothing
// here runs: no timer, no request, no change to the store.

import { log } from '../../../logger.js';
import { type AfterSessionEnd } from '../../../state/after-session-end.js';
import { type ServerState } from '../../../state/server-state.js';
import { type SqlDriver } from '../../../store/driver.js';
import { SqliteSessionStore } from '../../../store/sqlite-store.js';
import { sha256Hex } from '../../../host/hash.js';
import { type ParkedList, type SyncServer } from '../../engine/ports.js';
import { WORKOUT_RULES } from '../../engine/rules.js';
import { StopRun } from '../../engine/run.js';
import { createSyncEngine, syncedKind, type SyncedKind } from '../../engine/sync.js';
import { RIG_RULES } from '../../rig/rules.js';
import { rederive } from '../../store/rederive.js';
import { RigSyncStore } from '../../store/rig-store.js';
import { WorkoutSyncStore } from '../../store/workout-store.js';
import { createHttpSyncServer, readServerAddress } from './http-sync-server.js';
import { isWorkoutOpen } from './open-workout.js';
import { readSyncKey, type KeyProblem } from './sync-key.js';
import { SyncRunner, type SyncTiming } from './sync-runner.js';

/** For tests only. No setting leads here. */
export interface MacSyncTestOptions {
  readonly timing?: SyncTiming;
  /** Syncs a store filled on practice units, which the server would keep for good. */
  readonly practiceToo?: boolean;
}

/** The hook at the start. Returns at once; a failure leaves sync off and the server running. */
export function startMacSync(
  state: ServerState,
  { timing, practiceToo = false }: MacSyncTestOptions = {},
): SyncRunner | undefined {
  try {
    const server = readServer(state, practiceToo);
    if (server === undefined || !(state.store instanceof SqliteSessionStore)) return undefined;
    const { kinds, parked, isOpen } = openKinds(state, state.store);
    const engine = createSyncEngine({
      kinds,
      parked,
      server: onlyBetweenWorkouts(server, isOpen),
      sha256: sha256Hex,
    });
    const runner = new SyncRunner(engine, timing);
    state.sync = runner;
    log.info('sync is on');
    return runner;
  } catch (error) {
    log.warn('sync could not start and stays off', error);
    return undefined;
  }
}

/** The hook at a session's end. It only makes the next run come sooner. */
export const nudgeSync: AfterSessionEnd = (state) => {
  state.sync?.nudge();
  return Promise.resolve();
};

function readServer({ config }: ServerState, practiceToo: boolean): SyncServer | undefined {
  if (config.syncServer === undefined) return undefined;
  if (config.adapter === 'mock' && !practiceToo) {
    log.info('sync is off: practice units are in use');
    return undefined;
  }
  const origin = readServerAddress(config.syncServer);
  if (origin === null) {
    log.warn('sync is off: VMCP_SYNC_SERVER is not an https address');
    return undefined;
  }
  const credential = readSyncKey(config.syncKeyPath);
  if (typeof credential === 'string') {
    log.warn(`sync is off: ${KEY_PROBLEMS[credential]}`);
    return undefined;
  }
  return createHttpSyncServer({ origin, credential });
}

const KEY_PROBLEMS: Readonly<Record<KeyProblem, string>> = {
  missing: 'there is no key file; pair this computer first',
  readable_by_others: 'other users can read the key file; make it readable by you only',
  not_a_key: 'the key file does not hold a key',
};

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
    // One line for each kind this server syncs.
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
