// v56 -> v57: what this device knows about syncing (VW-1304). Sync itself is not switched on by
// this: the triggers keep count of changed documents, and nothing reads the count yet.
//
// No table here points at another with a foreign key. A document may be parked, or a plan link may
// wait, before the row it names has arrived.

import { WORKOUT_KIND } from '../../sync/workout/schema.js';
import { installSyncTriggers } from '../../sync/triggers.js';
import type { SqlDriver } from '../driver.js';
import { inMigrationTransaction } from '../migration-transaction.js';

const SYNC_TABLES_SQL = `
  -- Documents that may differ from what was last sent. Cleared only if changes has not moved
  -- since the document was read.
  CREATE TABLE IF NOT EXISTS sync_marks (
    kind TEXT NOT NULL,
    doc_id TEXT NOT NULL,
    changes INTEGER NOT NULL,
    PRIMARY KEY (kind, doc_id)
  );

  -- The version of each document that this device and the server last agreed on.
  CREATE TABLE IF NOT EXISTS sync_docs (
    kind TEXT NOT NULL,
    doc_id TEXT NOT NULL,
    version_id TEXT NOT NULL,
    body_hash TEXT NOT NULL,
    PRIMARY KEY (kind, doc_id)
  );

  -- The plan rows a workout names. assignment_id is the program_assignments row behind a link,
  -- or NULL while the plan row it names has not arrived.
  CREATE TABLE IF NOT EXISTS sync_links (
    session_id TEXT NOT NULL,
    target TEXT NOT NULL CHECK (target IN ('planned_exercise', 'workout_template')),
    target_id TEXT NOT NULL,
    assigned_at TEXT NOT NULL,
    assignment_id TEXT,
    PRIMARY KEY (session_id, target, target_id)
  );
  CREATE INDEX IF NOT EXISTS idx_sync_links_assignment ON sync_links(assignment_id);

  -- What was deleted from a document, or, as item 'document', the whole of it. deleted_at is this
  -- device's clock: for showing, never for deciding what is newer.
  CREATE TABLE IF NOT EXISTS sync_deletions (
    kind TEXT NOT NULL,
    doc_id TEXT NOT NULL,
    item TEXT NOT NULL,
    item_id TEXT NOT NULL,
    deleted_at TEXT NOT NULL,
    PRIMARY KEY (kind, doc_id, item, item_id)
  );

  -- The version being sent, kept whole from before the request until its answer is saved. If the
  -- answer is lost the server may hold it, which sync_docs cannot know: an undo would then look
  -- like the agreed version and never be sent.
  CREATE TABLE IF NOT EXISTS sync_sending (
    kind TEXT NOT NULL,
    doc_id TEXT NOT NULL,
    version_json TEXT NOT NULL,
    PRIMARY KEY (kind, doc_id)
  );

  -- Documents that arrived and could not be applied. heads_json holds the headers of their open
  -- versions; the server keeps the bodies, so a later run can fetch them again. question_json is
  -- set only while the lifter has to choose between versions: it holds those versions whole, so
  -- that choosing needs no network, and the choice until it is sent.
  CREATE TABLE IF NOT EXISTS sync_parked (
    kind TEXT NOT NULL,
    doc_id TEXT NOT NULL,
    heads_json TEXT NOT NULL,
    reason TEXT NOT NULL,
    question_json TEXT,
    PRIMARY KEY (kind, doc_id)
  );

  -- Exercises whose setups, baselines and the like must be worked out again, because a document
  -- was applied. Kept so that a run that stops half-way loses nothing.
  CREATE TABLE IF NOT EXISTS sync_tidy (
    exercise_id TEXT PRIMARY KEY
  );

  -- Places where a merge had to choose, to show to the lifter. version_id is the merge, and
  -- note_index the note's place in its list.
  CREATE TABLE IF NOT EXISTS sync_notes (
    version_id TEXT NOT NULL,
    note_index INTEGER NOT NULL,
    kind TEXT NOT NULL,
    doc_id TEXT NOT NULL,
    note_json TEXT NOT NULL,
    seen_at TEXT,
    PRIMARY KEY (version_id, note_index)
  );

  -- How far each kind of document has read the server's feed. A kind without a row has not
  -- started. Never the device's key here: it would travel with every copy of this file.
  CREATE TABLE IF NOT EXISTS sync_state (
    kind TEXT PRIMARY KEY,
    server_epoch TEXT,
    pull_position INTEGER NOT NULL DEFAULT 0
  );
`;

/**
 * Every finished workout, except one recorded wholly on practice units. Other kinds are marked when
 * their sync starts.
 */
const FIRST_MARKS_SQL = `
  INSERT OR IGNORE INTO sync_marks (kind, doc_id, changes)
    SELECT '${WORKOUT_KIND}', id, 1 FROM sessions
     WHERE ended_at IS NOT NULL
       AND (NOT EXISTS (SELECT 1 FROM sets WHERE session_id = sessions.id)
         OR EXISTS (SELECT 1 FROM sets WHERE session_id = sessions.id AND source <> 'mock'));
`;

/** A link whose plan row was deleted before this step is blank already and cannot be recovered. */
const FIRST_LINKS_SQL = `
  INSERT OR IGNORE INTO sync_links (session_id, target, target_id, assigned_at, assignment_id)
    SELECT session_id, 'planned_exercise', planned_exercise_id, assigned_at, id
      FROM program_assignments WHERE planned_exercise_id IS NOT NULL;
  INSERT OR IGNORE INTO sync_links (session_id, target, target_id, assigned_at, assignment_id)
    SELECT session_id, 'workout_template', workout_template_id, assigned_at, id
      FROM program_assignments WHERE workout_template_id IS NOT NULL;
`;

/** Safe to repeat. */
export function migrateV56ToV57(db: Pick<SqlDriver, 'exec'>): void {
  inMigrationTransaction(db, () => {
    db.exec(SYNC_TABLES_SQL);
    db.exec(FIRST_MARKS_SQL);
    db.exec(FIRST_LINKS_SQL);
    installSyncTriggers(db);
    db.exec('PRAGMA user_version = 57');
  });
}
