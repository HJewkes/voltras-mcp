// `plan.warmup_ramp` from a planned row, or from a number that says what it counts (VW-1176).
// Reading a bar's total as one unit's setting doubles every rung. Every load is invented.
//
// MUTATION CONTROL: see the sibling `.mutations.json`.

import { setCatalog } from '@voltras/workout-analytics';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ExerciseService } from '../../exercises/exercise-service.js';
import { HISTORY_SEED_EXERCISES } from '../../exercises/history-seed-catalog.js';
import { SEED_CABLE_EXERCISES } from '../../exercises/seed-catalog.js';
import type { WarmupRampInput } from '../../schemas/plan.js';
import type { ServerState } from '../../state/server-state.js';
import { openTestStore, type SessionStore } from '../../store/__tests__/open-test-store.js';
import { LOCAL_USER_ID, type SetupCard, type StoredPlannedExercise } from '../../store/types.js';

vi.mock('@voltras/node-sdk', () => ({ VoltraSDKError: class extends Error {} }));

const { buildWarmupRamp, rampRows } = await import('../warmup-ramp-tools.js');

const BAR = 'vts-squat';
const CABLE = 'cable-chest-press';
const AT = '2026-03-02T12:00:00.000Z';
const HANDLES = { units: 2, coupling: 'independent' } as const;
const ONE_BAR = { units: 2, coupling: 'rigid' } as const;

let store: SessionStore;
let exercises: ExerciseService;

beforeAll(() => {
  setCatalog([...SEED_CABLE_EXERCISES, ...HISTORY_SEED_EXERCISES]);
});

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date('2026-03-04T12:00:00.000Z'), toFake: ['Date'] });
  exercises = new ExerciseService();
  store = openTestStore();
  await store.putTrainingProgram({ id: 'p', name: 'p', createdAt: AT });
  const block = { id: 'b', programId: 'p', name: 'b', orderIndex: 0, weeksCount: 1 };
  await store.putTrainingBlock(block);
  await store.putTrainingWeek({ id: 'w', blockId: 'b', orderIndex: 0, isDeload: false });
  await store.putWorkoutTemplate({ id: 't', weekId: 'w', name: 't', orderIndex: 0 });
  for (const exerciseId of [BAR, CABLE]) await seedWorkingSet(exerciseId);
});

afterEach(async () => {
  vi.useRealTimers();
  await store.close();
});

/** A recent working set, so the ramp climbs to the working load and asks for no feeler. */
async function seedWorkingSet(exerciseId: string): Promise<void> {
  const sessionId = `past-${exerciseId}`;
  const session = { id: sessionId, startedAt: AT, endedAt: AT, exerciseId, kind: 'training' };
  await store.putSession(session as never);
  const set = { id: `set-${exerciseId}`, sessionId, exerciseId, userId: LOCAL_USER_ID };
  const reps = [{ id: `r-${exerciseId}`, setId: set.id, index: 0 }] as never;
  const done = { startedAt: AT, endedAt: AT, partial: false, weightLbs: 40, reps };
  await store.putSet({ ...set, ...done });
}

async function plan(fields: Partial<StoredPlannedExercise>): Promise<void> {
  const row = { id: 'pe', workoutTemplateId: 't', exerciseId: BAR, orderIndex: 0, targetSets: 3 };
  await store.putPlannedExercise({ ...row, ...fields });
}

async function confirmCard(exerciseId: string, card: Partial<SetupCard>): Promise<void> {
  const seen = { detectedAt: AT, confirmedAt: AT, clusterVersion: 'setup@1.0.0' };
  const key = { id: 'card', userId: LOCAL_USER_ID, exerciseId, label: 'synthetic' };
  await store.putExerciseSetup({ ...key, ...seen, card: { anchor: 'high', ...card } as SetupCard });
}

/** `sessionsOn`: a lift both units have a session open on. */
async function ramp(input: WarmupRampInput, units = 1, sessionsOn?: string) {
  const session = sessionsOn && { sessionId: 'now', exerciseId: sessionsOn };
  const slots = ['left', 'right'].slice(0, units).map((slotId) => {
    return [slotId, { slotId, client: { isConnected: true }, live: { session } }] as const;
  });
  const state = { store, exercises, slots: new Map(slots) } as unknown as ServerState;
  return buildWarmupRamp(state, input);
}

const fromPlan = (exerciseId = BAR): WarmupRampInput => ({ exerciseId, plannedExerciseId: 'pe' });
const loads = (result: Awaited<ReturnType<typeof ramp>>) => result.rows.map((r) => r.weightLbs);
/** The fixture has too little history for more than the beginner count. */
const RUNGS_OF_40 = rampRows(40, 'beginner').map((r) => r.weightLbs);

