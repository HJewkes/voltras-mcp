// The SQLite triggers that notice a changed program (VW-1304). They work like those of a workout, see
// `../workout/triggers.ts`.
//
// Deleting a row takes everything under it along. Only the row itself is recorded: by then the rows
// under it no longer lead to a program, and a row whose parent is gone cannot come back.

import { syncedColumnNames } from '../document/columns.js';
import {
  COUNT_UP,
  DELETION_COLUMNS,
  KEEP_LATEST_DELETION,
  NOW,
  type Trigger,
} from '../workout/triggers.js';
import { PLAN_COLUMNS } from './columns.js';
import { PLAN_KIND, PLAN_PART_NAMES, PLAN_PARTS, type PlanPart } from './schema.js';

type RowName = 'OLD' | 'NEW';
type Event = 'INSERT' | 'UPDATE' | 'DELETE';

/**
 * SQL for the id of the program that a row of `part` is in, given SQL for the row's id. NULL when the
 * row, or one above it, is not there.
 */
export function programOf(part: PlanPart, id: string): string {
  const { table, parent } = PLAN_PARTS[part];
  if (parent === undefined) return `(SELECT program_id FROM ${table} WHERE id = ${id})`;
  return programOf(parent.part, `(SELECT ${parent.column} FROM ${table} WHERE id = ${id})`);
}

/** The same for the row a trigger fires on. It may be gone already, so its parent is asked. */
function programOfRow(part: PlanPart, row: RowName): string {
  const { parent } = PLAN_PARTS[part];
  return parent === undefined
    ? `${row}.program_id`
    : programOf(parent.part, `${row}.${parent.column}`);
}

const mark = (programs: string): string =>
  `INSERT INTO sync_marks (kind, doc_id, changes)
    SELECT '${PLAN_KIND}', id, 1 FROM training_programs WHERE id IN (${programs})
    ${COUNT_UP}`;

const recordGone = (part: PlanPart): string =>
  `INSERT INTO sync_deletions ${DELETION_COLUMNS}
    SELECT '${PLAN_KIND}', id, '${part}', OLD.id, ${NOW} FROM training_programs
     WHERE id = ${programOfRow(part, 'OLD')}
    ${KEEP_LATEST_DELETION}`;

const forget = (part: PlanPart): string =>
  `DELETE FROM sync_deletions
     WHERE kind = '${PLAN_KIND}' AND doc_id = ${programOfRow(part, 'NEW')}
       AND item = '${part}' AND item_id = NEW.id;`;

const ROWS: Readonly<Record<Event, readonly RowName[]>> = {
  INSERT: ['NEW'],
  UPDATE: ['OLD', 'NEW'],
  DELETE: ['OLD'],
};
const ALSO = { INSERT: forget, UPDATE: () => '', DELETE: recordGone };

function partTrigger(part: PlanPart, event: Event): Trigger {
  const { table } = PLAN_PARTS[part];
  // A row's parent is a synced column too, but for a block, whose program is the document.
  const watched = [
    ...syncedColumnNames(PLAN_COLUMNS[table]),
    ...(part === 'blocks' ? ['program_id'] : []),
  ];
  const of = event === 'UPDATE' ? ` OF ${watched.join(', ')}` : '';
  const name = `sync_plan_${table}_${event.toLowerCase()}`;
  const first = ALSO[event](part);
  const sql = `CREATE TRIGGER ${name} AFTER ${event}${of} ON ${table}
BEGIN${first === '' ? '' : `\n  ${first}`}
  ${mark(ROWS[event].map((row) => programOfRow(part, row)).join(', '))}
END`;
  return { name, sql };
}

/** A row that went to another program is gone from the first. */
function movedTrigger(part: PlanPart): Trigger {
  const { table, parent } = PLAN_PARTS[part];
  const name = `sync_plan_${table}_moved`;
  const sql = `CREATE TRIGGER ${name} AFTER UPDATE OF ${parent?.column ?? 'program_id'} ON ${table}
WHEN ${programOfRow(part, 'NEW')} IS NOT ${programOfRow(part, 'OLD')}
BEGIN
  ${recordGone(part)}
  ${forget(part)}
END`;
  return { name, sql };
}

function programTrigger(event: 'INSERT' | 'UPDATE'): Trigger {
  const columns = syncedColumnNames(PLAN_COLUMNS.training_programs).join(', ');
  const name = `sync_plan_training_programs_${event.toLowerCase()}`;
  const sql = `CREATE TRIGGER ${name} AFTER ${event}${event === 'UPDATE' ? ` OF ${columns}` : ''} ON training_programs
BEGIN
  ${mark('NEW.id')}
END`;
  return { name, sql };
}

/** The store refuses every update of a schedule, so nothing watches for one. */
const canChange = (part: PlanPart): boolean => part !== 'schedules';

/** Every trigger, with the exact text a store holds for it. */
export const PLAN_TRIGGERS: readonly Trigger[] = [
  programTrigger('INSERT'),
  programTrigger('UPDATE'),
  ...PLAN_PART_NAMES.flatMap((part) => [
    partTrigger(part, 'INSERT'),
    partTrigger(part, 'DELETE'),
    ...(canChange(part) ? [partTrigger(part, 'UPDATE'), movedTrigger(part)] : []),
  ]),
];
