import { type DatabaseSync } from 'node:sqlite';
import { setTimeout as setTimeoutAsync } from 'node:timers/promises';

import { errorKind, type CopyKind, type ServerLog } from '../log.js';
import { isNasCopyDue, noteNasCopy, sendToNas, type NasSettings } from './nas.js';
import { makeNightlyCopy } from './nightly.js';
import { CopyRefusedError } from './refused.js';

/** Often enough that a copy missed while the computer slept, or the network was down, comes soon. */
const LOOK_EVERY_MS = 60 * 60 * 1000;
const STOP_GRACE_MS = 5000;

export interface CopySettings {
  readonly folder: string;
  /** `null` when the owner has not set up a network folder. */
  readonly nas: NasSettings | null;
}

export interface DueCopiesOptions {
  readonly db: DatabaseSync;
  readonly copies: CopySettings;
  readonly now: () => Date;
  readonly log: ServerLog;
  readonly signal?: AbortSignal;
}

/**
 * Makes today's copy if there is none, and sends one if a week has passed. Each is tried whatever
 * happened to the other. Returns what failed; the same is in the log.
 */
export async function makeDueCopies(options: DueCopiesOptions): Promise<unknown[]> {
  const { db, copies, now, log, signal } = options;
  const failures: unknown[] = [];
  const attempt = async (copy: CopyKind, work: () => unknown): Promise<void> => {
    try {
      await work();
    } catch (error) {
      // Told to stop, which is no fault. The next start makes the copy.
      if (signal?.aborted) return;
      failures.push(error);
      const reason = error instanceof CopyRefusedError ? error.code : errorKind(error);
      log({ event: 'copy_failed', copy, error: reason });
    }
  };
  await attempt('nightly', async () => {
    const made = await makeNightlyCopy({ db, folder: copies.folder, now: now(), signal });
    if (made === null) return;
    const { removed, ...sizes } = made;
    log({ event: 'copy_made', copy: 'nightly', ...sizes });
    if (removed > 0) log({ event: 'old_copies_removed', count: removed });
  });
  const { nas, folder } = copies;
  await attempt('nas', async () => {
    if (signal?.aborted || nas === null || !isNasCopyDue(db, now())) return;
    const sent = await sendToNas({ nas, copiesFolder: folder, ...(signal && { signal }) });
    noteNasCopy(db, now());
    log({ event: 'copy_made', copy: 'nas', ...sent });
  });
  return failures;
}

/** Looks now and then every hour. The returned function stops it, and a copy being sent. */
export function keepCopies(options: Omit<DueCopiesOptions, 'signal'>): () => Promise<void> {
  const stop = new AbortController();
  let running: Promise<unknown> | null = null;
  const look = (): void => {
    running ??= makeDueCopies({ ...options, signal: stop.signal }).finally(() => {
      running = null;
    });
  };
  look();
  const timer = setInterval(look, LOOK_EVERY_MS);
  return async () => {
    clearInterval(timer);
    stop.abort();
    // A network folder that hangs cannot be interrupted, and must not keep the server from ending.
    await Promise.race([running, setTimeoutAsync(STOP_GRACE_MS, null, { ref: false })]);
  };
}
