import { describe, expect, it } from 'vitest';

import { planDifferences } from '../../../sync/plan/differences.js';
import type { PlanBody } from '../../../sync/plan/schema.js';
import { changeGroups } from '../changes.js';
import { madeUpLift, madeUpProgram, startingOn, withCurls, withLift } from '../made-up/plans.js';

const PLAN = madeUpProgram('Winter strength', '2027-01-11');
const groups = (second: PlanBody, first = PLAN) =>
  changeGroups(first, second, planDifferences(first, second), madeUpLift);
const only = (second: PlanBody, first = PLAN) => {
  const found = groups(second, first);
  expect(found).toHaveLength(1);
  return found[0]!;
};

describe('two versions side by side', () => {
  it('say nothing when they are the same', () => {
    expect(groups(PLAN)).toEqual([]);
  });

  it('give the same change in several weeks once, with the weeks', () => {
    expect(only(withLift(PLAN, 'press', { target_sets: 4 }, [1, 2, 4]))).toEqual({
      where: 'Base · Weeks 1–2, 4',
      lines: [{ what: 'Upper body: Chest press', sides: ['3 × 8–10', '4 × 8–10'] }],
    });
  });

  it('say which one has a lift that the other does not', () => {
    const curl = 'Upper body: Curl';
    const added = '3 × 8–10 · no weight set';
    expect(only(withCurls(PLAN)).lines).toEqual([{ what: curl, sides: ['Not in it', added] }]);
    expect(only(PLAN, withCurls(PLAN)).lines).toEqual([
      { what: curl, sides: [added, 'Not in it'] },
    ]);
  });

  it('show the dates in force, and dates that are missing', () => {
    expect(only(startingOn(PLAN, '2027-01-18'))).toEqual({
      where: 'Base',
      lines: [{ what: 'Dates', sides: ['Jan 11 – Feb 7', 'Jan 18 – Feb 14'] }],
    });
    expect(only({ ...PLAN, schedules: [] }).lines[0]!.sides).toEqual([
      'Jan 11 – Feb 7',
      'No dates',
    ]);
  });

  it.each([
    ['squat', { target_weight_lbs: 190 }, '180 lb total', '190 lb total'],
    ['squat', { target_weight_scale: null }, '180 lb total', '180 lb, each or total?'],
    ['squat', { target_weight_scale: 'each_unit' }, '180 lb total', '180 lb each'],
    ['press', { target_weight_lbs: null }, '70 lb', 'no weight set'],
    ['press', { target_rpe: 8 }, 'no effort set', 'RPE 8'],
    ['press', { target_rir: 1 }, 'no effort set', '1 rep left'],
    ['press', { rest_sec: 95 }, '2:00 rest', '1:35 rest'],
    ['press', { rest_sec: null }, '2:00 rest', 'rest not set'],
    ['press', { notes: 'Slow down' }, 'no note', '“Slow down”'],
    ['press', { exercise_id: 'row' }, 'Chest press', 'Cable row'],
  ] as const)('%s with %j reads in words', (lift, values, before, after) => {
    const { lines } = only(withLift(PLAN, lift, values, [2]));
    expect(lines.map(({ sides }) => sides)).toEqual([
      [`3 × 8–10 · ${before}`, `3 × 8–10 · ${after}`],
    ]);
  });

  it('say whether a dumbbell weight counts one or the pair, and when nobody said', () => {
    const loads = (from: object, to: object) => {
      const first = withLift(PLAN, 'split-squat', from, [2]);
      return only(withLift(first, 'split-squat', to, [2]), first).lines.map(({ sides }) => sides);
    };
    const each = { target_weight_lbs: 50, target_load_basis: 'dumbbell_each' };
    const pair = { target_weight_lbs: 100, target_load_basis: 'dumbbell_pair' };

    expect(loads(each, pair)).toEqual([
      ['3 × 8–10 · 50 lb each', '3 × 8–10 · 100 lb pair (50 each)'],
    ]);
    expect(loads(pair, { target_load_basis: null })).toEqual([
      ['3 × 8–10 · 100 lb pair (50 each)', '3 × 8–10 · 100 lb, each or pair?'],
    ]);
  });

  it('leave out why a load was set', () => {
    const why = { load_reason_json: '{"code":"you_changed"}' };
    expect(groups(withLift(PLAN, 'press', why))).toEqual([]);
  });

  it('still show a changed column when both sides would read the same', () => {
    const unmarked = withLift(PLAN, 'press', { target_weight_scale: null }, [2]);
    expect(only(unmarked).lines).toEqual([{ what: 'Upper body: Chest press', sides: null }]);
  });

  it('never hide a difference that has no words', () => {
    expect(only(withLift(PLAN, 'press', { rest_learning: 0 }, [2])).lines).toEqual([
      { what: 'Upper body: Chest press', sides: null },
    ]);
  });

  it('name what differs in the plan, a block, a week and a workout', () => {
    const second: PlanBody = {
      ...PLAN,
      program: { ...PLAN.program, name: 'Spring strength' },
      blocks: PLAN.blocks.map((row) => ({ ...row, focus: 'Power' })),
      weeks: PLAN.weeks.map((row) => ({ ...row, is_deload: 0 })),
      workouts: PLAN.workouts.map((row) =>
        row.id === 'w1-d1' ? { ...row, day_label: 'Monday' } : row,
      ),
    };
    const lines = groups(second).flatMap(({ where, lines: inGroup }) =>
      inGroup.map(({ what, sides }) => [where, what, ...(sides ?? [])]),
    );
    expect(lines).toEqual(
      expect.arrayContaining([
        [null, 'Name', 'Winter strength', 'Spring strength'],
        ['Base', 'Focus', 'None', 'Power'],
        ['Base · Week 4', 'Kind of week', 'Easy', 'Normal'],
        ['Base · Week 1', 'Legs: day', 'Not set', 'Monday'],
      ]),
    );
    expect(lines).toHaveLength(4);
  });
});
