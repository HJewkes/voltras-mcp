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
import { createHttpSyncServer } from './http-sync-server.js';
import { isWorkoutOpen } from './open-workout.js';
import { lastRunPath, noteRun } from './last-run.js';
import { readSyncKey } from './sync-key.js';
import { SyncRunner, type SyncTiming } from './sync-runner.js';
import { OFF_REASONS, readSyncSetup, type OffReason, type SyncSetup } from './sync-setup.js';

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
    const setup = readSyncSetup(state.config, practiceToo);
    if (typeof setup === 'string') return sayOff(setup);
    if (!(state.store instanceof SqliteSessionStore)) return undefined;
    const { kinds, parked, isOpen } = openKinds(state, state.store);
    const engine = createSyncEngine({
      kinds,
      parked,
      server: onlyBetweenWorkouts(createHttpSyncServer(setup), isOpen),
      sha256: sha256Hex,
    });
    const runner = new SyncRunner(engine, {
      timing,
      isPaired: () => stillPaired(state.config.syncKeyPath, setup),
      noteRun: (outcome) => noteRun(lastRunPath(state.config.syncKeyPath), outcome, new Date()),
    });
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

/** Most people never set sync up, and then the log does not mention it. */
function sayOff(reason: OffReason): undefined {
  if (reason === 'no_address') return;
  const say = reason === 'practice' ? log.info : log.warn;
  say(`sync is off: ${OFF_REASONS[reason]}`);
}

/** False once the command line has unpaired this computer, or paired it again. */
function stillPaired(keyPath: string, { origin, credential }: SyncSetup): boolean {
  const key = readSyncKey(keyPath, origin);
  return typeof key !== 'string' && key.deviceKey === credential.deviceKey;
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
