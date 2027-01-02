// A workout document, from a body to the store's rows (VW-1304).
//
// Call everything here inside one transaction. Writing fires the change triggers, as any edit does;
// `workout-store.ts` puts the marks and delete records right afterwards.

import { type SqlDriver, type SqlValue } from '../../store/driver.js';
import { rowColumns, type SyncedRow, type WorkoutTable } from '../workout/columns.js';
import {
  EFFORT_REPORT_KIND,
  WORKOUT_KIND,
  type SessionRow,
  type StatedEffort,
  type WorkoutBody,
  type WorkoutContents,
  type WorkoutSet,
} from '../workout/schema.js';
import { liveSets, sameValue } from '../workout/tombstones.js';
import { type DeletedItem } from '../workout/triggers.js';
import { joinWaitingLinks, writeLinks } from './workout-links.js';
import { readEffort, type EffortRows } from './workout-reader.js';

/** The store cannot hold this document. Roll back; nothing of it may stay. */
export class CannotHoldError extends Error {
  constructor(reason: string) {
    super(`the store cannot hold this workout: ${reason}`);
    this.name = 'CannotHoldError';
  }
}

/**
 * Makes the stored workout look like `body`. `before` is what `readWorkout` gave for it in this same
 * transaction.
 *
 * A stored set that `body` neither holds nor marks deleted stays. Returns whether there is one, and
 * then the workout holds more than `body` does.
 */
export function writeWorkout(
  db: SqlDriver,
  effort: EffortRows,
  docId: string,
  body: WorkoutBody,
  before: WorkoutBody | null,
): { readonly holdsMore: boolean } {
  for (const { id } of body.deletedSets) deleteSet(db, docId, id);
  const held = setIdsOf(db, docId).filter((id) => !liveSets(body).has(id));
  if (body.deleted) {
    if (held.length > 0) throw new CannotHoldError('a set is missing from the delete record');
    db.prepare('DELETE FROM sessions WHERE id = ?').run(docId);
    return { holdsMore: false };
  }
  writeContents(db, effort, docId, body, before);
  return { holdsMore: held.length > 0 };
}

/** Makes the delete records of a workout exactly those of `body`. */
export function writeDeletions(db: SqlDriver, docId: string, body: WorkoutBody): void {
  db.prepare('DELETE FROM sync_deletions WHERE kind = ? AND doc_id = ?').run(WORKOUT_KIND, docId);
  const insert = db.prepare(
    'INSERT INTO sync_deletions (kind, doc_id, item, item_id, deleted_at) VALUES (?, ?, ?, ?, ?)',
  );
  const record = (item: DeletedItem, id: string, at: string): void =>
    void insert.run(WORKOUT_KIND, docId, item, id, at);
  for (const { id, deletedAt } of body.deletedSets) record('set', id, deletedAt);
  if (body.deleted) return record('document', docId, body.deletedAt);
  for (const link of body.deletedLinks) record(link.target, link.targetId, link.deletedAt);
}

function writeContents(
  db: SqlDriver,
  effort: EffortRows,
  docId: string,
  body: WorkoutContents,
  before: WorkoutBody | null,
): void {
  writeSession(db, docId, body.session);
  const old = before === null ? new Map<string, WorkoutSet>() : liveSets(before);
  for (const set of body.sets) {
    const stored = old.get(set.row.id);
    if (!sameValue(stored, set)) writeSet(db, effort, docId, body.session, set, stored);
  }
  db.prepare('UPDATE sets SET kind = ? WHERE session_id = ? AND kind IS NOT ?').run(
    body.session.kind,
    docId,
    body.session.kind,
  );
  // After the sets, because a report may name one.
  writeReports(db, docId, body.reports);
  writeIdleReps(db, docId, body.idleReps);
  writeLinks(db, docId, body.links);
  joinWaitingLinks(db);
}

function writeSession(db: SqlDriver, docId: string, session: SessionRow): void {
  upsert(db, 'sessions', { ...session, id: docId });
}

function writeSet(
  db: SqlDriver,
  effort: EffortRows,
  docId: string,
  session: SessionRow,
  set: WorkoutSet,
  stored: WorkoutSet | undefined,
): void {
  const { id } = set.row;
  upsert(db, 'sets', { ...set.row, session_id: docId, kind: session.kind });
  if (!sameValue(stored?.reps, set.reps)) {
    db.prepare('DELETE FROM reps WHERE set_id = ?').run(id);
    for (const rep of set.reps) insertRow(db, 'reps', { ...rep, set_id: id });
  }
  if (!sameValue(readEffort(db, effort, id), set.statedEffort)) {
    writeEffort(db, effort, set.row, set.statedEffort);
  }
}

