import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type RunOutcome } from '../../../engine/run.js';
import { type SyncEngine, type SyncReport } from '../../../engine/sync.js';
import { SYNC_TIMING, SyncRunner } from '../sync-runner.js';

const WEEK_MS = 7 * 24 * 3_600_000;

let runs: Array<{ checkNothingMissing?: boolean }>;
/** Ends the run in progress. */
let end: (outcome?: RunOutcome) => Promise<void>;
let runner: SyncRunner;
let noted: string[];
let noteRun: (outcome: string) => void;

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  runs = [];
  const sync = vi.fn(
    (options: { checkNothingMissing?: boolean }) =>
      new Promise<SyncReport>((resolve) => {
        runs.push(options);
        end = async (outcome = 'done') => {
          resolve({ outcome, sent: 0, merged: 0, applied: 0, unsent: [] } as never);
          await vi.advanceTimersByTimeAsync(0);
        };
      }),
  );
  noted = [];
  noteRun = (outcome) => void noted.push(outcome);
  runner = new SyncRunner({ sync } as unknown as SyncEngine, {
    noteRun: (outcome) => noteRun(outcome),
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe('when a run starts', () => {
  it('waits after the start, and then after the end of each run', async () => {
    await wait(SYNC_TIMING.firstMs - 1);
    expect(runs).toHaveLength(0);
    await wait(1);
    expect(runs).toHaveLength(1);

    await wait(SYNC_TIMING.everyMs * 2);
    expect(runs).toHaveLength(1);
    await end();
    await wait(SYNC_TIMING.everyMs);
    expect(runs).toHaveLength(2);
  });

  it('follows a nudge that came during a run with another run soon after it', async () => {
    await wait(SYNC_TIMING.firstMs);
    runner.nudge();
    await wait(SYNC_TIMING.nudgedMs);
    expect(runs).toHaveLength(1);

    await end();
    await wait(SYNC_TIMING.nudgedMs);
    expect(runs).toHaveLength(2);

    await end();
    await wait(SYNC_TIMING.nudgedMs);
    expect(runs).toHaveLength(2);
  });

  it('starts none after a stop, not even for a nudge', async () => {
    await runner.stop();
    runner.nudge();
    await wait(SYNC_TIMING.everyMs * 2);
    expect(runs).toHaveLength(0);
  });
});

it('compares with the whole list until that has worked once, and again after a week', async () => {
  await wait(SYNC_TIMING.firstMs);
  await end('unreachable');
  await wait(SYNC_TIMING.everyMs);
  await end();
  await wait(SYNC_TIMING.everyMs);
  await wait(WEEK_MS);
  await end();
  await wait(SYNC_TIMING.everyMs);

  expect(runs.map((run) => run.checkNothingMissing)).toEqual([true, true, false, true]);
});

it('notes how each run ended, and goes on when that cannot be saved', async () => {
  await wait(SYNC_TIMING.firstMs);
  await end('unreachable');
  await wait(SYNC_TIMING.everyMs);
  await end();
  expect(noted).toEqual(['unreachable', 'done']);

  noteRun = () => {
    throw new Error('the disk is full');
  };
  await wait(SYNC_TIMING.everyMs);
  await end();
  await wait(SYNC_TIMING.everyMs);
  expect(runs).toHaveLength(4);
});
