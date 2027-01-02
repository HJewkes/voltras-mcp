// The sync server's own SQLite file (VW-1304). It never holds a training store, and refuses to open
// one.

import { randomUUID } from 'node:crypto';
import { closeSync, openSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

/** Marks the file as ours, so that no other database is ever taken for one. */
const APPLICATION_ID = 1_398_361_667;
const SCHEMA_VERSION = 1;
const BUSY_TIMEOUT_MS = 5000;

// `versions` is append-only, and the triggers hold for every connection, not just this program's.
// The insert trigger is there because INSERT OR REPLACE removes the old row without firing a
// delete trigger.
//
// The parents are columns rather than a second table so that one row is the whole version: no crash
// or later insert can change what a version was made from. `content` is last because SQLite then
// reads headers without touching the large values.
const SCHEMA_SQL = `
  CREATE TABLE meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  ) STRICT;

  CREATE TABLE versions (
    seq         INTEGER PRIMARY KEY,
    version_id  TEXT    NOT NULL UNIQUE,
    kind        TEXT    NOT NULL,
    doc_id      TEXT    NOT NULL,
    schema      INTEGER NOT NULL,
    body_hash   TEXT    NOT NULL,
    parent_a    TEXT,
    parent_b    TEXT,
    rank        INTEGER NOT NULL,
    device_id   TEXT    NOT NULL,
    received_at TEXT    NOT NULL,
    content     BLOB    NOT NULL,
    CHECK (parent_b IS NULL OR parent_a < parent_b)
  ) STRICT;

  CREATE INDEX versions_by_document ON versions (kind, doc_id);
  CREATE INDEX versions_by_parent_a ON versions (parent_a) WHERE parent_a IS NOT NULL;
  CREATE INDEX versions_by_parent_b ON versions (parent_b) WHERE parent_b IS NOT NULL;

  CREATE TABLE devices (
    id           TEXT PRIMARY KEY,
    label        TEXT NOT NULL,
    key_hash     BLOB NOT NULL,
    created_at   TEXT NOT NULL,
    revoked_at   TEXT,
    last_seen_at TEXT
  ) STRICT;

  CREATE TABLE pair_codes (
    code_hash   BLOB    NOT NULL,
    label       TEXT    NOT NULL,
    issued_ms   INTEGER NOT NULL,
    expires_ms  INTEGER NOT NULL,
    wrong_tries INTEGER NOT NULL DEFAULT 0
  ) STRICT;

  CREATE TRIGGER versions_never_updated BEFORE UPDATE ON versions
  BEGIN SELECT RAISE(ABORT, 'a stored version never changes'); END;

  CREATE TRIGGER versions_never_deleted BEFORE DELETE ON versions
  BEGIN SELECT RAISE(ABORT, 'a stored version is never deleted'); END;

  CREATE TRIGGER versions_never_replaced BEFORE INSERT ON versions
  WHEN EXISTS (SELECT 1 FROM versions WHERE seq = NEW.seq OR version_id = NEW.version_id)
  BEGIN SELECT RAISE(ABORT, 'a stored version is never replaced'); END;
`;

/**
 * Opens the server's file, making it when it is missing or empty.
 *
 * @throws when the file belongs to something else or to a newer server. It is left as it was.
 */
export function openVersionsDatabase(path: string): DatabaseSync {
  if (path !== ':memory:') createPrivateFile(path);
  const db = new DatabaseSync(path);
  try {
    db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
    // A device forgets its mark once a push is confirmed, so a confirmed version has to survive a
    // power cut. EXTRA also syncs the folder after the journal is removed; FULL does not.
    db.exec('PRAGMA synchronous = EXTRA');
    inWriteTransaction(db, () => prepareSchema(db));
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/** Runs `work` in one transaction. On a throw nothing it wrote remains. */
export function inWriteTransaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    // SQLite has already rolled back after some failures, such as a full disk.
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

/** Opens a server file without changing it. @throws as `openVersionsDatabase` does. */
export function openReadOnly(path: string): DatabaseSync {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
    if (!isOurs(db)) throw new Error(NOT_OURS);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/** Identifies this copy of the history. See the epoch rule in `src/sync/protocol.ts`. */
export function readEpoch(db: DatabaseSync): string {
  const row = db.prepare(`SELECT value FROM meta WHERE key = 'epoch'`).get();
  if (typeof row?.['value'] !== 'string') throw new Error('the sync database has no epoch');
  return row['value'];
}

/** Tells every device that this is not the history it knew, so that it sends all it has again. */
export function startNewEpoch(db: DatabaseSync): void {
  db.prepare(`INSERT OR REPLACE INTO meta (key, value) VALUES ('epoch', ?)`).run(randomUUID());
}

const NOT_OURS = 'the file is not a sync database';

function isOurs(db: DatabaseSync): boolean {
  if (readPragma(db, 'application_id') !== APPLICATION_ID) return false;
  const version = readPragma(db, 'user_version');
  if (version === SCHEMA_VERSION) return true;
  throw new Error(`the sync database has schema ${version}; this server reads ${SCHEMA_VERSION}`);
}

function prepareSchema(db: DatabaseSync): void {
  if (isOurs(db)) return;
  const objects = db.prepare('SELECT count(*) AS n FROM sqlite_schema').get()?.['n'];
  if (
    readPragma(db, 'application_id') !== 0 ||
    readPragma(db, 'user_version') !== 0 ||
    objects !== 0
  ) {
    throw new Error(NOT_OURS);
  }
  db.exec(SCHEMA_SQL);
  startNewEpoch(db);
  db.exec(`PRAGMA application_id = ${APPLICATION_ID}`);
  db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
}

function readPragma(db: DatabaseSync, name: 'application_id' | 'user_version'): unknown {
  return db.prepare(`PRAGMA ${name}`).get()?.[name];
}

/** Makes a missing file readable by its owner only. SQLite gives its journal the same rights. */
function createPrivateFile(path: string): void {
  closeSync(openSync(path, 'a', 0o600));
}
