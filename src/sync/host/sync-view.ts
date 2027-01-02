// What a page shows about sync (VW-1304): short texts, and nothing to work out. It never holds the
// key. The longer texts of the command line are in `src/sync-command.ts`.

import { type Waiting } from '../store/waiting.js';
import { type LastRun } from './last-run.js';

export interface SyncFacts {
  /** The address of the server this device is paired with. */
  readonly server: string | null;
  /** False when the device would not give or keep the key. */
  readonly canKeepKey: boolean;
  /** On practice units: takes in what others sent, and sends nothing. */
  readonly fetchOnly: boolean;
  readonly lastRun: LastRun | null;
  /** `null` while the store is closed. */
  readonly stored: StoredFacts | null;
  /** True once a run has got everything since sync was last started. */
  readonly isUpToDate: boolean;
}

export interface StoredFacts {
  readonly waiting: Waiting;
  /** Documents that arrived and could not be shown yet. */
  readonly parked: number;
  /** True when this device has ever synced, with this server or another. */
  readonly hasSynced: boolean;
}

export interface SyncView {
  readonly isOn: boolean;
  /** On or off, and why. */
  readonly status: string;
  readonly server: string | null;
  readonly lastSync: string;
  /** What kept the last run from getting everything done. */
  readonly problem: string | null;
  readonly waiting: string | null;
  /** Show it with every list of workouts. */
  readonly listNote: string | null;
}

export const INCOMPLETE = 'This list may be incomplete.';

const PROBLEMS: Readonly<Record<Exclude<LastRun['outcome'], 'done'>, string>> = {
  workout_open: 'A workout is open, so sync waits.',
  unreachable: 'The server cannot be reached.',
  unauthorized: 'The server does not accept the key. Pair this device again.',
  server_error: 'The server failed.',
  server_changed: 'The server was replaced. The next sync goes on.',
  failed: 'The last sync failed. It will try again.',
};

export function syncView(facts: SyncFacts): SyncView {
  const { server, lastRun, stored } = facts;
  const isOn = server !== null;
  return {
    isOn,
    status: statusOf(facts),
    server,
    lastSync: `Last sync: ${lastRun?.doneAt == null ? 'none yet' : asTime(lastRun.doneAt)}`,
    problem:
      !isOn || lastRun === null || lastRun.outcome === 'done' ? null : PROBLEMS[lastRun.outcome],
    waiting: stored === null ? null : waitingText(stored.waiting),
    listNote: mayBeIncomplete(facts) ? INCOMPLETE : null,
  };
}

function statusOf({ server, canKeepKey, fetchOnly }: SyncFacts): string {
  if (!canKeepKey) return 'Sync is off: this device could not read its key.';
  if (server === null) return 'Sync is off: this device is not paired.';
  return fetchOnly ? 'Sync is on. With practice units it only fetches.' : 'Sync is on.';
}

/**
 * True unless everything is known to be here. A list that lacks workouts must not look whole, so
 * every doubt counts: no run yet since the start, a run that did not finish, a parked document.
 */
function mayBeIncomplete({ server, canKeepKey, stored, isUpToDate }: SyncFacts): boolean {
  if (stored === null) return true;
  // Never synced and not about to: the list is this device's own.
  if (server === null && canKeepKey && !stored.hasSynced) return false;
  return !isUpToDate || stored.parked > 0;
}

const asTime = (iso: string): string => new Date(iso).toLocaleString();

function waitingText({ workouts, rigs }: Waiting): string {
  if (workouts + rigs === 0) return 'Nothing waiting to be sent';
  return `Waiting to be sent: ${count(workouts, 'workout')}, ${count(rigs, 'rig')}`;
}

const count = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;
