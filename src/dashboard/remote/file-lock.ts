// A lock between processes that the operating system frees when its holder dies (VW-1137).
//
// The lock is SQLite's own write lock on an empty file, on macOS and Linux alike. A lock
// made by creating a file has to guess from its age that the holder died, and two processes
// that guess together can both take it. Here nothing is guessed: a leftover file is not a
// held lock.
//
// The file is never deleted. A process that already had it open would lock the deleted file
// while another locked its replacement, and both would hold "the" lock.

import { accessSync, closeSync, constants, openSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const FILE_MODE = 0o600;
const SQLITE_BUSY = 5;

export class FileLock {
  private readonly db: DatabaseSync;

  /** Opens the lock file, creating it if needed, without taking the lock. */
  constructor(path: string) {
    createIfMissing(path);
    // SQLite opens a read-only file without complaint, and then locks nobody out.
    accessSync(path, constants.W_OK);
    this.db = new DatabaseSync(path);
  }

  /** Waits up to `waitMs`. False when another holder still has the lock. */
  acquire(waitMs: number): boolean {
    this.db.exec(`PRAGMA busy_timeout = ${waitMs}`);
    // No journal file beside the lock: nothing is ever written.
    this.db.exec('PRAGMA journal_mode = MEMORY');
    return takeWriteLock(this.db);
  }

  /** Closes this lock. It frees only what this instance holds, which may be nothing. */
  release(): void {
    this.db.close();
  }
}

function takeWriteLock(db: DatabaseSync): boolean {
  try {
    db.exec('BEGIN IMMEDIATE');
    return true;
  } catch (err) {
    if ((err as { errcode?: number }).errcode === SQLITE_BUSY) return false;
    throw err;
  }
}

/**
 * Never opens a file that is already there: closing any descriptor on it would drop a lock
 * this process holds through another one.
 */
function createIfMissing(path: string): void {
  try {
    closeSync(openSync(path, 'wx', FILE_MODE));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
  }
}
