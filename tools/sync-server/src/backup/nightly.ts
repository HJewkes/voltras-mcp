// One checked copy of the server's file a day, in an ordinary folder (VW-1304). A copy gets its
// real name only once it has passed its check, and older copies are removed only after that.

import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { type DatabaseSync } from 'node:sqlite';

import { copyLive, runOffThread } from '../../../../src/store/live-copy.js';
import { openReadOnly, readEpoch } from '../versions/database.js';
import { createPrivate, syncToDisk } from './files.js';
import { CopyRefusedError } from './refused.js';

const KEPT_NIGHTLY = 30;
const COUNT_VERSIONS_SQL = 'SELECT count(*) AS n FROM versions';
const COPY_NAME = /^(\d{4}-\d{2})-\d{2}\.sqlite$/;
const UNFINISHED_NAME = /^\.\d{4}-\d{2}-\d{2}\.sqlite\.[0-9a-f-]{36}\.tmp$/;
/** Long past any copy still being written, by this process or by the `copy` command. */
const UNFINISHED_AGE_MS = 24 * 60 * 60 * 1000;

export interface CheckedCopy {
  readonly epoch: string;
  readonly versions: number;
}

/**
 * Reads a whole copy, in a thread of its own, and says what it holds.
 *
 * @throws when it is not a server file, or any part of it is damaged.
 */
export async function checkCopy(path: string): Promise<CheckedCopy> {
  const db = openReadOnly(path);
  let epoch: string;
  try {
    epoch = readEpoch(db);
  } finally {
    db.close();
  }
  const [integrity, count] = await runOffThread(
    path,
    [['PRAGMA integrity_check(1)'], [COUNT_VERSIONS_SQL]],
    { readOnly: true },
  );
  if (integrity?.[0]?.['integrity_check'] !== 'ok') {
    throw new CopyRefusedError('check_failed', 'the copy is damaged');
  }
  return { epoch, versions: Number(count?.[0]?.['n']) };
}

export interface NightlyOptions {
  readonly db: DatabaseSync;
  readonly folder: string;
  readonly now: Date;
  readonly check?: typeof checkCopy;
  readonly signal?: AbortSignal | undefined;
}

export interface NightlyResult {
  readonly versions: number;
  readonly bytes: number;
  readonly removed: number;
}

/** Makes today's copy, or returns `null` when there is one. Today is this computer's own date. */
export async function makeNightlyCopy(options: NightlyOptions): Promise<NightlyResult | null> {
  const { db, folder, now, check = checkCopy, signal } = options;
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const name = `${localDate(now)}.sqlite`;
  const target = join(folder, name);
  if (existsSync(target)) return null;
  const unfinished = join(folder, `.${name}.${randomUUID()}.tmp`);
  try {
    // SQLite fills an empty file, and would otherwise make one that others can read.
    createPrivate(unfinished);
    const before = countVersions(db);
    await copyLive(db, unfinished, { signal });
    const { versions } = await check(unfinished);
    // Versions are never removed, so a whole copy holds at least what was there when it began.
    if (versions < before) {
      throw new CopyRefusedError('check_failed', 'the copy holds too few versions');
    }
    await syncToDisk(unfinished);
    signal?.throwIfAborted();
    renameSync(unfinished, target);
    await syncToDisk(folder);
    const { size: bytes } = statSync(target);
    return { versions, bytes, removed: removeOldCopies(folder, now) };
  } finally {
    rmSync(unfinished, { force: true });
  }
}

/** The names of finished copies, oldest first. */
export function listCopies(folder: string): string[] {
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((name) => COPY_NAME.test(name))
    .sort();
}

/** Seconds since the newest copy was made, or `null` when there is none. */
export function nightlyCopyAgeSec(folder: string, now: Date): number | null {
  const ages = listCopies(folder)
    .map((name) => now.getTime() - statSync(join(folder, name)).mtimeMs)
    // One dated after now was made by a clock that was wrong, so its age is not known.
    .filter((age) => age >= 0);
  return ages.length === 0 ? null : Math.floor(Math.min(...ages) / 1000);
}

/** Keeps the newest 30 and the first of every month. Touches no file it did not name. */
function removeOldCopies(folder: string, now: Date): number {
  const copies = listCopies(folder);
  const firstOfMonth = new Map<string, string>();
  for (const name of copies) {
    const month = COPY_NAME.exec(name)![1]!;
    if (!firstOfMonth.has(month)) firstOfMonth.set(month, name);
  }
  const kept = new Set([...copies.slice(-KEPT_NIGHTLY), ...firstOfMonth.values()]);
  const old = copies.filter((name) => !kept.has(name));
  for (const name of old) rmSync(join(folder, name));
  removeUnfinished(folder, now);
  return old.length;
}

/** Clears what a crash left behind: each is as large as the whole history. */
function removeUnfinished(folder: string, now: Date): void {
  for (const name of readdirSync(folder).filter((entry) => UNFINISHED_NAME.test(entry))) {
    const path = join(folder, name);
    const { mtimeMs } = statSync(path, { throwIfNoEntry: false }) ?? { mtimeMs: Infinity };
    if (now.getTime() - mtimeMs > UNFINISHED_AGE_MS) rmSync(path, { force: true });
  }
}

function countVersions(db: DatabaseSync): number {
  return Number(db.prepare(COUNT_VERSIONS_SQL).get()?.['n']);
}

function localDate(now: Date): string {
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}
