// Which edits mark a program for sync, and which leave a delete record (VW-1304). Made-up data.
//
// MUTATION CONTROL: see `src/sync/store/__tests__/plan-store.test.mutations.json`.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { type SqlDriver } from '../../../store/driver.js';
import { openNodeDriver } from '../../../store/node-driver.js';
import { SqliteSessionStore } from '../../../store/sqlite-store.js';
import { writePlan } from '../../store/plan-writer.js';
import { madeUpPlan } from './made-up-plan.js';

const AT = '2026-03-02T17:00:00.000Z';
const WEEK = { id: 'week-9', blockId: 'block-1', orderIndex: 9, isDeload: false };

let db: SqlDriver;
let store: SqliteSessionStore;

beforeEach(async () => {
  db = openNodeDriver(':memory:');
  store = SqliteSessionStore.openOn(db, ':memory:');
  writePlan(db, 'p-1', madeUpPlan({ deleted: [] }));
  await store.putTrainingProgram({ id: 'p-2', name: 'Other', createdAt: AT });
  await store.putTrainingBlock({
    id: 'block-other',
    programId: 'p-2',
    orderIndex: 0,
    name: 'Other',
    weeksCount: 1,
  });
  db.exec('DELETE FROM sync_marks');
});

afterEach(() => store.close());

const marked = (): string[] =>
  (
    db.prepare(`SELECT doc_id AS id FROM sync_marks WHERE kind = 'plan' ORDER BY doc_id`).all() as {
      id: string;
    }[]
  ).map(({ id }) => id);
const deleted = (): string[] =>
  (
    db
      .prepare(
        `SELECT doc_id || ' ' || item || ' ' || item_id AS row FROM sync_deletions ORDER BY row`,
      )
      .all() as { row: string }[]
  ).map(({ row }) => row);

describe('the marks of a program', () => {
  it.each([
    ['renaming it', "UPDATE training_programs SET name = 'New' WHERE id = 'p-1'"],
    ['a block', "UPDATE training_blocks SET focus = 'strength' WHERE id = 'block-1'"],
    ['a week', "UPDATE training_weeks SET is_deload = 1 WHERE id = 'week-1'"],
    ['a workout', "UPDATE workout_templates SET name = 'Push' WHERE id = 'workout-2'"],
    ['a planned exercise', "UPDATE planned_exercises SET target_sets = 9 WHERE id = 'exercise-3'"],
  ])('are set by changing %s, for that program only', (_name, sql) => {
    db.exec(sql);

    expect(marked()).toEqual(['p-1']);
  });

  it('are set by a new date for a block', async () => {
    await store.appendBlockSchedule({
      blockId: 'block-1',
      startsOn: '2026-03-09',
      weeksCount: 2,
      skips: [],
      kind: 'moved',
      changedBy: 'user',
      declaredAt: AT,
    });

    expect(marked()).toEqual(['p-1']);
  });

  it('are set on both programs when a row goes from one to the other', async () => {
    db.exec("UPDATE training_weeks SET block_id = 'block-other' WHERE id = 'week-1'");

    expect(marked()).toEqual(['p-1', 'p-2']);
    expect(deleted()).toEqual(['p-1 weeks week-1']);

    db.exec("UPDATE training_weeks SET block_id = 'block-1' WHERE id = 'week-1'");
    expect(deleted()).toEqual(['p-2 weeks week-1']);
  });
});

describe('the delete records of a program', () => {
  it('name a planned exercise that the lifter deletes', async () => {
    await store.deletePlannedExercise('exercise-1');

    expect(marked()).toEqual(['p-1']);
    expect(deleted()).toEqual(['p-1 exercises exercise-1']);
  });

  it('name only the row itself when more goes with it', () => {
    db.exec("DELETE FROM training_weeks WHERE id = 'week-1'");

    expect(deleted()).toEqual(['p-1 weeks week-1']);
  });

  it('go when the row is added again', async () => {
    await store.putTrainingWeek(WEEK);
    db.exec("DELETE FROM training_weeks WHERE id = 'week-9'");
    await store.putTrainingWeek(WEEK);

    expect(deleted()).toEqual([]);
  });
});
