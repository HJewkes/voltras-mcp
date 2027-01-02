// The v55 -> v56 step and its way back: what a planned weight counts (VW-1176). A wrong reading
// can double the load on a person, so an old row stays unknown. Every id and load is invented.
//
// MUTATION CONTROL: see the sibling `.mutations.json`.

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { stepBackToV55 } from '../step-back-v56.js';
import type { StoredPlannedExercise } from '../types.js';
import { openTestStore } from './open-test-store.js';

const TEMPLATE_ID = 'synthetic-template';
const V55_SHAPE = `
  ALTER TABLE planned_exercises DROP COLUMN target_weight_scale;
  PRAGMA user_version = 55;
`;

function planned(id: string, extra: Partial<StoredPlannedExercise> = {}): StoredPlannedExercise {
  return {
    id,
    workoutTemplateId: TEMPLATE_ID,
    exerciseId: 'vts-squat',
    orderIndex: 0,
    targetSets: 3,
    restLearning: true,
    ...extra,
  };
}

const OLD_ROWS = [
  planned('old-bar', { targetWeightLbs: 80 }),
  planned('old-cable', { exerciseId: 'cable-row', targetWeightLbs: 30.5, orderIndex: 1 }),
  planned('old-no-weight', { orderIndex: 2 }),
];
const SCALED_ROWS = [
  planned('bar', { targetWeightLbs: 80, targetWeightScale: 'bar_total' }),
  planned('unit', { targetWeightLbs: 30, targetWeightScale: 'each_unit', orderIndex: 1 }),
  planned('unknown', { targetWeightLbs: 50, orderIndex: 2 }),
];

let dir: string;
let path: string;

async function seed(rows: readonly StoredPlannedExercise[]): Promise<void> {
  const store = openTestStore({ path });
  await store.putTrainingProgram({ id: 'p', name: 'p', createdAt: '2026-03-02T12:00:00.000Z' });
  await store.putTrainingBlock({
    id: 'b',
    programId: 'p',
    name: 'b',
    orderIndex: 0,
    weeksCount: 1,
  });
  await store.putTrainingWeek({
    id: 'w',
    blockId: 'b',
    orderIndex: 0,
    name: 'w',
    weekIndex: 1,
    isDeload: false,
  });
  await store.putWorkoutTemplate({ id: TEMPLATE_ID, weekId: 'w', name: 't', orderIndex: 0 });
  for (const row of rows) await store.putPlannedExercise(row);
  await store.close();
}

function onDb<T>(read: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(path);
  try {
    return read(db);
  } finally {
    db.close();
  }
}

