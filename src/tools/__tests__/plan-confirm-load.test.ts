// One answer for a lift's unmarked planned weights (VW-1176). "Each" on a shared bar doubles the
// stored number, so a wrong write can double the load on a person. Every row here is invented.
//
// MUTATION CONTROL: see the sibling `.mutations.json`.

import { setCatalog } from '@voltras/workout-analytics';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ExerciseService } from '../../exercises/exercise-service.js';
import { HISTORY_SEED_EXERCISES } from '../../exercises/history-seed-catalog.js';
import { SEED_CABLE_EXERCISES } from '../../exercises/seed-catalog.js';
import { PlanExerciseConfirmLoadInput } from '../../schemas/plan.js';
import type { ServerState } from '../../state/server-state.js';
import { openTestStore, type SessionStore } from '../../store/__tests__/open-test-store.js';
import { SqliteSessionStore } from '../../store/sqlite-store.js';
import {
  LOCAL_USER_ID,
  type PlanImportTemplate,
  type SetupCard,
  type StoredPlannedExercise,
} from '../../store/types.js';
import { confirmPlannedLoad, type ConfirmLoadResult } from '../plan-confirm-load.js';

const BAR = 'vts-squat';
const CABLE = 'cable-chest-press';
const AT = '2026-03-02T12:00:00.000Z';

let store: SessionStore;
let state: Pick<ServerState, 'store' | 'exercises'>;

beforeAll(() => {
  setCatalog([...SEED_CABLE_EXERCISES, ...HISTORY_SEED_EXERCISES]);
});

beforeEach(async () => {
  store = openTestStore();
  await seedProgram('old', '2026-01-01T12:00:00.000Z');
  await seedProgram('now', AT);
  state = { store, exercises: new ExerciseService() };
});

afterEach(async () => {
  vi.restoreAllMocks();
  await store.close();
});

/** A program of one week with two workouts, `<id>-t0` and `<id>-t1`. */
async function seedProgram(id: string, createdAt: string): Promise<void> {
  await store.putTrainingProgram({ id, name: id, createdAt });
  const block = { id: `${id}-b`, programId: id, name: 'b', orderIndex: 0, weeksCount: 1 };
  await store.putTrainingBlock(block);
  await store.putTrainingWeek({ id: `${id}-w`, blockId: block.id, orderIndex: 0, isDeload: false });
  for (const n of [0, 1]) {
    const template = { id: `${id}-t${n}`, weekId: `${id}-w`, name: `day ${n}`, orderIndex: n };
    await store.putWorkoutTemplate(template);
  }
}

async function seedRow(id: string, fields: Partial<StoredPlannedExercise> = {}): Promise<void> {
  const row = { id, workoutTemplateId: 'now-t0', exerciseId: BAR, orderIndex: 0, targetSets: 3 };
  await store.putPlannedExercise({ ...row, targetWeightLbs: 80, ...fields });
}

async function confirmCard(exerciseId: string, card: Partial<SetupCard>): Promise<void> {
  await store.putExerciseSetup({
    id: `setup-${exerciseId}`,
    userId: LOCAL_USER_ID,
    exerciseId,
    label: 'synthetic',
    detectedAt: AT,
    confirmedAt: AT,
    clusterVersion: 'setup@1.0.0',
    card: { anchor: 'high', ...card },
  });
}

/** Links a session to the workout, which is what makes `plan.next_workout` pass over it. */
async function link(workoutTemplateId: string, endedAt?: string): Promise<void> {
  await store.putSession({ id: 's', startedAt: AT, ...(endedAt ? { endedAt } : {}) });
  await store.putProgramAssignment({ id: 'x', sessionId: 's', workoutTemplateId, assignedAt: AT });
}

const confirm = async (input: unknown): Promise<ConfirmLoadResult> =>
  confirmPlannedLoad(state, PlanExerciseConfirmLoadInput.parse(input));

const told = (plannedExerciseId: string, targetWeightLbs = 80): object => ({
  plannedExerciseId,
  targetWeightLbs,
});

