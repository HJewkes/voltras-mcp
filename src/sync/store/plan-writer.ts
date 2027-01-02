// A plan document, from a body to the store's rows (VW-1304).
//
// Call everything here inside one transaction. Writing fires the change triggers, as any edit does;
// `plan-store.ts` puts the marks right afterwards.
//
// A row that stays is changed in place, never deleted and written again: past workouts and goals
// point at plan rows, and a delete would blank what they say.

import { type SqlDriver, type SqlValue } from '../../store/driver.js';
import { type PlanTable } from '../plan/columns.js';
import {
  PLAN_KIND,
  PLAN_PART_NAMES,
  PLAN_PARTS,
  planRows,
  type AnyPlanRow,
  type PlanBody,
  type PlanPart,
} from '../plan/schema.js';
import { sameValue } from '../workout/tombstones.js';
import { planColumns, readPlan } from './plan-reader.js';

/** Makes the stored program, its rows and its delete records exactly those of `body`. */
export function writePlan(db: SqlDriver, docId: string, body: PlanBody): void {
  writePlanRows(db, docId, body);
  db.prepare('DELETE FROM sync_deletions WHERE kind = ? AND doc_id = ?').run(PLAN_KIND, docId);
  const insert = db.prepare(
    'INSERT INTO sync_deletions (kind, doc_id, item, item_id, deleted_at) VALUES (?, ?, ?, ?, ?)',
  );
  for (const { part, id, deletedAt } of body.deleted) {
    insert.run(PLAN_KIND, docId, part, id, deletedAt);
  }
}

/** Makes the rows those of `body`, and leaves the delete records to the triggers. */
export function writePlanRows(db: SqlDriver, docId: string, body: PlanBody): void {
  const before = readPlan(db, docId);
  upsert(db, 'training_programs', { id: docId, ...body.program });
  if (before !== null) freeExternalIds(db, before, body);
  const changeable = PLAN_PART_NAMES.filter((part) => part !== 'schedules');
  for (const part of changeable) {
    const { table } = PLAN_PARTS[part];
    const old = byId(before, part);
    for (const row of planRows(body, part)) {
      if (sameValue(old.get(row.id), row)) continue;
      upsert(db, table, part === 'blocks' ? { ...row, program_id: docId } : row);
    }
  }
  // After the blocks are written, because a new schedule may need a new one, and before any block
  // goes, because the store keeps a block that has a schedule.
  writeSchedules(db, before, body);
  for (const part of [...changeable].reverse()) {
    const live = byId(body, part);
    const remove = db.prepare(`DELETE FROM ${PLAN_PARTS[part].table} WHERE id = ?`);
    for (const id of byId(before, part).keys()) if (!live.has(id)) remove.run(id);
  }
}

const byId = (body: PlanBody | null, part: PlanPart): ReadonlyMap<string, AnyPlanRow> =>
  new Map(body === null ? [] : planRows(body, part).map((row) => [row.id, row]));

function upsert(db: SqlDriver, table: PlanTable, row: Readonly<Record<string, SqlValue>>): void {
  const names = Object.keys(row);
  const updates = names.filter((name) => name !== 'id').map((name) => `${name} = excluded.${name}`);
  db.prepare(
    `INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})
     ON CONFLICT (id) DO UPDATE SET ${updates.join(', ')}`,
  ).run(...names.map((name) => row[name]!));
}

/** An outside id may pass from one row to another, and the store never holds one twice. */
function freeExternalIds(db: SqlDriver, before: PlanBody, body: PlanBody): void {
  for (const part of ['workouts', 'exercises'] as const) {
    const after = byId(body, part);
    const free = db.prepare(`UPDATE ${PLAN_PARTS[part].table} SET external_id = NULL WHERE id = ?`);
    for (const row of planRows(before, part)) {
      const kept = after.get(row.id)?.['external_id'] === row['external_id'];
      if (row['external_id'] !== null && !kept) free.run(row.id);
    }
  }
}

/**
 * The store takes no update of a schedule, and another row may already have a place in the order. So
 * a block whose schedules differ gets all of them anew, in the document's order.
 */
function writeSchedules(db: SqlDriver, before: PlanBody | null, body: PlanBody): void {
  const [old, now] = [byBlock(before), byBlock(body)];
  const blocks = [...new Set([...old.keys(), ...now.keys()])];
  const changed = blocks.filter((id) => !sameValue(old.get(id), now.get(id)));
  const clear = db.prepare('DELETE FROM block_schedules WHERE block_id = ?');
  for (const id of changed) clear.run(id);
  const columns = planColumns('block_schedules');
  const insert = db.prepare(
    `INSERT INTO block_schedules (${columns.join(', ')})
     VALUES (${columns.map(() => '?').join(', ')})`,
  );
  for (const id of changed) {
    for (const row of now.get(id) ?? []) insert.run(...columns.map((name) => row[name]!));
  }
}

function byBlock(body: PlanBody | null): ReadonlyMap<string, readonly AnyPlanRow[]> {
  const found = new Map<string, AnyPlanRow[]>();
  for (const row of body === null ? [] : planRows(body, 'schedules')) {
    const block = row['block_id'] as string;
    found.set(block, [...(found.get(block) ?? []), row]);
  }
  return found;
}
