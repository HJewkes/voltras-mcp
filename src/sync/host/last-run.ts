// When this computer last synced (VW-1304), kept beside the key so that the command line can say so
// while the server runs. It holds no contents and no key.

import { readTextFile, replaceTextFile } from '../../host/text-file.js';
import { type RunOutcome } from '../engine/run.js';

export interface LastRun {
  /** ISO 8601. */
  readonly at: string;
  readonly outcome: Exclude<RunOutcome, 'stopped'> | 'failed';
  /** The last run that got everything done, or `null`. */
  readonly doneAt: string | null;
}

const FILE_NAME = 'sync-last-run.json';

/** In the same folder. Without `node:path`, which the app does not have. */
export const lastRunPath = (keyPath: string): string =>
  `${keyPath.slice(0, keyPath.lastIndexOf('/') + 1)}${FILE_NAME}`;

/** `null` when there was none, or when the file cannot be read. */
export function readLastRun(path: string): LastRun | null {
  try {
    const run = JSON.parse(readTextFile(path) ?? 'null') as Partial<LastRun> | null;
    if (typeof run?.at !== 'string' || typeof run.outcome !== 'string') return null;
    return { at: run.at, outcome: run.outcome, doneAt: run.doneAt ?? null };
  } catch {
    return null;
  }
}

export function noteRun(path: string, outcome: LastRun['outcome'], now: Date): void {
  const at = now.toISOString();
  const doneAt = outcome === 'done' ? at : (readLastRun(path)?.doneAt ?? null);
  replaceTextFile(path, `${JSON.stringify({ at, outcome, doneAt } satisfies LastRun)}\n`);
}