async function stored(id: string): Promise<[number | undefined, string | undefined]> {
  const row = await store.getPlannedExercise(id);
  return [row?.targetWeightLbs, row?.targetWeightScale];
}

describe('plan.exercise.confirm_load listing (VW-1176)', () => {
  it('lists every unmarked row of the lift in the active program and writes nothing', async () => {
    await seedRow('a');
    await seedRow('b', { workoutTemplateId: 'now-t1', targetWeightLbs: 90 });
    await seedRow('marked', { targetWeightScale: 'bar_total' });
    await seedRow('other-lift', { exerciseId: CABLE });
    await seedRow('no-weight', { targetWeightLbs: undefined });
    await seedRow('old-program', { workoutTemplateId: 'old-t0' });

    const list = await confirm({ exerciseId: BAR });

    expect(list).toMatchObject({ written: false, units: 'shared_bar', answered: [] });
    expect(list.stillUnmarked).toEqual([
      { plannedExerciseId: 'a', targetWeightLbs: 80, workout: 'day 0', imported: false },
      { plannedExerciseId: 'b', targetWeightLbs: 90, workout: 'day 1', imported: false },
    ]);
    expect(await stored('a')).toEqual([80, undefined]);
  });

  it.each([
    ['only in their numbers', '4 x 6 @ 85.5 lb', false],
    ['in their words', '3 x 8 @ 80 lb per side', true],
    ['because one has none', undefined, true],
  ])('shows the texts and says if they differ %s', async (_case, notes, textsDiffer) => {
    await seedRow('a', { notes: '3 x 8 @ 80 lb', externalId: 'synthetic-1' });
    await seedRow('b', { notes });

    const list = await confirm({ exerciseId: BAR });

    expect(list.stillUnmarked[0]).toMatchObject({ text: '3 x 8 @ 80 lb', imported: true });
    expect(list.textsDiffer).toBe(textsDiffer);
    expect(list.note.includes('`skip`')).toBe(textsDiffer);
  });

  it('refuses rows sent without an answer', async () => {
    await seedRow('a');

    await expect(confirm({ exerciseId: BAR, rows: [told('a')] })).rejects.toThrow(/need an/);
  });
});

describe('plan.exercise.confirm_load on a shared bar (VW-1176)', () => {
  it('keeps the number and marks it when the answer is both cables together', async () => {
    await seedRow('a');

    const reply = await confirm({ exerciseId: BAR, answer: 'bar_total', rows: [told('a')] });

    expect(await stored('a')).toEqual([80, 'bar_total']);
    expect(reply.answered[0]).toMatchObject({ oldWeightLbs: 80, newWeightLbs: 80 });
  });

  it('doubles the number when the answer is each unit, and reads it back', async () => {
    await seedRow('a');
    await seedRow('b', { workoutTemplateId: 'now-t1', targetWeightLbs: 90 });

    const rows = [told('a'), told('b', 90)];
    const reply = await confirm({ exerciseId: BAR, answer: 'each_unit', rows });

    expect(await stored('a')).toEqual([160, 'bar_total']);
    expect(await stored('b')).toEqual([180, 'bar_total']);
    expect(reply).toMatchObject({ written: true, stillUnmarked: [] });
    expect(reply.answered[0]).toMatchObject({
      plannedExerciseId: 'a',
      oldWeightLbs: 80,
      newWeightLbs: 160,
      targetWeightScale: 'bar_total',
      plannedLoad: { kind: 'set', perUnitLbs: 80, totalLbs: 160 },
    });
  });

  it('never doubles twice', async () => {
    await seedRow('a');
    const input = { exerciseId: BAR, answer: 'each_unit' };
    await confirm({ ...input, rows: [told('a')] });

    await expect(confirm({ ...input, rows: [told('a')] })).rejects.toThrow(/not an unmarked row/);
    await expect(confirm({ ...input, rows: [told('a', 160)] })).rejects.toThrow(/not an unmarked/);

    expect(await stored('a')).toEqual([160, 'bar_total']);
  });

  it('writes none of the rows when one is over what a unit holds', async () => {
    await seedRow('a');
    await seedRow('b', { targetWeightLbs: 201 });
    const rows = [told('a'), told('b', 201)];

    const each = confirm({ exerciseId: BAR, answer: 'each_unit', rows });

    await expect(each).rejects.toThrow(/One unit holds 200 lb at most/);
    expect(await stored('a')).toEqual([80, undefined]);
    await confirm({ exerciseId: BAR, answer: 'bar_total', rows });
    expect(await stored('b')).toEqual([201, 'bar_total']);
  });

  it('takes the most one unit holds', async () => {
    await seedRow('a', { targetWeightLbs: 200 });

    await confirm({ exerciseId: BAR, answer: 'each_unit', rows: [told('a', 200)] });

    expect(await stored('a')).toEqual([400, 'bar_total']);
  });

  it('writes no row when a later write fails', async () => {
    await seedRow('a');
    await seedRow('b', { orderIndex: 1 });
    const put = SqliteSessionStore.prototype.putPlannedExercise;
    vi.spyOn(SqliteSessionStore.prototype, 'putPlannedExercise').mockImplementation(function (
      this: SqliteSessionStore,
      row,
    ) {
      return row.id === 'b' ? Promise.reject(new Error('synthetic failure')) : put.call(this, row);
    });
    const rows = [told('a'), told('b')];

    const each = confirm({ exerciseId: BAR, answer: 'each_unit', rows });

    await expect(each).rejects.toThrow('synthetic failure');
    expect(await stored('a')).toEqual([80, undefined]);
  });
});

