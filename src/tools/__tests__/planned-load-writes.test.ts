// A planned weight from the write to the coach's reading, through the tool and the dashboard API
// (VW-1176). A wrong reading can double the load on a person. Every lift and load is invented.
//
// MUTATION CONTROL: see the sibling `.mutations.json`.

import { setCatalog } from '@voltras/workout-analytics';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createPlannedExercise, updatePlannedExercise } from '../../dashboard/plan-api.js';
import { ExerciseService } from '../../exercises/exercise-service.js';
import { HISTORY_SEED_EXERCISES } from '../../exercises/history-seed-catalog.js';
import { SEED_CABLE_EXERCISES } from '../../exercises/seed-catalog.js';
import type { PlannedLoad } from '../../plan/planned-load-read.js';
import type { ServerState } from '../../state/server-state.js';
import type { ConfirmLoadResult } from '../plan-confirm-load.js';
import { openTestStore, type SessionStore } from '../../store/__tests__/open-test-store.js';
import { LOCAL_USER_ID, type SetupCard, type StoredPlannedExercise } from '../../store/types.js';
import { CORE_TOOL_NAMES } from '../../tool-registry.js';

vi.mock('@voltras/node-sdk', () => ({ VoltraSDKError: class extends Error {} }));

const { registerPlanTools } = await import('../plan-tools.js');

type Callback = (args: unknown) => Promise<{ content: { text: string }[]; isError?: boolean }>;
type Row = StoredPlannedExercise & { plannedLoad?: PlannedLoad };

const BAR = 'vts-squat';
const CABLE = 'cable-chest-press';
const AT = '2026-03-02T12:00:00.000Z';

let store: SessionStore;
let state: ServerState;
let callbacks: Map<string, Callback>;

beforeAll(() => {
  setCatalog([...SEED_CABLE_EXERCISES, ...HISTORY_SEED_EXERCISES]);
});

beforeEach(async () => {
  store = openTestStore();
  await store.putTrainingProgram({ id: 'p', name: 'p', createdAt: AT });
  await store.putTrainingBlock({
    id: 'b',
    programId: 'p',
    name: 'b',
    orderIndex: 0,
    weeksCount: 1,
  });
  await store.putTrainingWeek({ id: 'w', blockId: 'b', orderIndex: 0, isDeload: false });
  await store.putWorkoutTemplate({ id: 't', weekId: 'w', name: 't', orderIndex: 0 });
  state = {
    config: { adapter: 'node' },
    store,
    exercises: new ExerciseService(),
    slots: new Map(),
  } as unknown as ServerState;
  callbacks = new Map();
  const placeholders = new Map(
    CORE_TOOL_NAMES.filter((name) => name.startsWith('plan.')).map((name) => [
      name,
      { update: (u: { callback: Callback }) => callbacks.set(name, u.callback), remove: () => {} },
    ]),
  );
  registerPlanTools({} as never, state, placeholders as never);
});

afterEach(async () => {
  await store.close();
});

async function call<T>(tool: string, args: unknown): Promise<T> {
  const result = await callbacks.get(tool)!(args);
  expect(result.isError, result.content[0]!.text).not.toBe(true);
  return JSON.parse(result.content[0]!.text) as T;
}

async function create(fields: Partial<StoredPlannedExercise>): Promise<Row> {
  const row = { workoutTemplateId: 't', exerciseId: BAR, orderIndex: 0, targetSets: 3 };
  const reply = await call<{ plannedExercise: Row }>('plan.exercise.create', { ...row, ...fields });
  return reply.plannedExercise;
}

async function seedOldRow(fields: Partial<StoredPlannedExercise> = {}): Promise<void> {
  const row = { id: 'old', workoutTemplateId: 't', exerciseId: BAR, orderIndex: 0, targetSets: 3 };
  await store.putPlannedExercise({ ...row, targetWeightLbs: 80, ...fields });
}

