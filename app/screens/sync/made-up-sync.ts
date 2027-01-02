// A made-up sync, so the page can be clicked through before the app's own engine runs (VW-1304). It
// asks no server. Every code works but WRONG.

import { syncView, type SyncFacts, type SyncSource } from '../../../src/sync/host/sync-view';

const SERVER = 'https://sync.example.ts.net';
const MS = 800;
const REVOKE = 'To end the old key too, run this on the server:\nsync-server revoke made-up-phone';

const minutesAgo = (minutes: number): string =>
  new Date(Date.now() - minutes * 60_000).toISOString();
const ranAt = (at: string) => ({ at, doneAt: at, outcome: 'done' }) as const;

const UNPAIRED: SyncFacts = {
  ...{ server: null, canKeepKey: true, isPractice: false, lastRun: null, isSyncing: false },
  stored: { waiting: { workouts: 3, rigs: 1 }, parked: 0, hasSynced: false },
  isUpToDate: false,
};
const PAIRED: SyncFacts = {
  ...{ ...UNPAIRED, server: SERVER, lastRun: ranAt(minutesAgo(12)), isUpToDate: true },
  stored: { waiting: { workouts: 0, rigs: 0 }, parked: 0, hasSynced: true },
};
const WAITING: SyncFacts = {
  ...{ ...PAIRED, isUpToDate: false },
  stored: { ...PAIRED.stored!, waiting: { workouts: 2, rigs: 1 } },
};
const troubled = (outcome: 'unreachable' | 'unauthorized' | 'workout_open'): SyncFacts => ({
  ...WAITING,
  lastRun: { at: minutesAgo(1), doneAt: minutesAgo(60 * 24 * 2), outcome },
});

/** A start for each picture. */
export const MADE_UP_STATES: Readonly<Record<string, SyncFacts>> = {
  unpaired: UNPAIRED,
  paired: PAIRED,
  waiting: WAITING,
  syncing: { ...WAITING, isSyncing: true },
  practice: { ...PAIRED, isPractice: true },
  unreachable: troubled('unreachable'),
  unauthorized: troubled('unauthorized'),
  'workout-open': troubled('workout_open'),
  'no-key': { ...UNPAIRED, canKeepKey: false },
};

export function createMadeUpSync(start: string | null): SyncSource {
  let facts = MADE_UP_STATES[start ?? 'unpaired'] ?? UNPAIRED;
  const listeners = new Set<() => void>();
  const become = (next: SyncFacts): void => {
    facts = next;
    for (const listener of listeners) listener();
  };
  const pause = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, MS));
  return {
    view: async () => syncView(facts, new Date()),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    pair: async (_address, code, { replace = false } = {}) => {
      await pause();
      if (code.toUpperCase() === 'WRONG') {
        return {
          outcome: 'code_refused',
          text: 'That code did not work. Make a new one on the server.',
        };
      }
      become({ ...PAIRED, lastRun: ranAt(new Date().toISOString()) });
      return { outcome: 'paired', text: `Paired with ${SERVER}.${replace ? `\n${REVOKE}` : ''}` };
    },
    unpair: async () => {
      become(UNPAIRED);
      return { isOk: true, text: `Unpaired. ${REVOKE}` };
    },
    tryAgain: async () => {
      await pause();
      become(PAIRED);
    },
    syncNow: () => {
      become({ ...facts, isSyncing: true });
      const { server } = facts;
      void pause().then(() => {
        if (facts.server === server)
          become({ ...PAIRED, lastRun: ranAt(new Date().toISOString()) });
      });
    },
  };
}
