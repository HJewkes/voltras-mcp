// Makes a received first copy this device's store, on a host with Node (VW-1304). The app does the
// same with its own file calls and the checks in `check.ts`.

import { randomUUID } from 'node:crypto';
import { constants, existsSync } from 'node:fs';
import { chmod, copyFile, link, rename, rm } from 'node:fs/promises';

import { type FirstCopyManifest } from '../../sync/protocol.js';
import { type SqlDriver } from '../driver.js';
import { openNodeDriver } from '../node-driver.js';
import { SCHEMA_VERSION, SqliteSessionStore } from '../sqlite-store.js';
import { damaged, needManifestContents, needNoWorkouts, needReadableSchema } from './check.js';
import { hashFile } from './make.js';

export interface InstallFirstCopyOptions {
  /** The file as it arrived. It is only read, so a failed try can be repeated. */
  readonly received: string;
  readonly manifest: FirstCopyManifest;
  /** Where this device keeps its store. Nothing may have it open. */
  readonly storePath: string;
}

export interface InstalledFirstCopy {
  /** The store that was here before, which had no workouts. `null` when there was none. */
  readonly previous: string | null;
}

/**
 * Checks the file, upgrades a copy of it under a temporary name, and only then gives it the store's
 * name, in one step. Stopped at any point, this device has either its old store or the whole new one.
 *
 * @throws {FirstCopyError} `update_app`, `has_workouts` or `damaged`. The store is as it was.
 */
export async function installFirstCopy(
  options: InstallFirstCopyOptions,
): Promise<InstalledFirstCopy> {
  const { received, manifest, storePath } = options;
  needReadableSchema(manifest, SCHEMA_VERSION);
  const replaces = existsSync(storePath);
  if (replaces) using(storePath, needNoWorkouts);
  const { sha256, bytes } = await hashFile(received);
  if (sha256 !== manifest.sha256 || bytes !== manifest.bytes) throw damaged('its bytes differ');

  const next = `${storePath}.${randomUUID()}.tmp`;
  try {
    await copyFile(received, next, constants.COPYFILE_EXCL);
    await chmod(next, 0o600);
    using(next, (file) => needManifestContents(file, manifest));
    await SqliteSessionStore.open(next).close();
    if (!replaces) {
      // A link never replaces a store that has appeared meanwhile.
      await link(next, storePath);
      return { previous: null };
    }
    using(storePath, needNoWorkouts);
    const previous = `${storePath}.before-first-copy-${sha256.slice(0, 8)}-${randomUUID()}`;
    await link(storePath, previous);
    await rename(next, storePath);
    return { previous };
  } finally {
    await rm(next, { force: true });
  }
}

/** Through the store's own driver, which also settles a write that a crash left half done. */
function using(path: string, work: (db: SqlDriver) => void): void {
  const db = openNodeDriver(path);
  try {
    work(db);
  } finally {
    db.close();
  }
}