describe('plan.exercise.confirm_load rows (VW-1176)', () => {
  beforeEach(async () => {
    await seedRow('a');
    await seedRow('b', { orderIndex: 1 });
  });

  it('leaves a skipped row unmarked and says so', async () => {
    const input = { exerciseId: BAR, answer: 'each_unit', rows: [told('a')], skip: ['b'] };

    const reply = await confirm(input);

    expect(reply.stillUnmarked.map((row) => row.plannedExerciseId)).toEqual(['b']);
    expect(await stored('b')).toEqual([80, undefined]);
  });

  it.each<[string, object[], string[], RegExp]>([
    ['a row is left out', [told('a')], [], /skip`: b/],
    ['a row is in both lists', [told('a'), told('b')], ['b'], /named twice/],
    ['a row is named twice', [told('a'), told('a')], ['b'], /named twice/],
    ['a weight has changed', [told('a'), told('b', 70)], [], /now 80 lb, not 70 lb/],
    ['a row does not exist', [told('a'), told('b'), told('c')], [], /"c" is not an unmarked/],
    ['every row is skipped', [], ['a', 'b'], /needs `rows`/],
  ])('writes nothing when %s', async (_case, rows, skip, message) => {
    const each = confirm({ exerciseId: BAR, answer: 'each_unit', rows, skip });

    await expect(each).rejects.toThrow(message);
    expect(await stored('a')).toEqual([80, undefined]);
    expect(await stored('b')).toEqual([80, undefined]);
  });

  it.each([
    ['another lift', { exerciseId: CABLE }],
    ['another program', { workoutTemplateId: 'old-t0' }],
    ['a finished workout', { workoutTemplateId: 'now-t1' }],
  ])('refuses a row of %s', async (_case, fields) => {
    await seedRow('stranger', fields);
    await link('now-t1', AT);
    const rows = [told('a'), told('b'), told('stranger')];

    const total = confirm({ exerciseId: BAR, answer: 'bar_total', rows });

    await expect(total).rejects.toThrow(/"stranger" is not an unmarked row/);
  });
});

describe('plan.exercise.confirm_load during a workout (VW-1176)', () => {
  const LATER = '2026-03-02T13:00:00.000Z';

  it('lists and answers a linked workout while its session is open', async () => {
    await seedRow('a');
    await link('now-t0');

    const list = await confirm({ exerciseId: BAR });
    await confirm({ exerciseId: BAR, answer: 'each_unit', rows: [told('a')] });

    expect(list.stillUnmarked.map((row) => row.plannedExerciseId)).toEqual(['a']);
    expect(await stored('a')).toEqual([160, 'bar_total']);
  });

  it('does neither once the session has ended', async () => {
    await seedRow('a');
    await link('now-t0', LATER);

    const list = await confirm({ exerciseId: BAR });
    const each = confirm({ exerciseId: BAR, answer: 'each_unit', rows: [told('a')] });

    expect(list.stillUnmarked).toEqual([]);
    await expect(each).rejects.toThrow(/not an unmarked row/);
    expect(await stored('a')).toEqual([80, undefined]);
  });

  it('keeps a workout trained before while a second session on it is open', async () => {
    await seedRow('a');
    await link('now-t0', LATER);
    await store.putSession({ id: 's2', startedAt: LATER });
    const again = { id: 'x2', sessionId: 's2', workoutTemplateId: 'now-t0', assignedAt: LATER };
    await store.putProgramAssignment(again);

    expect((await confirm({ exerciseId: BAR })).stillUnmarked).toHaveLength(1);
  });
});

describe('plan.exercise.confirm_load off a shared bar (VW-1176)', () => {
  it.each<[string, Partial<SetupCard>]>([
    ['two handles', { units: 2, coupling: 'independent' }],
    ['one unit', { units: 1, unitSlot: 'left' }],
  ])('marks each unit on %s without doubling, and refuses a total', async (_case, card) => {
    await confirmCard(CABLE, card);
    await seedRow('a', { exerciseId: CABLE });
    const input = { exerciseId: CABLE, rows: [told('a')] };

    await expect(confirm({ ...input, answer: 'bar_total' })).rejects.toThrow(/not on a shared bar/);
    expect(await stored('a')).toEqual([80, undefined]);
    const reply = await confirm({ ...input, answer: 'each_unit' });

    expect(await stored('a')).toEqual([80, 'each_unit']);
    expect(reply.answered[0]?.plannedLoad).toMatchObject({ kind: 'set', perUnitLbs: 80 });
    expect(reply.answered[0]?.plannedLoad).not.toHaveProperty('scale');
  });

  it.each(['each_unit', 'bar_total'])(
    'refuses %s until a card says how the units are joined',
    async (answer) => {
      await seedRow('a', { exerciseId: CABLE });

      const early = confirm({ exerciseId: CABLE, answer, rows: [told('a')] });

      await expect(early).rejects.toThrow(/confirm the card first/);
      expect(await stored('a')).toEqual([80, undefined]);
    },
  );
});

describe('plan.exercise.confirm_load and a re-import (VW-1176)', () => {
  const tree = (notes?: string): PlanImportTemplate[] => [
    {
      externalId: 'synthetic-workout',
      weekId: 'now-w',
      name: 'imported',
      orderIndex: 2,
      exercises: [
        {
          externalId: 'synthetic-item',
          exerciseId: BAR,
          orderIndex: 0,
          targetSets: 3,
          targetWeightLbs: 80,
          ...(notes === undefined ? {} : { notes }),
        },
      ],
    },
  ];

  async function answerEachThenReimport(notes?: string): Promise<string> {
    await store.importPlanTree(tree(notes));
    const id = (await store.getPlannedExerciseByExternalId('synthetic-item'))!.id;
    await confirm({ exerciseId: BAR, answer: 'each_unit', rows: [told(id)] });
    expect(await stored(id)).toEqual([160, 'bar_total']);
    await store.importPlanTree(tree(notes));
    return id;
  }

  it('keeps a doubled answer while the text is the same', async () => {
    const id = await answerEachThenReimport('3 x 8 @ 80 lb');

    expect(await stored(id)).toEqual([160, 'bar_total']);
    expect((await confirm({ exerciseId: BAR })).stillUnmarked).toEqual([]);
  });

  it('asks again after a doubled row with no text, and never reads it as a total of 80', async () => {
    const id = await answerEachThenReimport();

    expect(await stored(id)).toEqual([80, undefined]);
    const again = (await confirm({ exerciseId: BAR })).stillUnmarked;
    expect(again.map((row) => row.plannedExerciseId)).toEqual([id]);
  });
});
