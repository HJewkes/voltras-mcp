// Makes a new server file from a copy (VW-1304). It never writes over anything. The new file has a
// new epoch: it lacks whatever came after the copy, and that is how devices learn to send it again.

import { randomUUID } from 'node:crypto';
import { createWriteStream, existsSync, linkSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { type DatabaseSync } from 'node:sqlite';
import { pipeline } from 'node:stream/promises';

import {
  inWriteTransaction,
  openReadOnly,
  openVersionsDatabase,
  startNewEpoch,
} from '../versions/database.js';
import { listDevices, revokeDevice, type SyncDevice } from '../auth/devices.js';
import { createPrivate, syncToDisk } from './files.js';
import { forgetNasCopy } from './nas.js';
import { checkCopy } from './nightly.js';
import { CopyRefusedError } from './refused.js';
import { isSealed, openSealed, type CopyKey } from './sealed-file.js';

export interface RestoreOptions {
  /** A nightly copy or an encrypted one. Only read. */
  readonly copy: string;
  /** The new server file. */
  readonly target: string;
  /** The server file in use until now, if it can still be read. */
  readonly current: string;
  /** Called only for an encrypted copy. */
  readonly readKey: () => Promise<CopyKey>;
}

export interface RestoreResult {
  readonly versions: number;
  /**
   * Devices revoked since the copy was made, and revoked again here. `null` when the file in use
   * cannot say: it is gone or damaged, or does not know every device in the copy. A device revoked
   * since then may be let in again.
   */
  readonly revokedAgain: number | null;
}

export async function restoreCopy(options: RestoreOptions): Promise<RestoreResult> {
  const { copy, target, current, readKey } = options;
  if (existsSync(target)) throw targetExists();
  const unfinished = `${target}.${randomUUID()}.tmp`;
  try {
    createPrivate(unfinished);
    if (await isSealed(copy)) {
      const key = await readKey();
      await pipeline(openSealed(copy, key), createWriteStream(unfinished));
    } else {
      readInto(copy, unfinished);
    }
    const { versions } = await checkCopy(unfinished);
    const revokedAgain = startAfresh(unfinished, readDevices(current));
    await syncToDisk(unfinished);
    // Unlike a rename, a link fails when something has taken the name meanwhile.
    linkSync(unfinished, target);
    await syncToDisk(dirname(target));
    return { versions, revokedAgain };
  } catch (error) {
    throw (error as NodeJS.ErrnoException).code === 'EEXIST' ? targetExists() : error;
  } finally {
    rmSync(unfinished, { force: true });
  }
}

/** Through SQLite rather than by copying bytes, so that a file in use is read whole. */
function readInto(copy: string, target: string): void {
  const db = openReadOnly(copy);
  try {
    db.prepare('VACUUM INTO ?').run(target);
  } finally {
    db.close();
  }
}

function startAfresh(path: string, known: readonly SyncDevice[] | null): number | null {
  const db = openVersionsDatabase(path);
  try {
    return inWriteTransaction(db, () => {
      startNewEpoch(db);
      forgetNasCopy(db);
      db.exec('DELETE FROM pair_codes');
      return revokeAgain(db, known ?? []);
    });
  } finally {
    db.close();
  }
}

function revokeAgain(db: DatabaseSync, known: readonly SyncDevice[]): number | null {
  const revokedAt = new Map(known.map((device) => [device.id, device.revokedAt]));
  const active = listDevices(db).filter((device) => device.revokedAt === null);
  const again = active.filter(({ id }) => {
    const at = revokedAt.get(id);
    return typeof at === 'string' && revokeDevice(db, id, new Date(at));
  });
  return active.every(({ id }) => revokedAt.has(id)) ? again.length : null;
}

/** `null` when the file is gone or damaged, which is often why a copy is being restored. */
function readDevices(path: string): SyncDevice[] | null {
  try {
    const db = openReadOnly(path);
    try {
      return listDevices(db);
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

const targetExists = (): CopyRefusedError =>
  new CopyRefusedError('target_exists', 'there is a file with that name; restore needs a new one');
