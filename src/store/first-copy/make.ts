// Makes the file that fills a new device (VW-1304): this store, without what is about this device
// alone. The store is only read. Close to all the work is done off the main thread, because the
// program doing it may also be showing a page or talking to a unit.

import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { link, open, rm, stat } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';

import { type FirstCopyManifest } from '../../sync/protocol.js';
import { copyLive, runOffThread, type SqlStep } from '../live-copy.js';
import { openReadOnly, readSchemaVersion } from '../portable/snapshot.js';
import { FirstCopyError, TABLE_NAMES_SQL } from './check.js';
import { STAYING_TABLES } from './tables.js';

export interface MakeFirstCopyOptions {
  readonly storePath: string;
  /** A new file. It is readable by its owner only. */
  readonly target: string;
  readonly signal?: AbortSignal;
}

/**
 * Copies the store to `target` and describes it. Also good as a backup by hand.
 *
 * @throws {FirstCopyError} `workout_open` or `target_exists`. No file is left behind.
 */
export async function makeFirstCopy(options: MakeFirstCopyOptions): Promise<FirstCopyManifest> {
  const { storePath, target, signal } = options;
  const unfinished = `${target}.${randomUUID()}.tmp`;
  try {
    await createPrivate(unfinished);
    await copyStore(storePath, unfinished, signal);
    await emptyStayingTables(unfinished);
    const manifest = await describe(unfinished);
    signal?.throwIfAborted();
    // Unlike a rename, a link never replaces a file.
    await link(unfinished, target).catch(asTargetExists);
    return manifest;
  } finally {
    await rm(unfinished, { force: true });
    await rm(`${unfinished}-journal`, { force: true });
  }
}

/** SHA-256 and size of a file's bytes. */
export async function hashFile(path: string): Promise<{ sha256: string; bytes: number }> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash);
  return { sha256: hash.digest('hex'), bytes: (await stat(path)).size };
}

async function copyStore(storePath: string, copy: string, signal?: AbortSignal): Promise<void> {
  const store = openReadOnly(storePath);
  try {
    // Asked here to refuse at once, and of the copy because a workout may begin meanwhile.
    needNoOpenWorkout(store);
    await copyLive(store, copy, { signal });
  } finally {
    store.close();
  }
}

function needNoOpenWorkout(db: ReturnType<typeof openReadOnly>): void {
  if (db.prepare('SELECT 1 FROM sessions WHERE ended_at IS NULL LIMIT 1').get() === undefined) {
    return;
  }
  throw new FirstCopyError('workout_open', 'a workout is being recorded; end it first');
}

/**
 * Puts back each trigger word for word: `ui_actions` refuses every delete while it has its own.
 * Needs no transaction, because a file left half done is thrown away.
 */
async function emptyStayingTables(copy: string): Promise<void> {
  const steps: SqlStep[] = [];
  const db = openReadOnly(copy);
  try {
    needNoOpenWorkout(db);
    const triggersOf = db.prepare(
      `SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ?`,
    );
    for (const table of STAYING_TABLES) {
      const triggers = triggersOf.all(table) as { name: string; sql: string }[];
      for (const { name } of triggers) steps.push([`DROP TRIGGER "${name}"`]);
      steps.push([`DELETE FROM "${table}"`]);
      for (const { sql } of triggers) steps.push([sql]);
    }
  } finally {
    db.close();
  }
  // Deleted rows stay readable in the file until it is rebuilt.
  await runOffThread(copy, [...steps, ['VACUUM']]);
}

async function describe(copy: string): Promise<FirstCopyManifest> {
  const [found, tables] = await runOffThread(
    copy,
    [['PRAGMA integrity_check(1)'], [TABLE_NAMES_SQL]],
    { readOnly: true },
  );
  if (found?.[0]?.['integrity_check'] !== 'ok') throw new Error('the copy of the store is damaged');
  const names = (tables ?? []).map(({ name }) => String(name));
  const counts = await runOffThread(
    copy,
    names.map((name) => [`SELECT count(*) AS n FROM "${name}"`]),
    { readOnly: true },
  );
  const rowCounts = Object.fromEntries(
    names.map((name, i) => [name, Number(counts[i]?.[0]?.['n'])]),
  );
  const file = await open(copy, 'r');
  await file.sync().finally(() => file.close());
  const db = openReadOnly(copy);
  try {
    return { ...(await hashFile(copy)), storeSchema: readSchemaVersion(db), rowCounts };
  } finally {
    db.close();
  }
}

async function createPrivate(path: string): Promise<void> {
  await (await open(path, 'wx', 0o600)).close();
}

function asTargetExists(error: NodeJS.ErrnoException): never {
  if (error.code !== 'EEXIST') throw error;
  throw new FirstCopyError('target_exists', 'there is a file where the copy was to go');
}
