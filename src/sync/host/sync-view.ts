// What a page shows about sync (VW-1304): short texts, and nothing to work out. It never holds the
// key. The longer texts of the command line are in `src/sync-command.ts`.

import { type Waiting } from '../store/waiting.js';
import { type LastRun } from './last-run.js';

export interface SyncFacts {
  /** The address of the server this device is paired with. */
  readonly server: string | null;
  /** False when the device would not give or keep the key. */
  readonly canKeepKey: boolean;
  /** On practice units, which do not sync. */
  readonly isPractice: boolean;
  readonly lastRun: LastRun | null;
  /** `null` while the store is closed. */
  readonly stored: StoredFacts | null;
  /** Someone asked for a run, and it is not over. */
  readonly isSyncing: boolean;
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
  /** `unknown` when the device would not give its key. */
  readonly pairing: 'none' | 'paired' | 'unknown';
  readonly server: string | null;
  readonly lastSync: string;
  /** What has still to be sent. `null` while that cannot be read. */
  readonly waiting: string | null;
  /** True from a tap on "Sync now" until that run is over. */
  readonly isSyncing: boolean;
  /** What is wrong, in one line. */
  readonly trouble: string | null;
  /** Why nothing syncs. While it is there, the page offers no pairing and no run. */
  readonly practiceNote: string | null;
  /** Show it with every list of workouts. */
  readonly listNote: string | null;
}

/** What the page for sync can see and do. `DeviceSync` is the real one. */
export interface SyncSource {
  view(): Promise<SyncView>;
  /** Calls `listener` whenever `view` may give something else. Returns what ends that. */
  subscribe(listener: () => void): () => void;
  /** With `replace` it also pairs a device that has a key. That one goes once the new one is here. */
  pair(address: string, code: string, options?: { replace?: boolean }): Promise<PairResult>;
  /** Reads the key once more, and starts syncing when that works. */
  tryAgain(): Promise<void>;
  unpair(): Promise<UnpairResult>;
  /** Returns at once. */
  syncNow(): void;
}

export type PairOutcome =
  | 'paired'
  /** Ask the person, then pair again with `replace`. */
  | 'already_paired'
  | 'bad_address'
  | 'code_refused'
  | 'no_answer'
  | 'server_refused'
  | 'cannot_keep_key'
  | 'key_lost'
  | 'busy';

export interface PairResult {
  readonly outcome: PairOutcome;
  readonly text: string;
}

export interface UnpairResult {
  readonly isOk: boolean;
  readonly text: string;
}

export const INCOMPLETE = 'This list may be incomplete.';
export const PRACTICE_NOTE = 'Practice units do not sync.';
const NO_KEY = 'This device could not read its sync key.';

const PROBLEMS: Readonly<Record<Exclude<LastRun['outcome'], 'done'>, string>> = {
  workout_open: 'A workout is open, so sync waits.',
  unreachable: 'The server cannot be reached.',
  unauthorized: 'The server does not accept the key. Unpair, then pair again.',
  server_error: 'The server failed.',
  server_changed: 'The server was replaced. The next sync goes on.',
  failed: 'The last sync failed. It will try again.',
};

export function syncView(facts: SyncFacts, now: Date): SyncView {
  const { server, canKeepKey, isPractice, lastRun, stored } = facts;
  const isPaired = server !== null;
  return {
    pairing: !canKeepKey ? 'unknown' : isPaired ? 'paired' : 'none',
    server,
    lastSync: lastRun?.doneAt == null ? 'Not yet' : asTime(new Date(lastRun.doneAt), now),
    waiting: stored === null ? null : waitingText(stored.waiting),
    isSyncing: facts.isSyncing,
    trouble: isPractice ? null : !canKeepKey ? NO_KEY : isPaired ? problemOf(lastRun) : null,
    practiceNote: isPractice ? PRACTICE_NOTE : null,
    listNote: mayBeIncomplete(facts) ? INCOMPLETE : null,
  };
}

const problemOf = (lastRun: LastRun | null): string | null =>
  lastRun === null || lastRun.outcome === 'done' ? null : PROBLEMS[lastRun.outcome];

/**
 * True unless everything is known to be here. A list that lacks workouts must not look whole, so
 * every doubt counts: no run yet since the start, a run that did not finish, a parked document.
 */
function mayBeIncomplete(facts: SyncFacts): boolean {
  const { server, canKeepKey, isPractice, stored, isUpToDate } = facts;
  if (isPractice) return false;
  if (stored === null) return true;
  // Never synced and not about to: the list is this device's own.
  if (server === null && canKeepKey && !stored.hasSynced) return false;
  return !isUpToDate || stored.parked > 0;
}

function asTime(at: Date, now: Date): string {
  const time = at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const isToday = at.toDateString() === now.toDateString();
  return `${isToday ? 'Today' : at.toLocaleDateString([], { day: 'numeric', month: 'short' })}, ${time}`;
}

function waitingText({ workouts, rigs }: Waiting): string {
  const parts = [count(workouts, 'workout'), count(rigs, 'rig')].filter((part) => part !== null);
  return parts.length === 0 ? 'Nothing' : parts.join(', ');
}

const count = (n: number, word: string): string | null =>
  n === 0 ? null : `${n} ${word}${n === 1 ? '' : 's'}`;
