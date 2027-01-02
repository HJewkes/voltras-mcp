// A finished workout, from the store's rows to its document (VW-1304). Reads only.

import { type SqlDriver, type SqlValue } from '../../store/driver.js';
import { rowColumns, type SyncedRow, type WorkoutTable } from '../workout/columns.js';
import {
  EFFORT_REPORT_KIND,
  WORKOUT_KIND,
  type DeletedPlanLink,
  type DeletedSet,
  type PlanLink,
  type SessionRow,
  type StatedEffort,
  type WorkoutBody,
  type WorkoutSet,
} from '../workout/schema.js';
import { type DeletedItem } from '../workout/triggers.js';

/** A lifter's answer as the store keeps it: an exact number, or `4+` for "at least 4". */
export type StoredEffort = number | '4+';

/** Which tables hold an answer is the store's business, so it lends these. */
export interface EffortRows {
  readReportedRir(setId: string): StoredEffort | undefined;
  writeReportedRirOf(setId: string, rir: StoredEffort | null): void;
}

/**
 * True for a finished workout that may leave this device. One done wholly on practice units may not,
 * unless a set was taken out of it: it held a real one then, and others have to hear of the delete.
 *
 * A workout that was started on practice units (`source` is `mock`) needs more: a set from a real
 * unit, as when the app was switched over during it, or that the server has it already. A set typed
 * in by hand proves nothing there.
 */
export const IS_SENDABLE = `sessions.ended_at IS NOT NULL AND CASE WHEN sessions.source = 'mock' THEN
  EXISTS (SELECT 1 FROM sets
           WHERE session_id = sessions.id AND source <> 'mock' AND capture IS NOT 'logged')
  OR EXISTS (SELECT 1 FROM sync_docs WHERE kind = '${WORKOUT_KIND}' AND doc_id = sessions.id)
ELSE
  NOT EXISTS (SELECT 1 FROM sets WHERE session_id = sessions.id)
  OR EXISTS (SELECT 1 FROM sets WHERE session_id = sessions.id AND source <> 'mock')
  OR EXISTS (SELECT 1 FROM sync_deletions
              WHERE kind = '${WORKOUT_KIND}' AND doc_id = sessions.id AND item = 'set')
END`;

/** The workout to send, or `null` when there is none: unknown, unfinished or practice only. */
export function readSendable(db: SqlDriver, effort: EffortRows, docId: string): WorkoutBody | null {
  const held = db.prepare('SELECT 1 FROM sessions WHERE id = ?').get(docId) !== undefined;
  const sendable = db.prepare(`SELECT 1 FROM sessions WHERE id = ? AND ${IS_SENDABLE}`).get(docId);
  return held && sendable === undefined ? null : readWorkout(db, effort, docId);
}

/** The workout as stored, practice or not. `null` when it is unknown here or unfinished. */
export function readWorkout(db: SqlDriver, effort: EffortRows, docId: string): WorkoutBody | null {
  const session = selectRows(db, 'sessions', 'id = ?', docId)[0];
  if (session === undefined) return readDeleted(db, docId);
  if (session.ended_at === null) return null;
  return {
    deleted: false,
    session: session as SessionRow,
    sets: readSets(db, effort, docId),
    deletedSets: readDeletedSets(db, docId),
    reports: selectRows(
      db,
      'self_reports',
      'session_id = ? AND kind <> ?',
      docId,
      EFFORT_REPORT_KIND,
    ),
    links: readLinks(db, docId),
    deletedLinks: readDeletedLinks(db, docId),
    idleReps: selectRows(db, 'idle_reps', 'session_id = ?', docId),
  };
}

function readDeleted(db: SqlDriver, docId: string): WorkoutBody | null {
  const [record] = readDeletions(db, docId, 'document');
  if (record === undefined) return null;
  const { deletedAt } = record;
  return { deleted: true, deletedAt, deletedSets: readDeletedSets(db, docId) };
}

function readSets(db: SqlDriver, effort: EffortRows, docId: string): WorkoutSet[] {
  return selectRows(db, 'sets', 'session_id = ?', docId).map((row) => ({
    row,
    statedEffort: readEffort(db, effort, row.id),
    reps: selectRows(db, 'reps', 'set_id = ?', row.id),
  }));
}

/** An answer given later, through the report, stands before the one typed in with the set. */
export function readEffort(db: SqlDriver, effort: EffortRows, setId: string): StatedEffort | null {
  const reported = effort.readReportedRir(setId);
  if (reported === '4+') return { kind: 'at_least', rir: 4 };
  if (reported !== undefined) return { kind: 'exact', rir: reported };
  const { rir } = db.prepare('SELECT stated_rir AS rir FROM sets WHERE id = ?').get(setId) as {
    rir: number | null;
  };
  return rir === null ? null : { kind: 'exact', rir };
}

const readLinks = (db: SqlDriver, docId: string): PlanLink[] =>
  db
    .prepare(
      `SELECT target, target_id AS targetId, assigned_at AS assignedAt FROM sync_links
        WHERE session_id = ? ORDER BY target, target_id`,
    )
    .all(docId)
    .map((row) => ({ ...(row as PlanLink) }));

const readDeletedSets = (db: SqlDriver, docId: string): DeletedSet[] =>
  readDeletions(db, docId, 'set');

const readDeletedLinks = (db: SqlDriver, docId: string): DeletedPlanLink[] =>
  (['planned_exercise', 'workout_template'] as const).flatMap((target) =>
    readDeletions(db, docId, target).map(({ id, deletedAt }) => ({
      target,
      targetId: id,
      deletedAt,
    })),
  );

const readDeletions = (db: SqlDriver, docId: string, item: DeletedItem): DeletedSet[] =>
  db
    .prepare(
      `SELECT item_id AS id, deleted_at AS deletedAt FROM sync_deletions
        WHERE kind = ? AND doc_id = ? AND item = ? ORDER BY item_id`,
    )
    .all(WORKOUT_KIND, docId, item)
    .map((row) => ({ ...(row as DeletedSet) }));

/** Rows with exactly the columns the document carries. */
function selectRows<Table extends WorkoutTable>(
  db: SqlDriver,
  table: Table,
  where: string,
  ...values: SqlValue[]
): SyncedRow<Table>[] {
  const columns = rowColumns(table).map(({ name }) => name);
  const order = table === 'sessions' ? '' : ' ORDER BY id';
  return db
    .prepare(`SELECT ${columns.join(', ')} FROM ${table} WHERE ${where}${order}`)
    .all(...values)
    .map((row) => ({ ...(row as SyncedRow<Table>) }));
}
