// A plan document, from the store's rows (VW-1304).

import { type SqlDriver } from '../../store/driver.js';
import { carriedColumns } from '../document/columns.js';
import { type PlanDates } from '../plan/calendars.js';
import { PLAN_COLUMNS, type PlanRow, type PlanTable } from '../plan/columns.js';
import {
  arrangePlan,
  PLAN_KIND,
  PLAN_PART_NAMES,
  PLAN_PARTS,
  type AnyPlanRow,
  type DeletedPlanRow,
  type PlanBody,
  type PlanPart,
} from '../plan/schema.js';

export const planColumns = (table: PlanTable): string[] =>
  carriedColumns(PLAN_COLUMNS[table]).map(({ name }) => name);

/** SQL for which rows of a part belong to the program whose id is the one parameter. */
function inProgram(part: PlanPart): string {
  const { parent } = PLAN_PARTS[part];
  if (parent === undefined) return 'program_id = ?';
  const { table } = PLAN_PARTS[parent.part];
  return `${parent.column} IN (SELECT id FROM ${table} WHERE ${inProgram(parent.part)})`;
}

export function planIds(db: SqlDriver): string[] {
  const rows = db.prepare('SELECT id FROM training_programs ORDER BY rowid').all();
  return (rows as { id: string }[]).map(({ id }) => id);
}

export function readPlan(db: SqlDriver, docId: string): PlanBody | null {
  const program = readProgram(db, docId);
  if (program === null) return null;
  const parts = PLAN_PART_NAMES.map((part) => [part, readPart(db, docId, part)]);
  const deleted = readDeleted(db, docId);
  return arrangePlan({ program, ...Object.fromEntries(parts), deleted } as PlanBody);
}

/** As much of a plan as says when it is trained. */
export function readPlanDates(db: SqlDriver, docId: string): PlanDates | null {
  const program = readProgram(db, docId);
  if (program === null) return null;
  const blocks = readPart(db, docId, 'blocks') as unknown as PlanDates['blocks'];
  const schedules = readPart(db, docId, 'schedules') as unknown as PlanDates['schedules'];
  return { program, blocks, schedules };
}

function readProgram(db: SqlDriver, docId: string): PlanRow<'training_programs'> | null {
  const columns = planColumns('training_programs').join(', ');
  const row = db.prepare(`SELECT ${columns} FROM training_programs WHERE id = ?`).get(docId);
  return row === undefined ? null : ({ ...(row as object) } as PlanRow<'training_programs'>);
}

function readPart(db: SqlDriver, docId: string, part: PlanPart): AnyPlanRow[] {
  const { table } = PLAN_PARTS[part];
  const rows = db
    .prepare(`SELECT ${planColumns(table).join(', ')} FROM ${table} WHERE ${inProgram(part)}`)
    .all(docId) as AnyPlanRow[];
  return rows.map((row) => ({ ...row }));
}

function readDeleted(db: SqlDriver, docId: string): DeletedPlanRow[] {
  const rows = db
    .prepare(
      `SELECT item AS part, item_id AS id, deleted_at AS deletedAt FROM sync_deletions
        WHERE kind = ? AND doc_id = ?`,
    )
    .all(PLAN_KIND, docId) as unknown as DeletedPlanRow[];
  return rows.map((row) => ({ ...row }));
}
