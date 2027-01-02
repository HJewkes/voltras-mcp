// Copying a database without holding up the program that uses it (VW-1304). A two-year history takes
// seconds to copy and check, and SQLite's calls here are synchronous: made in one go, nothing else
// could run meanwhile, not even an answer to a button.

import * as sqlite from 'node:sqlite';
import { Worker } from 'node:worker_threads';

/** About 1 MB at a time: each step holds the source for a few milliseconds. */
const PAGES_A_STEP = 256;
/** Steps taken, as a multiple of those an undisturbed copy needs, before it is given up. */
const MAX_EFFORT = 5;

export interface CopyLiveOptions {
  /** Stops between two steps, by throwing the signal's reason. */
  readonly signal?: AbortSignal | undefined;
}

/**
 * Copies a database that stays in use, a step at a time, into a new or empty file.
 *
 * What `source` itself writes meanwhile is carried into the copy. A write by any other connection
 * makes SQLite begin again, so a file that is never left alone is given up on.
 *
 * Give `source` a busy timeout. Without one, a step that meets another connection's lock fails at
 * once, with SQLite's message "not an error".
 */
export async function copyLive(
  source: sqlite.DatabaseSync,
  target: string,
  { signal }: CopyLiveOptions = {},
): Promise<void> {
  // Absent before Node 22.16, which the rest of the store still runs on.
  if (typeof sqlite.backup !== 'function') {
    throw new Error('copying a database in use needs Node 22.16 or later');
  }
  let steps = 0;
  await sqlite.backup(source, target, {
    rate: PAGES_A_STEP,
    progress: ({ totalPages }) => {
      signal?.throwIfAborted();
      steps += 1;
      if (steps > MAX_EFFORT * (totalPages / PAGES_A_STEP + 1)) {
        throw new Error('the database is written to too often to copy');
      }
    },
  });
}

/** One statement and its values. */
export type SqlStep = readonly [sql: string, ...values: (string | number | null)[]];

// Plain text, so that it runs the same from source, from a build and from a bundle.
const WORKER = `
  const { parentPort, workerData } = require('node:worker_threads');
  const { DatabaseSync } = require('node:sqlite');
  const { path, steps, readOnly } = workerData;
  const db = new DatabaseSync(path, { readOnly });
  try {
    parentPort.postMessage(steps.map(([sql, ...values]) => db.prepare(sql).all(...values)));
  } finally {
    db.close();
  }
`;

/**
 * Runs statements on a file in a thread of its own and gives the rows of each. Rejects at the first
 * that fails. For a file nobody else uses: a lock held there can still hold up this thread.
 */
export function runOffThread(
  path: string,
  steps: readonly SqlStep[],
  { readOnly = false } = {},
): Promise<Record<string, unknown>[][]> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(WORKER, { eval: true, workerData: { path, steps, readOnly } });
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', (code) => reject(new Error(`the database thread ended with ${code}`)));
  });
}
