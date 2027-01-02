// What was lifted becomes the weight of the workouts ahead (VW-1298). Made-up plan and sets.
//
// MUTATION CONTROL: `lifted-to-plan.test.mutations.json`.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { openTestStore } from '../../store/__tests__/open-test-store.js';
import {
  LOCAL_USER_ID,
  type SessionStore,
  type StoredPlannedExercise,
  type StoredSet,
} from '../../store/types.js';
import { carryLiftedWeights } from '../lifted-to-plan.js';

const LIFT = 'cable-squat';
const DAY_1 = '2027-01-04';
const DAY_2 = '2027-01-06';
/** By workout: its week. `easy` is in the easy week. */
const WORKOUTS = { mon: 'week-1', wed: 'week-1', later: 'week-2', easy: 'week-3' } as const;
type Workout = keyof typeof WORKOUTS;

let store: SessionStore;

beforeEach(async () => {
  store = openTestStore();
  await store.putTrainingProgram({ id: 'p', userId: LOCAL_USER_ID, name: 'P', createdAt: DAY_1 });
  await store.putTrainingBlock({
    ...{ id: 'b', programId: 'p', orderIndex: 1, name: 'B', weeksCount: 3 },
  });
  for (const n of [1, 2, 3]) {
    await store.putTrainingWeek({
      ...{ id: `week-${n}`, blockId: 'b', orderIndex: n, isDeload: n === 3 },
    });
  }
  for (const [id, weekId] of Object.entries(WORKOUTS)) {
    await store.putWorkoutTemplate({ id, weekId, name: id, orderIndex: 1 });
    await plan(id as Workout, {});
  }
});
afterEach(() => store.close());

const plan = (workout: Workout, changes: Partial<StoredPlannedExercise>, exerciseId = LIFT) =>
  store.putPlannedExercise({
    ...{ id: `${workout}-${exerciseId}`, workoutTemplateId: workout, exerciseId, orderIndex: 1 },
    ...{ targetSets: 2, targetRepsLow: 5, targetRepsHigh: 10, ...changes },
  });
const rowOf = async (workout: Workout, exerciseId = LIFT) =>
  (await store.getPlannedExercise(`${workout}-${exerciseId}`))!;
const weightOf = async (workout: Workout) => {
  const { targetWeightLbs, targetWeightScale } = await rowOf(workout);
  return targetWeightLbs === undefined ? null : [targetWeightLbs, targetWeightScale];
};

interface Done {
  weightLbs: number;
  reps?: number;
  exerciseId?: string;
  over?: Partial<StoredSet>;
}

/** One unit's session of a workout, with its sets in order. */
async function lift(workout: Workout, day: string, sets: readonly Done[]): Promise<void> {
  const id = `session-${workout}`;
  const at = (minute: number) => `${day}T09:${String(minute).padStart(2, '0')}:00.000Z`;
  await store.putSession({ kind: 'training', id, startedAt: at(0), endedAt: at(59) });
  await store.putProgramAssignmentIfAbsent({
    ...{ id: `link-${workout}`, sessionId: id, workoutTemplateId: workout, assignedAt: at(0) },
  });
  for (const [i, { weightLbs, reps = 8, exerciseId = LIFT, over }] of sets.entries()) {
    await store.putSet({
      ...{ id: `${id}-${i}`, sessionId: id, exerciseId, userId: LOCAL_USER_ID },
      ...{ startedAt: at(i + 1), endedAt: at(i + 2), partial: false, reps: [] },
      ...{ weightLbs, firmwareRepCount: reps, ...over },
    } as StoredSet);
  }
  await carryLiftedWeights({ store }, id);
}

describe('the weight of the workouts ahead', () => {
  it('is the heaviest set that reached the planned reps, with why', async () => {
    await lift('mon', DAY_1, [
      { weightLbs: 20 },
      { weightLbs: 30, reps: 5 },
      { weightLbs: 40, reps: 4 },
      { weightLbs: 25 },
    ]);
    expect(await weightOf('wed')).toEqual([30, 'each_unit']);
    expect(await weightOf('later')).toEqual([30, 'each_unit']);
    expect((await rowOf('wed')).loadReason).toEqual({
      code: 'load_last_working_sets',
      from: { rule: 'last_working_sets', on: DAY_1, liftedLbs: 30 },
    });
  });

  it('is the last set when none reached them', async () => {
    await lift('mon', DAY_1, [
      { weightLbs: 40, reps: 2 },
      { weightLbs: 30, reps: 4 },
    ]);
    expect(await weightOf('wed')).toEqual([30, 'each_unit']);
  });

  it('is both units together on one bar', async () => {
    const over = { coupling: 'rigid', bilateralGroupId: 'pair' } as const;
    await lift('mon', DAY_1, [{ weightLbs: 20, over }]);
    expect(await weightOf('wed')).toEqual([40, 'bar_total']);
  });

  it.each<[string, Partial<StoredSet>]>([
    ['a bar with one half not recorded', { coupling: 'rigid' }],
    ['a warm-up', { setPurpose: 'warmup' }],
    ['a set that broke off', { partial: true }],
    ['a set of a guest', { lifter: 'guest' }],
    ['a set with no rep', { firmwareRepCount: 0 }],
    ['a set logged by hand', { capture: 'logged' } as Partial<StoredSet>],
  ])('does not come from %s', async (_what, over) => {
    await lift('mon', DAY_1, [{ weightLbs: 20, over }]);
    expect(await weightOf('wed')).toBeNull();
  });

  it('is left open in an easy week, in the workout done, and for another lift', async () => {
    await plan('wed', {}, 'cable-row');
    await lift('mon', DAY_1, [{ weightLbs: 20 }]);
    expect(await weightOf('easy')).toBeNull();
    expect(await weightOf('mon')).toBeNull();
    expect((await rowOf('wed', 'cable-row')).targetWeightLbs).toBeUndefined();
  });

  it('follows each workout done since', async () => {
    await lift('mon', DAY_1, [{ weightLbs: 20 }]);
    await lift('wed', DAY_2, [{ weightLbs: 25 }]);
    expect(await weightOf('later')).toEqual([25, 'each_unit']);
    expect(await weightOf('wed')).toEqual([20, 'each_unit']);
  });

  it('leaves a weight the plan has', async () => {
    const planned = { targetWeightLbs: 50, targetWeightScale: 'each_unit' } as const;
    await plan('wed', { ...planned, loadReason: { code: 'coach_set' } });
    const from = { rule: 'last_working_sets', on: '2026-12-20', liftedLbs: 50 } as const;
    await plan('later', { ...planned, loadReason: { code: 'load_last_working_sets', from } });
    await lift('mon', DAY_1, [{ weightLbs: 20 }]);
    expect(await weightOf('wed')).toEqual([50, 'each_unit']);
    expect(await weightOf('later')).toEqual([50, 'each_unit']);
  });

  it('takes the place of one for another setup of the lift, and not of one nobody can read', async () => {
    await plan('wed', { targetWeightLbs: 80, targetWeightScale: 'bar_total' });
    await plan('later', { targetWeightLbs: 80 });
    await lift('mon', DAY_1, [{ weightLbs: 20 }]);
    expect(await weightOf('wed')).toEqual([20, 'each_unit']);
    expect(await weightOf('later')).toEqual([80, undefined]);
  });

  it('is not touched by a session outside the plan', async () => {
    await store.putSession({ kind: 'training', id: 'free', startedAt: `${DAY_1}T09:00:00.000Z` });
    await carryLiftedWeights({ store }, 'free');
    expect(await weightOf('wed')).toBeNull();
  });
});