const userVersion = (): unknown =>
  onDb((db) => (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);

const columns = (): string[] =>
  onDb((db) =>
    (db.prepare('PRAGMA table_xinfo(planned_exercises)').all() as { name: string }[])
      .map((c) => c.name)
      .sort(),
  );

async function readRows(): Promise<StoredPlannedExercise[]> {
  const store = openTestStore({ path });
  const rows = await store.getPlannedExercisesForTemplate(TEMPLATE_ID);
  await store.close();
  return rows;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'vmcp-v56-'));
  path = join(dir, 'store.sqlite');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('v55 -> v56 migration (VW-1176)', () => {
  it('keeps every old weight and leaves every old scale empty, however often it opens', async () => {
    await seed(OLD_ROWS);
    const fresh = columns();
    onDb((db) => db.exec(V55_SHAPE));

    const first = await readRows();
    const second = await readRows();

    expect(userVersion()).toBe(59);
    expect(first).toEqual(OLD_ROWS);
    expect(second).toEqual(OLD_ROWS);
    expect(columns()).toEqual(fresh);
  });

  it('stores and reads back each scale, and refuses any other word', async () => {
    await seed(SCALED_ROWS);

    expect(await readRows()).toEqual(SCALED_ROWS);
    expect(() =>
      onDb((db) => db.exec(`UPDATE planned_exercises SET target_weight_scale = 'per_hand'`)),
    ).toThrow(/CHECK/);
  });

  it('keeps the scale through a re-order and through a neighbour being deleted', async () => {
    await seed(SCALED_ROWS);
    const store = openTestStore({ path });
    await store.patchPlannedExercise('bar', (live) => ({ ...live, orderIndex: 5 }));
    await store.deletePlannedExercise('unknown');
    await store.close();

    const scales = (await readRows()).map((row) => [row.id, row.targetWeightScale]);
    expect(scales).toEqual([
      ['unit', 'each_unit'],
      ['bar', 'bar_total'],
    ]);
  });

  it('leaves an imported weight unknown, even over a row that had a scale', async () => {
    await seed([]);
    const store = openTestStore({ path });
    const { id: _id, workoutTemplateId: _template, ...exercise } = planned('x');
    const tree = [
      {
        weekId: 'w',
        name: 't2',
        orderIndex: 1,
        externalId: 'synthetic-t',
        exercises: [{ ...exercise, externalId: 'synthetic-e', targetWeightLbs: 80 }],
      },
    ];
    await store.importPlanTree(tree);
    const first = await store.getPlannedExerciseByExternalId('synthetic-e');
    await store.putPlannedExercise({ ...first!, targetWeightScale: 'bar_total' });
    await store.importPlanTree(
      tree.map((t) => ({
        ...t,
        exercises: t.exercises.map((e) => ({ ...e, targetWeightLbs: 90 })),
      })),
    );
    const again = await store.getPlannedExerciseByExternalId('synthetic-e');
    await store.close();

    expect(first).not.toHaveProperty('targetWeightScale');
    expect(again).not.toHaveProperty('targetWeightScale');
  });
});

describe('the step back to v55 (VW-1176)', () => {
  it('empties a bar total before the column goes, and keeps every other weight', async () => {
    await seed(SCALED_ROWS);

    const report = stepBackToV55(path, { apply: true });

    expect(report.emptied).toBe(1);
    expect(userVersion()).toBe(55);
    expect(columns()).not.toContain('target_weight_scale');
    const weights = onDb((db) =>
      db.prepare('SELECT id, target_weight_lbs AS lbs FROM planned_exercises ORDER BY id').all(),
    );
    expect(weights.map((row) => ({ ...row }))).toEqual([
      { id: 'bar', lbs: null },
      { id: 'unit', lbs: 30 },
      { id: 'unknown', lbs: 50 },
    ]);
  });

  it('copies the store first, and the copy still holds the totals', async () => {
    await seed(SCALED_ROWS);
    const before = readFileSync(path);

    const { backupPath } = stepBackToV55(path, { apply: true });

    expect(readFileSync(backupPath as string).equals(before)).toBe(true);
  });

  it('writes nothing on a dry run', async () => {
    await seed(SCALED_ROWS);
    const before = readFileSync(path);

    expect(stepBackToV55(path)).toEqual({ emptied: 1, backupPath: null });
    expect(readFileSync(path).equals(before)).toBe(true);
  });

  it('refuses a store at another version, and makes no copy', async () => {
    await seed(SCALED_ROWS);
    onDb((db) => db.exec(V55_SHAPE));

    const now = new Date('2026-03-02T12:00:00.000Z');
    expect(() => stepBackToV55(path, { apply: true, now })).toThrow(/schema 55/);
    expect(existsSync(`${path}.backup-2026-03-02T12-00-00-000Z`)).toBe(false);
  });

  it('opens again on this build with the emptied weight still empty', async () => {
    await seed(SCALED_ROWS);
    stepBackToV55(path, { apply: true });

    const rows = await readRows();

    expect(rows.map((row) => row.targetWeightLbs)).toEqual([undefined, 30, 50]);
    expect(rows.every((row) => row.targetWeightScale === undefined)).toBe(true);
  });
});
