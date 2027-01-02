// Sync on this server (VW-1304). Off unless a server address and a key are set, and then nothing
// here runs: no timer, no request, no change to the store.

import { log } from '../../../logger.js';
import { type AfterSessionEnd } from '../../../state/after-session-end.js';
import { type ServerState } from '../../../state/server-state.js';
import { SqliteSessionStore } from '../../../store/sqlite-store.js';
import { lastRunPath, noteRun } from '../last-run.js';
import { startSync, type SyncSetup } from '../start-sync.js';
import { type SyncRunner, type SyncTiming } from '../sync-runner.js';
import { readSyncKey } from './sync-key.js';
import { OFF_REASONS, readSyncSetup, type OffReason } from './sync-setup.js';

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
    const runner = startSync(state, state.store, setup, {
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
