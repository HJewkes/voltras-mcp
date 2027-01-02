// The v59 -> v60 step: why a planned row has its load, and what a pair of dumbbells' weight counts
// (VW-1298). A wrong guess about a pair doubles the load, so an old row says neither. All invented.
//
// MUTATION CONTROL: see the sibling `.mutations.json`.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { stepBackToV55 } from '../step-back-v56.js';
import type { PlanImportTemplate, StoredPlannedExercise } from '../types.js';
import { openTestStore, type SessionStore } from './open-test-store.js';

const AT = '2026-03-02T12:00:00.000Z';
const ROW: StoredPlannedExercise = {
  id: 'row',
  workoutTemplateId: 'template',
  exerciseId: 'dumbbell-bench-press',
  orderIndex: 0,
  targetSets: 3,
  targetWeightLbs: 50,
  restLearning: true,
};
const SAID = {
  targetLoadBasis: 'dumbbell_pair',
  loadReason: {
    code: 'load_up',
    data: { lifted: { lbs: 45, scale: 'free_weight' }, reps: 12 },
    from: { rule: 'weekly_step', on: '2026-02-26', liftedLbs: 45 },
  },
} as const;

let dir: string;
let path: string;

async function withStore<T>(use: (store: SessionStore) => Promise<T>): Promise<T> {
  const store = openTestStore({ path });
  try {
    return await use(store);
  } finally {
    await store.close();
  }
}
const readRow = () => withStore((store) => store.getPlannedExercise('row'));
const writeRow = (row: StoredPlannedExercise) =>
  withStore((store) => store.putPlannedExercise(row));

function onDb<T>(use: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(path);
  try {
    return use(db);
  } finally {
    db.close();
  }
}
const WATCHING = 'sync_plan_planned_exercises_update';

/** As schema 59 left it: without the two columns, and with triggers that do not name them. */
function backToV59(): void {
  onDb((db) => {
    const { sql } = db.prepare('SELECT sql FROM sqlite_master WHERE name = ?').get(WATCHING)!;
    db.exec(`DROP TRIGGER ${WATCHING}`);
    db.exec(String(sql).replace(', load_reason_json, target_load_basis', ''));
    db.exec('ALTER TABLE planned_exercises DROP COLUMN load_reason_json');
    db.exec('ALTER TABLE planned_exercises DROP COLUMN target_load_basis');
    db.exec('PRAGMA user_version = 59');
  });
}

const columns = (): string[] =>
  onDb((db) => db.prepare(`PRAGMA table_xinfo('planned_exercises')`).all()).map((one) =>
    String(one['name']),
  );

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'vmcp-v60-'));
  path = join(dir, 'store.sqlite');
  await withStore(async (store) => {
    await store.putTrainingProgram({ id: 'program', name: 'p', createdAt: AT });
    const block = { id: 'block', programId: 'program', name: 'b', orderIndex: 0, weeksCount: 1 };
    await store.putTrainingBlock(block);
    await store.putTrainingWeek({ id: 'week', blockId: 'block', orderIndex: 0, isDeload: false });
    await store.putWorkoutTemplate({ id: 'template', weekId: 'week', name: 't', orderIndex: 0 });
    await store.putPlannedExercise(ROW);
  });
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('v59 -> v60 migration', () => {
  it('leaves an old row saying neither, and keeps the rest of it', async () => {
    backToV59();

    expect(await readRow()).toEqual(ROW);
    expect(columns()).toEqual(expect.arrayContaining(['load_reason_json', 'target_load_basis']));
    expect(onDb((db) => db.prepare('PRAGMA user_version').get())).toMatchObject({
      user_version: 60,
    });
  });

  it('watches both columns, so that a changed one is sent to the other devices', async () => {
    backToV59();
    await readRow();
    const marks = (set: string): unknown =>
      onDb((db) => {
        db.exec('DELETE FROM sync_marks');
        db.exec(`UPDATE planned_exercises SET ${set}`);
        return db.prepare(`SELECT COUNT(*) AS n FROM sync_marks WHERE kind = 'plan'`).get();
      });

    expect(marks(`load_reason_json = '{"code":"you_changed"}'`)).toEqual({ n: 1 });
    expect(marks(`target_load_basis = 'dumbbell_each'`)).toEqual({ n: 1 });
  });
});

describe('a planned row', () => {
  it('keeps what was said of its load', async () => {
    await writeRow({ ...ROW, ...SAID });
    expect(await readRow()).toEqual({ ...ROW, ...SAID });
  });

  it.each(['not json', '{"data":{}}', '{"code":"load_up","from":{"rule":"a_guess"}}'])(
    'reads a broken reason as not known: %s',
    async (json) => {
      onDb((db) => db.prepare('UPDATE planned_exercises SET load_reason_json = ?').run(json));
      expect(await readRow()).toEqual(ROW);
    },
  );

  it('cannot hold another word for a pair', () => {
    const write = () =>
      onDb((db) => db.exec(`UPDATE planned_exercises SET target_load_basis = 'x'`));
    expect(write).toThrow(/CHECK/);
  });
});

describe('a plan imported again', () => {
  const importWith = (targetWeightLbs: number) =>
    withStore(async (store) => {
      const { id: _id, workoutTemplateId: _template, ...row } = ROW;
      const exercise = { ...row, targetWeightLbs, externalId: 'item' };
      const template = { weekId: 'week', name: 't', orderIndex: 0, externalId: 'day' };
      await store.importPlanTree([{ ...template, exercises: [exercise] } as PlanImportTemplate]);
      return (await store.getPlannedExerciseByExternalId('item'))!;
    });

  it('keeps what was said of a load that is the same, and drops it with a new one', async () => {
    const first = await importWith(50);
    await writeRow({ ...first, ...SAID });

    expect(first).not.toHaveProperty('loadReason');
    expect(await importWith(50)).toMatchObject(SAID);
    const changed = await importWith(60);
    expect(changed).not.toHaveProperty('loadReason');
    expect(changed).not.toHaveProperty('targetLoadBasis');
  });
});

it('takes both columns away on the way back to an older build', () => {
  stepBackToV55(path, { apply: true });
  expect(columns()).not.toContain('load_reason_json');
  expect(columns()).not.toContain('target_load_basis');
});