const stored = async (id: string): Promise<string | undefined> =>
  (await store.getPlannedExercise(id))?.targetWeightScale;

async function readBack(id: string): Promise<PlannedLoad | undefined> {
  const reply = await call<{ plannedExercises: Row[] }>('plan.next_workout', {});
  return reply.plannedExercises.find((row) => row.id === id)?.plannedLoad;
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

describe('plan.exercise.create (VW-1176)', () => {
  it('stores a new weight on a shared bar as a total and reads it back per unit', async () => {
    const row = await create({ targetWeightLbs: 145 });

    expect(await stored(row.id)).toBe('bar_total');
    expect(row.plannedLoad).toEqual({
      kind: 'set',
      perUnitLbs: 72,
      totalLbs: 144,
      leftOffLbs: 1,
      note: '144 lb both cables together, 72 lb each unit',
    });
  });

  it('leaves a weight unmarked while no card says how two units are joined', async () => {
    const row = await create({ exerciseId: CABLE, targetWeightLbs: 140 });

    expect(await stored(row.id)).toBeUndefined();
    expect(row.plannedLoad).toMatchObject({ perUnitLbs: 140, joining: 'not_stated' });
    expect(row.plannedLoad).not.toHaveProperty('scale');
  });

  it('asks about a weight written before a card said separate handles', async () => {
    const row = await create({ id: 'new', exerciseId: CABLE, targetWeightLbs: 140 });
    await confirmCard(CABLE, { units: 2, coupling: 'independent' });

    expect(await readBack(row.id)).toMatchObject({ kind: 'set', scale: 'not_stored' });
    expect(await readBack(row.id)).not.toHaveProperty('joining');
  });

  it('gives no load for a weight written before a card said one bar', async () => {
    const row = await create({ id: 'new', exerciseId: CABLE, targetWeightLbs: 140 });
    await confirmCard(CABLE, { units: 2, coupling: 'rigid' });

    expect(await readBack(row.id)).toMatchObject({ kind: 'no_load', reason: 'scale_unknown' });
  });

  it("marks a weight as one unit's once a card says separate handles", async () => {
    await confirmCard(CABLE, { units: 2, coupling: 'independent' });

    const row = await create({ exerciseId: CABLE, targetWeightLbs: 40 });

    expect(await stored(row.id)).toBe('each_unit');
    expect(row.plannedLoad).toEqual({
      kind: 'set',
      perUnitLbs: 40,
      leftOffLbs: 0,
      note: '40 lb each unit',
    });
  });

  it('leaves an old weight unknown when the row is sent again to change its reps', async () => {
    await seedOldRow();

    const row = await create({ id: 'old', targetWeightLbs: 80, targetRepsLow: 5 });

    expect(await stored('old')).toBeUndefined();
    expect(row.plannedLoad).toMatchObject({ kind: 'no_load', reason: 'scale_unknown' });
  });

  it('marks a confirmed weight sent again after a write without it', async () => {
    await seedOldRow();

    await create({ id: 'old' });
    await create({ id: 'old', targetWeightLbs: 80 });

    expect(await stored('old')).toBe('bar_total');
  });

  it('keeps an imported row imported, so its unclear weight still gives no load', async () => {
    await seedOldRow({ exerciseId: CABLE, externalId: 'synthetic-item' });

    const row = await create({ id: 'old', exerciseId: CABLE, targetWeightLbs: 80 });

    expect((await store.getPlannedExercise('old'))?.externalId).toBe('synthetic-item');
    expect(row.plannedLoad).toMatchObject({ kind: 'no_load', reason: 'scale_unknown' });
  });
});

describe('the dashboard plan API (VW-1176)', () => {
  it('stamps a new row by the lift', async () => {
    await confirmCard(CABLE, { units: 2, coupling: 'independent' });
    const onBar = { exerciseId: BAR, targetWeightLbs: 80 };
    const offBar = { exerciseId: CABLE, targetWeightLbs: 40 };

    const bar = await createPlannedExercise(store, state, 't', onBar);
    const cable = await createPlannedExercise(store, state, 't', offBar);

    expect(await stored(bar.plannedExercise.id)).toBe('bar_total');
    expect(await stored(cable.plannedExercise.id)).toBe('each_unit');
  });

  it('leaves an old weight unknown when an edit sends it unchanged, or not at all', async () => {
    await seedOldRow();

    await updatePlannedExercise(store, state, 'old', { targetWeightLbs: 80, targetSets: 4 });
    await updatePlannedExercise(store, state, 'old', { targetSets: 5 });

    expect(await stored('old')).toBeUndefined();
  });

  it('stamps a changed weight, and keeps it through an edit with no weight', async () => {
    await seedOldRow();

    await updatePlannedExercise(store, state, 'old', { targetWeightLbs: 90 });
    await updatePlannedExercise(store, state, 'old', { targetSets: 4 });

    expect(await stored('old')).toBe('bar_total');
  });

  it('leaves a new weight unmarked when the card cannot be read', async () => {
    await seedOldRow();
    const failing = { listExerciseSetups: () => Promise.reject(new Error('synthetic failure')) };
    const units = { store: failing, exercises: state.exercises };

    await updatePlannedExercise(store, units, 'old', { targetWeightLbs: 90 });

    expect(await stored('old')).toBeUndefined();
  });

  it('leaves a new weight unmarked when the lift changed while the card was read', async () => {
    await seedOldRow({ exerciseId: BAR });
    const swapping = {
      listExerciseSetups: async () => {
        await seedOldRow({ exerciseId: CABLE });
        return [];
      },
    };
    const units = { store: swapping, exercises: state.exercises };

    await updatePlannedExercise(store, units, 'old', { targetWeightLbs: 90 });

    expect(await stored('old')).toBeUndefined();
  });
});

describe('who set a load (VW-1298)', () => {
  const DUMBBELLS = 'dumbbell-bench-press';
  const said = async (id: string) => {
    const row = await store.getPlannedExercise(id);
    return [row?.loadReason?.code, row?.targetLoadBasis];
  };
  const RULE = { code: 'load_last_block' };

  it('is the coach for a new number, and nobody for a row with none', async () => {
    const pair = { exerciseId: DUMBBELLS, targetWeightLbs: 100 };
    const row = await create({ ...pair, targetLoadBasis: 'dumbbell_pair' });
    const unsaid = await create(pair);
    const none = await create({});

    expect(await said(row.id)).toEqual(['coach_set', 'dumbbell_pair']);
    expect(await said(unsaid.id)).toEqual(['coach_set', undefined]);
    expect(await said(none.id)).toEqual([undefined, undefined]);
  });

  it('stays with the number through a write that leaves it as it was', async () => {
    const row = { exerciseId: DUMBBELLS, targetWeightLbs: 50 };
    await seedOldRow({ ...row, loadReason: RULE, targetLoadBasis: 'dumbbell_each' });

    await create({ id: 'old', ...row, targetRepsLow: 5 });
    await updatePlannedExercise(store, state, 'old', { targetSets: 5 });
    expect(await said('old')).toEqual(['load_last_block', 'dumbbell_each']);

    await updatePlannedExercise(store, state, 'old', { targetWeightLbs: 60 });
    expect(await said('old')).toEqual(['you_changed', 'dumbbell_each']);
    await create({ id: 'old', ...row, targetWeightLbs: 70 });
    expect(await said('old')).toEqual(['coach_set', undefined]);
  });

  it('is the lifter where the same number is for the pair now', async () => {
    const row = { exerciseId: DUMBBELLS, targetWeightLbs: 50 };
    await seedOldRow({ ...row, loadReason: RULE, targetLoadBasis: 'dumbbell_each' });

    await updatePlannedExercise(store, state, 'old', { targetLoadBasis: 'dumbbell_pair' });
    expect(await said('old')).toEqual(['you_changed', 'dumbbell_pair']);
  });

  it.each([
    ['a lift not done with two dumbbells', { exerciseId: BAR, targetWeightLbs: 80 }],
    ['a row with no weight', { exerciseId: DUMBBELLS }],
  ])('refuses each or pair from the dashboard on %s', async (_name, body) => {
    const add = { ...body, targetLoadBasis: 'dumbbell_each' };
    await expect(createPlannedExercise(store, state, 't', add)).rejects.toMatchObject({
      code: 'invalid_input',
      field: 'targetLoadBasis',
    });
    expect(await store.getPlannedExercisesForTemplate('t')).toEqual([]);
  });

  it('is the lifter for a row added on the dashboard', async () => {
    const body = { exerciseId: DUMBBELLS, targetWeightLbs: 50 };
    const { plannedExercise } = await createPlannedExercise(store, state, 't', body);
    expect(await said(plannedExercise.id)).toEqual(['you_changed', undefined]);
  });

  it.each([
    ['a lift not done with two dumbbells', { exerciseId: BAR, targetWeightLbs: 80 }],
    ['a row with no weight', { exerciseId: DUMBBELLS }],
  ])('refuses a word for the pair on %s', async (_name, fields) => {
    const row = { workoutTemplateId: 't', orderIndex: 0, targetSets: 3, ...fields };
    const args = { ...row, targetLoadBasis: 'dumbbell_pair' };
    const result = await callbacks.get('plan.exercise.create')!(args);
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('targetLoadBasis');
  });

  it('doubles what was lifted with the load, once the lifter says it was each unit', async () => {
    const from = { rule: 'last_working_sets', on: '2026-02-26', liftedLbs: 80 } as const;
    await seedOldRow({ loadReason: { ...RULE, from } });
    const rows = [{ plannedExerciseId: 'old', targetWeightLbs: 80 }];

    await call('plan.exercise.confirm_load', { exerciseId: BAR, answer: 'each_unit', rows });

    expect(await store.getPlannedExercise('old')).toMatchObject({
      targetWeightLbs: 160,
      loadReason: { ...RULE, from: { ...from, liftedLbs: 160 } },
    });
  });
});

describe('what the coach reads (VW-1176)', () => {
  async function seedThreeRows(): Promise<void> {
    await create({ id: 'new', targetWeightLbs: 140 });
    await seedOldRow({ orderIndex: 1 });
    await seedOldRow({ id: 'none', orderIndex: 2, targetWeightLbs: undefined });
  }

  it.each([
    ['plan.next_workout', {}],
    ['plan.exercise.list_for_template', { workoutTemplateId: 't' }],
  ])('%s carries the reading on each row with a weight', async (tool, args) => {
    await seedThreeRows();

    const { plannedExercises } = await call<{ plannedExercises: Row[] }>(tool, args);

    const loads = plannedExercises.map((row) => row.plannedLoad);
    expect(loads[0]).toMatchObject({ kind: 'set', perUnitLbs: 70, totalLbs: 140 });
    expect(loads[1]).toMatchObject({ kind: 'no_load', reason: 'scale_unknown' });
    expect(loads[1]?.note).toMatch(/set no load/);
    expect(plannedExercises[2]).not.toHaveProperty('plannedLoad');
  });

  it('says so when a row on two handles never said what its number counts', async () => {
    await confirmCard(CABLE, { units: 2, coupling: 'independent' });
    await seedOldRow({ exerciseId: CABLE });
    await create({ id: 'new', exerciseId: CABLE, targetWeightLbs: 40, orderIndex: 1 });

    const reply = await call<{ plannedExercises: Row[] }>('plan.next_workout', {});
    const [old, marked] = reply.plannedExercises.map((row) => row.plannedLoad);

    expect(old).toMatchObject({ kind: 'set', perUnitLbs: 80, scale: 'not_stored' });
    expect(old?.note).toMatch(/ask before the first set/);
    expect(marked).not.toHaveProperty('scale');
  });

  it('asks about an unmarked number on a bar lift once its card says one unit', async () => {
    await seedOldRow();
    await confirmCard(BAR, { units: 1, unitSlot: 'left' });

    expect(await readBack('old')).toMatchObject({
      kind: 'set',
      scale: 'not_stored',
      note: '80 lb each unit. Say the number and ask if it is right.',
    });
  });

  it('asks about an unmarked number moved from a shared bar to a one-unit lift', async () => {
    await seedOldRow();
    await confirmCard(CABLE, { units: 1, unitSlot: 'left' });

    const moved = await create({ id: 'old', exerciseId: CABLE, targetWeightLbs: 80 });

    expect(moved.plannedLoad).toMatchObject({ kind: 'set', scale: 'not_stored' });
    expect(await readBack('old')).toMatchObject({ kind: 'set', scale: 'not_stored' });
  });

  it('does not ask about a number written for one unit', async () => {
    await confirmCard(CABLE, { units: 1, unitSlot: 'left' });

    const row = await create({ exerciseId: CABLE, targetWeightLbs: 40 });

    expect(row.plannedLoad).toMatchObject({ kind: 'set', perUnitLbs: 40 });
    expect(row.plannedLoad).not.toHaveProperty('scale');
  });

  it('gives a load once plan.exercise.confirm_load has stored the answer', async () => {
    await seedOldRow();
    const rows = [{ plannedExerciseId: 'old', targetWeightLbs: 80 }];

    await call('plan.exercise.confirm_load', { exerciseId: BAR, answer: 'bar_total', rows });

    expect(await readBack('old')).toMatchObject({ kind: 'set', perUnitLbs: 40, totalLbs: 80 });
  });

  it('plan.exercise.confirm_load leaves out a workout trained and over', async () => {
    await store.putWorkoutTemplate({ id: 't2', weekId: 'w', name: 't2', orderIndex: 1 });
    await seedOldRow({ id: 'done' });
    await seedOldRow({ id: 'ahead', workoutTemplateId: 't2' });
    await store.putSession({ id: 's', startedAt: AT, endedAt: AT });
    await call('plan.attach_to_session', { sessionId: 's', workoutTemplateId: 't' });

    const next = await call<{ plannedExercises: Row[] }>('plan.next_workout', {});
    const list = await call<ConfirmLoadResult>('plan.exercise.confirm_load', { exerciseId: BAR });
    const rows = [{ plannedExerciseId: 'ahead', targetWeightLbs: 80 }];
    await call('plan.exercise.confirm_load', { exerciseId: BAR, answer: 'each_unit', rows });

    expect(next.plannedExercises.map((row) => row.id)).toEqual(['ahead']);
    expect(list.stillUnmarked.map((row) => row.plannedExerciseId)).toEqual(['ahead']);
    expect(await stored('done')).toBeUndefined();
    expect((await store.getPlannedExercise('done'))?.targetWeightLbs).toBe(80);
    expect((await store.getPlannedExercise('ahead'))?.targetWeightLbs).toBe(160);
  });

  it('plan.suggest_progression carries it on the planned row', async () => {
    await create({ targetWeightLbs: 140 });

    const reply = await call<{ plannedExercise: Row }>('plan.suggest_progression', {
      exerciseId: BAR,
    });

    expect(reply.plannedExercise.plannedLoad).toMatchObject({ perUnitLbs: 70, totalLbs: 140 });
  });

  it('gives no load once the card no longer matches what the plan was written for', async () => {
    await create({ id: 'new', targetWeightLbs: 140 });
    await confirmCard(BAR, { units: 2, coupling: 'independent' });

    const reply = await call<{ plannedExercises: Row[] }>('plan.next_workout', {});

    expect(reply.plannedExercises[0]?.plannedLoad).toMatchObject({
      kind: 'no_load',
      reason: 'scale_mismatch',
    });
  });
});
