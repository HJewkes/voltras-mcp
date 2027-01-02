import { describe, expect, it } from 'vitest';

import { planDifferences } from '../differences.js';
import {
  deleteExercise,
  editExercise,
  madeUpExercise,
  madeUpPlan,
  madeUpSchedule,
} from './made-up-plan.js';

const plan = madeUpPlan();
const place = { block: 'Base', week: 1, workout: 'Pull', exerciseId: 'made-up-row' };

describe('the differences between two plans', () => {
  it('are none for the same plan in another order', () => {
    expect(planDifferences(plan, { ...plan, weeks: [...plan.weeks].reverse() })).toEqual([]);
  });

  it('name the place and both values, in plan order', () => {
    const second = editExercise(
      editExercise(plan, 'exercise-3', { target_sets: 5 }),
      'exercise-1',
      { target_sets: 4, notes: 'Slow' },
    );

    expect(planDifferences(plan, second)).toEqual([
      {
        part: 'exercises',
        id: 'exercise-1',
        place,
        is: 'changed',
        values: { target_sets: { first: 3, second: 4 }, notes: { first: null, second: 'Slow' } },
      },
      {
        part: 'exercises',
        id: 'exercise-3',
        place: { ...place, week: 2 },
        is: 'changed',
        values: { target_sets: { first: 3, second: 5 } },
      },
    ]);
  });

  it('show what a dumbbell weight counts, and leave out why a load was set', () => {
    const reason = { load_reason_json: '{"code":"you_changed"}' };
    const pair = { ...reason, target_load_basis: 'dumbbell_pair' };

    expect(planDifferences(plan, editExercise(plan, 'exercise-1', reason))).toEqual([]);
    expect(planDifferences(plan, editExercise(plan, 'exercise-1', pair))).toMatchObject([
      { values: { target_load_basis: { first: 'dumbbell_each', second: 'dumbbell_pair' } } },
    ]);
  });

  it('say which plan has a row the other lacks', () => {
    const without = deleteExercise(plan, 'exercise-1');

    expect(planDifferences(plan, without)).toMatchObject([{ is: 'only_first', place }]);
    expect(planDifferences(without, plan)).toMatchObject([{ is: 'only_second', place }]);
  });

  it('list a whole new week once, not every row in it', () => {
    const second = {
      ...plan,
      weeks: [...plan.weeks, { ...plan.weeks[1]!, id: 'week-3', order_index: 2 }],
      workouts: [...plan.workouts, { ...plan.workouts[1]!, id: 'workout-3', week_id: 'week-3' }],
      exercises: [...plan.exercises, madeUpExercise('exercise-9', 'workout-3')],
    };

    expect(planDifferences(plan, second)).toMatchObject([
      { part: 'weeks', is: 'only_second', place: { week: 3, workout: null } },
    ]);
  });

  it('compare the calendar in force, not the rows behind it', () => {
    const moved = (id: string, startsOn: string) => ({
      ...plan,
      schedules: [...plan.schedules, madeUpSchedule(id, 'block-1', 2, startsOn)],
    });

    expect(planDifferences(moved('a', '2026-03-09'), moved('b', '2026-03-16'))).toMatchObject([
      {
        part: 'schedules',
        place: { block: 'Base', week: null },
        values: { starts_on: { first: '2026-03-09', second: '2026-03-16' } },
      },
    ]);
    expect(planDifferences(moved('a', '2026-03-09'), moved('b', '2026-03-09'))).toEqual([]);
  });

  it('include the program itself', () => {
    const renamed = { ...plan, program: { ...plan.program, name: 'Other' } };

    expect(planDifferences(plan, renamed)).toMatchObject([
      { part: 'program', values: { name: { first: 'Made-up program', second: 'Other' } } },
    ]);
  });
});