describe('plan.warmup_ramp from a planned row (VW-1176)', () => {
  it('gives 80 planned on a bar the rungs of 40 on each unit', async () => {
    await plan({ targetWeightLbs: 80, targetWeightScale: 'bar_total' });

    const result = await ramp(fromPlan(), 2);

    expect(loads(result)).toEqual(RUNGS_OF_40);
    expect(result.plannedLoad).toMatchObject({ perUnitLbs: 40, totalLbs: 80 });
  });

  it('gives no rungs for a row on a bar that never said what it counts', async () => {
    await plan({ targetWeightLbs: 80 });

    const result = await ramp(fromPlan());

    expect(result).toMatchObject({ rows: [], basis: 'load_unknown' });
    expect(result.reason).toContain('Ask');
  });

  it('gives no rungs for a row with no weight', async () => {
    await plan({});

    expect(await ramp(fromPlan())).toMatchObject({ rows: [], basis: 'load_unknown' });
  });

  it.each([
    ['no card says how they are joined', undefined, 'each_unit'],
    ['the row is unmarked', HANDLES, undefined],
  ] as const)('gives no rungs on two units when %s', async (_name, card, targetWeightScale) => {
    await plan({ exerciseId: CABLE, targetWeightLbs: 40, targetWeightScale });
    if (card !== undefined) await confirmCard(CABLE, card);

    const connected = await ramp(fromPlan(CABLE), 2);
    const named = await ramp({ ...fromPlan(CABLE), slot: 'left' }, 2, CABLE);

    for (const result of [connected, named]) {
      expect(result).toMatchObject({ rows: [], basis: 'load_unknown' });
      expect(result.reason).toContain('Two units are in use');
    }
  });

  it('gives the rungs off a bar on one unit, or on the one unit named', async () => {
    await plan({ exerciseId: CABLE, targetWeightLbs: 40 });

    expect(loads(await ramp(fromPlan(CABLE)))).toEqual(RUNGS_OF_40);
    expect(loads(await ramp({ ...fromPlan(CABLE), slot: 'left' }, 2))).toEqual(RUNGS_OF_40);
  });

  it('gives the rungs on a one-unit lift with two units connected, and asks for a check', async () => {
    await plan({ exerciseId: CABLE, targetWeightLbs: 40 });
    await confirmCard(CABLE, { units: 1, unitSlot: 'left' });

    const result = await ramp(fromPlan(CABLE), 2);

    expect(loads(result)).toEqual(RUNGS_OF_40);
    expect(result.plannedLoad).toMatchObject({ scale: 'not_stored' });
    expect(result.plannedLoad?.note).toContain('ask if it is right');
  });

  it('gives the rungs on two handles when the row says each unit', async () => {
    await plan({ exerciseId: CABLE, targetWeightLbs: 40, targetWeightScale: 'each_unit' });
    await confirmCard(CABLE, HANDLES);

    expect(loads(await ramp(fromPlan(CABLE), 2))).toEqual(RUNGS_OF_40);
  });

  it('refuses a row planned for another lift, and an id that is not a row', async () => {
    await plan({ exerciseId: CABLE, targetWeightLbs: 40 });

    await expect(ramp(fromPlan(BAR))).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    const missing = { exerciseId: BAR, plannedExerciseId: 'none' };
    await expect(ramp(missing)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('plan.warmup_ramp from a number (VW-1176)', () => {
  it.each([
    ['a catalog bar lift', BAR, undefined],
    ['a lift whose card says one bar', CABLE, ONE_BAR],
  ])('refuses a bare number on %s', async (_name, exerciseId, card) => {
    if (card !== undefined) await confirmCard(exerciseId, card);

    const refused = ramp({ exerciseId, workingWeightLbs: 80 });

    await expect(refused).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(refused).rejects.toThrow('workingWeightIs');
  });

  it('refuses a bare number when the card cannot be read', async () => {
    vi.spyOn(store, 'listExerciseSetups').mockRejectedValue(new Error('unreadable'));

    const refused = ramp({ exerciseId: CABLE, workingWeightLbs: 80 });

    await expect(refused).rejects.toThrow('workingWeightIs');
  });

  it('takes a number that says what it counts', async () => {
    const each = await ramp({
      exerciseId: BAR,
      workingWeightLbs: 40,
      workingWeightIs: 'each_unit',
    });
    const total = await ramp({
      exerciseId: BAR,
      workingWeightLbs: 81,
      workingWeightIs: 'bar_total',
    });

    expect(loads(each)).toEqual(RUNGS_OF_40);
    expect(loads(total)).toEqual(RUNGS_OF_40);
  });

  it('takes a bare number off a bar as before', async () => {
    expect(loads(await ramp({ exerciseId: CABLE, workingWeightLbs: 40 }))).toEqual(RUNGS_OF_40);
  });

  it.each([
    ['no load at all', {}],
    ['both a row and a number', { plannedExerciseId: 'pe', workingWeightLbs: 40 }],
    ['a row with a stated scale', { plannedExerciseId: 'pe', workingWeightIs: 'each_unit' }],
    ['a bar total too light to split', { workingWeightLbs: 8, workingWeightIs: 'bar_total' }],
  ] as const)('refuses %s', async (_name, input) => {
    await plan({ targetWeightLbs: 80, targetWeightScale: 'bar_total' });

    const refused = ramp({ exerciseId: BAR, ...input });

    await expect(refused).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('refuses a bar total off a bar', async () => {
    const input = {
      exerciseId: CABLE,
      workingWeightLbs: 80,
      workingWeightIs: 'bar_total',
    } as const;

    await expect(ramp(input)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
});