/** A set logged by hand keeps an exact answer on its own row; any other goes in as a report. */
function writeEffort(
  db: SqlDriver,
  effort: EffortRows,
  { id, capture }: SyncedRow<'sets'>,
  stated: StatedEffort | null,
): void {
  const onRow = db.prepare('UPDATE sets SET stated_rir = ? WHERE id = ?');
  const logged = capture === 'logged' && stated?.kind === 'exact';
  onRow.run(null, id);
  const answer = stated === null || logged ? null : stated.kind === 'exact' ? stated.rir : '4+';
  effort.writeReportedRirOf(id, answer);
  // The report needs the set's exercise and lifter. Without them the row still has room for it.
  if (stated !== null && readEffort(db, effort, id) === null) onRow.run(stated.rir, id);
}

function writeReports(
  db: SqlDriver,
  docId: string,
  reports: readonly SyncedRow<'self_reports'>[],
): void {
  dropOthers(db, 'self_reports', docId, reports, `AND kind <> '${EFFORT_REPORT_KIND}'`);
  const isHere = db.prepare('SELECT 1 FROM sets WHERE id = ?');
  for (const report of reports) {
    const named = report.set_id !== null && isHere.get(report.set_id) !== undefined;
    writeChild(db, 'self_reports', docId, { ...report, set_id: named ? report.set_id : null });
  }
}

function writeIdleReps(
  db: SqlDriver,
  docId: string,
  idleReps: readonly SyncedRow<'idle_reps'>[],
): void {
  dropOthers(db, 'idle_reps', docId, idleReps);
  for (const rep of idleReps) writeChild(db, 'idle_reps', docId, rep);
}

function dropOthers(
  db: SqlDriver,
  table: 'self_reports' | 'idle_reps',
  docId: string,
  wanted: readonly { readonly id: string }[],
  only = '',
): void {
  const ids = new Set(wanted.map(({ id }) => id));
  const stored = db.prepare(`SELECT id FROM ${table} WHERE session_id = ? ${only}`).all(docId);
  const drop = db.prepare(`DELETE FROM ${table} WHERE id = ?`);
  for (const { id } of stored as { id: string }[]) if (!ids.has(id)) drop.run(id);
}

/** A row left without a workout, as deleting one leaves it, may be claimed again. */
function writeChild(
  db: SqlDriver,
  table: 'self_reports' | 'idle_reps',
  docId: string,
  row: { readonly id: string; readonly set_id?: string | null },
): void {
  const owner = db.prepare(`SELECT session_id AS docId FROM ${table} WHERE id = ?`).get(row.id) as
    | { docId: string | null }
    | undefined;
  if (owner !== undefined && owner.docId !== null && owner.docId !== docId) {
    throw new CannotHoldError(`a row of ${table} belongs to another workout`);
  }
  upsert(db, table, { ...row, session_id: docId });
}

/** Deletes a set with its reps, answer and verdicts, if it still belongs to this workout. */
function deleteSet(db: SqlDriver, docId: string, setId: string): void {
  const mine = db.prepare('SELECT 1 FROM sets WHERE id = ? AND session_id = ?').get(setId, docId);
  if (mine === undefined) return;
  db.prepare('DELETE FROM reps WHERE set_id = ?').run(setId);
  db.prepare('DELETE FROM failure_anchors WHERE set_id = ?').run(setId);
  db.prepare('DELETE FROM self_reports WHERE set_id = ? AND kind = ?').run(
    setId,
    EFFORT_REPORT_KIND,
  );
  db.prepare('DELETE FROM sets WHERE id = ?').run(setId);
}

const setIdsOf = (db: SqlDriver, docId: string): string[] =>
  (db.prepare('SELECT id FROM sets WHERE session_id = ?').all(docId) as { id: string }[]).map(
    ({ id }) => id,
  );

type Row = Readonly<Record<string, SqlValue>>;

/** Updates in place: replacing a parent row would take its children with it. */
function upsert(db: SqlDriver, table: WorkoutTable, row: object): void {
  const updates = Object.keys(row)
    .filter((name) => name !== 'id')
    .map((name) => `${name} = excluded.${name}`);
  insertRow(db, table, row, `ON CONFLICT (id) DO UPDATE SET ${updates.join(', ')}`);
}

function insertRow(db: SqlDriver, table: WorkoutTable, row: object, onConflict = ''): void {
  const names = Object.keys(row);
  assertKnown(table, names);
  const marks = names.map(() => '?').join(', ');
  db.prepare(`INSERT INTO ${table} (${names.join(', ')}) VALUES (${marks}) ${onConflict}`).run(
    ...Object.values(row as Row),
  );
}

/** Names go into SQL as text, so nothing but a listed column may pass. */
function assertKnown(table: WorkoutTable, names: readonly string[]): void {
  const known = new Set([...rowColumns(table).map(({ name }) => name), ...PLACED]);
  const unknown = names.find((name) => !known.has(name));
  if (unknown !== undefined) throw new CannotHoldError(`${table} has an unknown column`);
}

/** Columns the document implies, which the writer fills in from its structure. */
const PLACED = ['id', 'session_id', 'set_id', 'kind'];
