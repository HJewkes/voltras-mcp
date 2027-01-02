// A weekly encrypted copy on another machine (VW-1304). It is written, read back and compared
// before it gets its real name. Nothing on the other machine is ever removed.
//
// Everything here waits without blocking, because a network folder can hang for minutes.

import { randomUUID } from 'node:crypto';
import { rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { type DatabaseSync } from 'node:sqlite';

import { checkCopy, listCopies } from './nightly.js';
import { CopyRefusedError } from './refused.js';
import { hashSealed, readKeyFile, sealFile } from './sealed-file.js';

/**
 * The owner puts an empty file of this name in the network folder, once. When the network folder is
 * not connected, its path is an ordinary local folder, and this file is missing.
 */
export const NAS_MARKER = 'sync-server-nas-marker';

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export interface NasSettings {
  readonly folder: string;
  readonly keyPath: string;
}

export interface NasOptions {
  readonly nas: NasSettings;
  readonly copiesFolder: string;
  readonly signal?: AbortSignal;
  /** Reads the sent copy back. Passed in so that a test can spoil it first. */
  readonly readBack?: typeof hashSealed;
}

export interface NasResult {
  readonly versions: number;
  readonly bytes: number;
}

/**
 * Sends the newest nightly copy.
 *
 * @throws {CopyRefusedError} without leaving anything in the network folder.
 */
export async function sendToNas(options: NasOptions): Promise<NasResult> {
  const { nas, copiesFolder, signal, readBack = hashSealed } = options;
  const key = await readKeyFile(nas.keyPath, [copiesFolder, nas.folder]);
  await needMarker(nas.folder);
  const newest = listCopies(copiesFolder).at(-1);
  if (newest === undefined) throw new CopyRefusedError('no_copy', 'there is no nightly copy yet');
  const source = join(copiesFolder, newest);
  // Checked again, because a disk can fail after the night the copy was made.
  const { epoch, versions } = await checkCopy(source);
  // The epoch keeps a copy of a restored server apart from one of the same day before it.
  const target = join(nas.folder, `${newest}.${epoch.slice(0, 8)}.enc`);
  const unfinished = `${target}.${randomUUID()}.tmp`;
  try {
    const sent = await sealFile(source, unfinished, key, signal);
    if ((await readBack(unfinished, key)) !== sent) {
      throw new CopyRefusedError('read_back_differs', 'the network copy is not what was sent');
    }
    await needMarker(nas.folder);
    await rename(unfinished, target);
  } catch (error) {
    await rm(unfinished, { force: true }).catch(() => undefined);
    throw error;
  }
  return { versions, bytes: (await stat(target)).size };
}

async function needMarker(folder: string): Promise<void> {
  const found = await stat(join(folder, NAS_MARKER)).catch(() => null);
  if (found?.isFile()) return;
  throw new CopyRefusedError(
    'no_marker',
    `the network folder has no file named ${NAS_MARKER}: it is not connected, or not set up`,
  );
}

// When the last copy was sent is kept in the server's own file, so that asking for it never waits
// for the network.

export function noteNasCopy(db: DatabaseSync, now: Date): void {
  db.prepare(`INSERT OR REPLACE INTO meta (key, value) VALUES ('nas_copied_at', ?)`).run(
    now.toISOString(),
  );
}

export function forgetNasCopy(db: DatabaseSync): void {
  db.exec(`DELETE FROM meta WHERE key = 'nas_copied_at'`);
}

/** Seconds since the last copy was sent, or `null` when none is known. */
export function nasCopyAgeSec(db: DatabaseSync, now: Date): number | null {
  const sent = db.prepare(`SELECT value FROM meta WHERE key = 'nas_copied_at'`).get()?.['value'];
  const ageMs = typeof sent === 'string' ? now.getTime() - Date.parse(sent) : Number.NaN;
  return ageMs >= 0 ? Math.floor(ageMs / 1000) : null;
}

export function isNasCopyDue(db: DatabaseSync, now: Date): boolean {
  const age = nasCopyAgeSec(db, now);
  return age === null || age * 1000 >= WEEK_MS;
}
