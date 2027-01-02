// The SQLite triggers that notice a changed workout (VW-1304).
//
// Each runs in the transaction of the edit it notices, so an edit and its mark are kept or undone
// together. They write three tables and nothing else:
//
//   sync_marks      a counter per workout: "this may differ from what was last sent"
//   sync_links      the plan rows a workout names, kept when the plan row itself is deleted
//   sync_deletions  what somebody deleted, since a missing row alone never counts as a delete
//
// Only a finished workout is marked. A mark may be wrong: whoever sends the workout compares its
// contents and drops a mark with nothing behind it. A MISSING mark is the fault to avoid, so an
// update counts when it names a synced column, whether or not the value moved.
//
// The columns come from `syncedColumns`. A migration that adds a synced column must call
// `installWorkoutTriggers` after it. One that rebuilds a table here must call `dropWorkoutTriggers`
// first, because SQLite will not rename a table while a trigger names one that is missing, and
// `installWorkoutTriggers` at the end.

import { syncedColumns, type WorkoutTable } from './columns.js';
import { WORKOUT_KIND, type PlanTarget } from './schema.js';

type RowName = 'OLD' | 'NEW';
type Event = 'INSERT' | 'UPDATE' | 'DELETE';

/** What a row of `sync_deletions` says was deleted. `document` is the whole workout. */
export type DeletedItem = 'document' | 'set' | PlanTarget;

interface Trigger {
  readonly name: string;
  readonly sql: string;
}

interface TableTriggers {
  /** The column naming the row's workout, or its set. Watched too, as a move changes two workouts. */
  readonly parent?: string;
  /** SQL for the ids of the workouts a row belongs to. */
  readonly workoutsOf: (row: RowName) => string;
  /** Narrows an event. Without one, every row counts. */
  readonly when?: Partial<Record<Event, string>>;
  /** Statements run before the mark. */
  readonly also?: Partial<Record<Event, string>>;
}

const LINK_COLUMNS: Readonly<Record<PlanTarget, string>> = {
  planned_exercise: 'planned_exercise_id',
  workout_template: 'workout_template_id',
};
const LINKS = Object.entries(LINK_COLUMNS) as [PlanTarget, string][];

const NOW = `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`;
const DELETION_COLUMNS = '(kind, doc_id, item, item_id, deleted_at)';
const KEEP_LATEST_DELETION = `ON CONFLICT (kind, doc_id, item, item_id)
    DO UPDATE SET deleted_at = excluded.deleted_at;`;
const COUNT_UP = 'ON CONFLICT (kind, doc_id) DO UPDATE SET changes = changes + 1;';

const workoutOfSet = (row: RowName): string =>
  `(SELECT session_id FROM sets WHERE id = ${row}.set_id)`;

const markFinished = (workouts: string): string =>
  `INSERT INTO sync_marks (kind, doc_id, changes)
    SELECT '${WORKOUT_KIND}', id, 1 FROM sessions
     WHERE id IN (${workouts}) AND ended_at IS NOT NULL
    ${COUNT_UP}`;

/** A set taken out of a finished workout, whether it was deleted or moved to another. */
const RECORD_SET_GONE = `INSERT INTO sync_deletions ${DELETION_COLUMNS}
    SELECT '${WORKOUT_KIND}', id, 'set', OLD.id, ${NOW} FROM sessions
     WHERE id = OLD.session_id AND ended_at IS NOT NULL
    ${KEEP_LATEST_DELETION}`;

const forget = (item: DeletedItem, workout: string, itemId: string): string =>
  `DELETE FROM sync_deletions
     WHERE kind = '${WORKOUT_KIND}' AND doc_id = ${workout}
       AND item = '${item}' AND item_id = ${itemId};`;

/** The row is already gone here, so the sets it had are read from `sets`, which outlives it. */
const RECORD_WORKOUT_GONE = `INSERT INTO sync_deletions ${DELETION_COLUMNS}
    VALUES ('${WORKOUT_KIND}', OLD.id, 'document', OLD.id, ${NOW})
    ${KEEP_LATEST_DELETION}
  INSERT INTO sync_deletions ${DELETION_COLUMNS}
    SELECT '${WORKOUT_KIND}', OLD.id, 'set', id, ${NOW} FROM sets WHERE session_id = OLD.id
    ${KEEP_LATEST_DELETION}
  DELETE FROM sync_links WHERE session_id = OLD.id;
  INSERT INTO sync_marks (kind, doc_id, changes) VALUES ('${WORKOUT_KIND}', OLD.id, 1)
    ${COUNT_UP}`;

const ADD_LINKS = LINKS.map(
  ([target, column]) => `INSERT INTO sync_links
      (session_id, target, target_id, assigned_at, assignment_id)
    SELECT NEW.session_id, '${target}', NEW.${column}, NEW.assigned_at, NEW.id
     WHERE NEW.${column} IS NOT NULL
    ON CONFLICT (session_id, target, target_id) DO UPDATE SET
      assigned_at = excluded.assigned_at, assignment_id = excluded.assignment_id;
  ${forget(target, 'NEW.session_id', `NEW.${column}`)}`,
).join('\n  ');

/** Read from `sync_links`, because the row's own targets may have been blanked since. */
const REMOVE_LINKS = `INSERT INTO sync_deletions ${DELETION_COLUMNS}
    SELECT '${WORKOUT_KIND}', session_id, target, target_id, ${NOW} FROM sync_links
     WHERE assignment_id = OLD.id
       AND EXISTS (SELECT 1 FROM sessions
                    WHERE id = sync_links.session_id AND ended_at IS NOT NULL)
    ${KEEP_LATEST_DELETION}
  DELETE FROM sync_links WHERE assignment_id = OLD.id;`;

/** False when an update only blanks targets, as deleting a plan row does to every past workout. */
const LINK_CHANGED = [
  'NEW.session_id IS NOT OLD.session_id',
  'NEW.assigned_at IS NOT OLD.assigned_at',
  ...LINKS.map(
    ([, column]) => `(NEW.${column} IS NOT NULL AND NEW.${column} IS NOT OLD.${column})`,
  ),
].join(' OR ');

const TABLES: Readonly<Record<WorkoutTable, TableTriggers>> = {
  sessions: {
    workoutsOf: (row) => `${row}.id`,
    when: { DELETE: 'OLD.ended_at IS NOT NULL' },
    also: { INSERT: forget('document', 'NEW.id', 'NEW.id'), DELETE: RECORD_WORKOUT_GONE },
  },
  sets: {
    parent: 'session_id',
    workoutsOf: (row) => `${row}.session_id`,
    also: { INSERT: forget('set', 'NEW.session_id', 'NEW.id'), DELETE: RECORD_SET_GONE },
  },
  reps: { parent: 'set_id', workoutsOf: workoutOfSet },
  // The verdict around the lifter's answer is rewritten often, and does not travel.
  failure_anchors: {
    workoutsOf: workoutOfSet,
    when: {
      INSERT: 'NEW.self_reported_rir IS NOT NULL',
      UPDATE: 'NEW.self_reported_rir IS NOT OLD.self_reported_rir',
      DELETE: 'OLD.self_reported_rir IS NOT NULL',
    },
  },
  // An effort answer travels with its set, which may since have moved to another workout.
  self_reports: {
    parent: 'session_id',
    workoutsOf: (row) => `${row}.session_id, ${workoutOfSet(row)}`,
  },
  program_assignments: {
    parent: 'session_id',
    workoutsOf: (row) => `${row}.session_id`,
    when: { UPDATE: LINK_CHANGED },
    also: { INSERT: ADD_LINKS, UPDATE: `${REMOVE_LINKS}\n  ${ADD_LINKS}`, DELETE: REMOVE_LINKS },
  },
  idle_reps: { parent: 'session_id', workoutsOf: (row) => `${row}.session_id` },
};

const ROWS: Readonly<Record<Event, readonly RowName[]>> = {
  INSERT: ['NEW'],
  UPDATE: ['OLD', 'NEW'],
  DELETE: ['OLD'],
};

function tableTrigger(table: WorkoutTable, event: Event): Trigger {
  const { parent, workoutsOf, when, also } = TABLES[table];
  const watched = [...syncedColumns(table), ...(parent === undefined ? [] : [parent])];
  const name = `sync_workout_${table}_${event.toLowerCase()}`;
  const of = event === 'UPDATE' ? ` OF ${watched.join(', ')}` : '';
  const condition = when?.[event] === undefined ? '' : `\nWHEN ${when[event]}`;
  const first = also?.[event] === undefined ? '' : `\n  ${also[event]}`;
  const mark = markFinished(ROWS[event].map(workoutsOf).join(', '));
  const sql = `CREATE TRIGGER ${name} AFTER ${event}${of} ON ${table}${condition}
BEGIN${first}
  ${mark}
END`;
  return { name, sql };
}

/** On its own, because most updates of a set name `session_id` without changing it. */
const SET_MOVED: Trigger = {
  name: 'sync_workout_sets_moved',
  sql: `CREATE TRIGGER sync_workout_sets_moved AFTER UPDATE OF session_id ON sets
WHEN NEW.session_id IS NOT OLD.session_id
BEGIN
  ${RECORD_SET_GONE}
  ${forget('set', 'NEW.session_id', 'NEW.id')}
END`,
};

/** Every trigger, with the exact text a store holds for it. */
export const WORKOUT_TRIGGERS: readonly Trigger[] = [
  ...(Object.keys(TABLES) as WorkoutTable[]).flatMap((table) =>
    (['INSERT', 'UPDATE', 'DELETE'] as const).map((event) => tableTrigger(table, event)),
  ),
  SET_MOVED,
];

interface SqlRunner {
  exec(sql: string): void;
}

/** For loading a whole store as it was, sync tables included. Install them again afterwards. */
export function dropWorkoutTriggers(db: SqlRunner): void {
  for (const { name } of WORKOUT_TRIGGERS) db.exec(`DROP TRIGGER IF EXISTS ${name}`);
}

/** Puts this build's triggers in place of whatever a store has. Needs the schema 57 tables. */
export function installWorkoutTriggers(db: SqlRunner): void {
  dropWorkoutTriggers(db);
  for (const { sql } of WORKOUT_TRIGGERS) db.exec(sql);
}
