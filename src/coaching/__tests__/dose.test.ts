import { describe, expect, it } from 'vitest';

import type { TitanMuscleGroup } from '../../exercises/muscle-map.js';
import { doseWeek, repsInReserve } from '../dose.js';
import type { PickedDay, PickedLift } from '../pick-lifts.js';
import type { BlockDraftInput, Weekday } from '../types.js';
import { draftInput, specialize } from './draft-input.js';

const lift = (
  exerciseId: string,
  exerciseType: PickedLift['exerciseType'],
  ...targets: TitanMuscleGroup[]
): PickedLift => ({
  exerciseId,
  exerciseType,
  targets,
  reason: { code: 'made_up', text: 'Made up.', numbers: [] },
});

const SQUAT = lift('squat', 'compound', 'quads');
const HINGE = lift('hinge', 'compound', 'hamstrings');
const ROW = lift('row', 'compound', 'upper_back', 'lats');
const PRESS = lift('press', 'compound', 'chest');
const INCLINE = lift('incline', 'compound', 'chest');
const RAISE = lift('raise', 'isolation', 'side_delts');
const CURL = lift('curl', 'isolation', 'biceps');
const PUSHDOWN = lift('pushdown', 'isolation', 'triceps');
const CRUNCH = lift('crunch', 'isolation', 'abs');

const WEEKDAYS: readonly Weekday[] = ['Monday', 'Wednesday', 'Friday'];
const week = (...days: readonly (readonly PickedLift[])[]): PickedDay[] =>
  days.map((lifts, at) => ({ weekday: WEEKDAYS[at]!, name: `Day ${at + 1}`, lifts }));

const doseOf = (facts: Partial<BlockDraftInput>, ...days: readonly (readonly PickedLift[])[]) =>
  doseWeek(draftInput(facts), week(...days));
const idsOn = (dose: ReturnType<typeof doseOf>, day: number) =>
  dose.days[day]!.lifts.map(({ exerciseId }) => exerciseId);
const setsOn = (dose: ReturnType<typeof doseOf>, day: number) =>
  dose.days[day]!.lifts.map(({ sets }) => sets);

const carried = (
  ...lifts: readonly (readonly [string, number])[]
): NonNullable<BlockDraftInput['carry']> => ({
  fromBlockId: 'made-up',
  hardWeeks: 3,
  light: false,
  lifts: lifts.map(([exerciseId, sets]) => ({
    exerciseId,
    sets,
    load: { kind: 'find_it', start: null, topSetRir: 3 },
  })),
});

describe('sets in week 1', () => {
  it.each(['beginner', 'intermediate'] as const)('starts a %s at two sets a lift', (tier) => {
    expect(setsOn(doseOf({ tier }, [SQUAT, CURL]), 0)).toEqual([2, 2]);
  });

  it('starts an advanced lifter one set under what they report', () => {
    const dose = doseOf({ tier: 'advanced', reportedSetsPerMuscle: 4 }, [SQUAT, CURL]);
    expect(setsOn(dose, 0)).toEqual([3, 3]);
    expect(dose.unknowns).toEqual([]);
  });

  it('starts an advanced lifter low when they have not said, and asks', () => {
    const dose = doseOf({ tier: 'advanced' }, [SQUAT]);
    expect(setsOn(dose, 0)).toEqual([2]);
    expect(dose.unknowns.map(({ field }) => field)).toEqual(['reportedSetsPerMuscle']);
    expect(dose.reasons['lift/Monday/squat/sets']?.code).toBe('sets_not_reported');
  });

  it('never grows a lift past one set under what they report', () => {
    expect(setsOn(doseOf({ tier: 'advanced', reportedSetsPerMuscle: 2 }, [SQUAT]), 0)).toEqual([1]);
  });

  it('keeps the sets a last block hands on, up to the most one lift may have', () => {
    const carry = carried(['squat', 3], ['curl', 9]);
    const dose = doseOf({ carry }, [SQUAT, CURL]);
    expect(setsOn(dose, 0)).toEqual([3, 4]);
    expect(dose.reasons['lift/Monday/curl/sets']?.code).toBe('sets_at_ceiling');
  });

  it('gives one muscle no more than eight sets a day', () => {
    const fly = lift('fly', 'isolation', 'chest');
    const carry = carried(['press', 4], ['incline', 4], ['fly', 4]);
    const sets = setsOn(doseOf({ carry }, [PRESS, INCLINE, fly]), 0);
    expect(sets.reduce((sum, next) => sum + next, 0)).toBe(8);
  });

  it('gives a beginner no more than twenty sets a week for one muscle', () => {
    const day = [PRESS, INCLINE];
    const carry = carried(['press', 4], ['incline', 4]);
    const dose = doseOf({ tier: 'beginner', carry }, day, day, day);
    const total = [0, 1, 2].flatMap((at) => setsOn(dose, at)).reduce((sum, next) => sum + next, 0);
    expect(total).toBe(20);
  });
});

describe('the time a day has', () => {
  it('adds the sets, the rests and the time to set up', () => {
    // 2 lifts, each 2 sets of 40 s with 105 s rest, and 2 minutes to set up.
    expect(doseOf({}, [SQUAT, CURL]).days[0]!.minutes).toBe(14);
  });

  it('stops adding sets when the day is full, and says so', () => {
    const carry = carried(['squat', 4], ['curl', 4]);
    const dose = doseOf({ sessionMinutes: 20, carry }, [SQUAT, CURL]);
    expect(setsOn(dose, 0)).toEqual([3, 3]);
    expect(dose.days[0]!.minutes).toBeLessThanOrEqual(20);
    expect(dose.reasons['lift/Monday/curl/sets']?.code).toBe('sets_held_to_fit');
  });

  it('leaves out the least important isolation first, and says which', () => {
    const dose = doseOf({ sessionMinutes: 30 }, [SQUAT, PRESS, CRUNCH, RAISE, CURL]);
    expect(idsOn(dose, 0)).toEqual(['squat', 'press', 'raise', 'curl']);
    expect(dose.removed).toMatchObject([
      { weekday: 'Monday', exerciseId: 'crunch', reason: { code: 'removed_for_time' } },
    ]);
    expect(dose.gaps.map(({ muscle }) => muscle)).toEqual(['abs']);
  });

  it('spares a lift whose muscle needs every day it has', () => {
    const legs = [SQUAT, HINGE, CURL];
    const dose = doseOf({ sessionMinutes: 21 }, [...legs, CRUNCH], legs, [CURL]);
    expect(idsOn(dose, 0)).toEqual(['squat', 'hinge', 'curl']);
    expect(dose.gaps.map(({ muscle }) => muscle)).toEqual(['abs']);
  });

  it('takes a muscle off the whole week rather than train it too rarely', () => {
    const day = [SQUAT, HINGE, ROW, PUSHDOWN];
    const dose = doseOf({ sessionMinutes: 21 }, day, day);
    expect(idsOn(dose, 0)).toEqual(['squat', 'hinge', 'row']);
    expect(idsOn(dose, 1)).toEqual(['squat', 'hinge', 'row']);
    expect(dose.gaps).toEqual([{ muscle: 'triceps', text: 'No room for triceps in 21 minutes.' }]);
  });

  it('keeps both lifts of a priority and drops something else', () => {
    const priorities = specialize('chest');
    const dose = doseOf({ sessionMinutes: 21, priorities }, [PRESS, INCLINE, SQUAT, HINGE]);
    expect(idsOn(dose, 0)).toEqual(['press', 'incline', 'squat']);
  });

  it('names the gap when a priority cannot keep both its lifts', () => {
    const dose = doseOf({ sessionMinutes: 10, priorities: specialize('chest') }, [PRESS, INCLINE]);
    expect(idsOn(dose, 0)).toHaveLength(1);
    expect(dose.gaps.map(({ muscle }) => muscle)).toEqual(['chest']);
  });

  it('never empties a day, however short it is', () => {
    expect(idsOn(doseOf({ sessionMinutes: 1 }, [SQUAT, CURL]), 0)).toEqual(['squat']);
  });
});

describe('reps, effort and rest', () => {
  it.each([
    ['beginner', [5, 10], [5, 10], null],
    ['intermediate', [5, 10], [10, 15], 3],
    ['advanced', [5, 10], [10, 20], 3],
  ] as const)('gives a %s the range for each kind of lift', (tier, compound, isolation, rir) => {
    const [squat, curl] = doseOf({ tier }, [SQUAT, CURL]).days[0]!.lifts;
    expect([squat!.repsLow, squat!.repsHigh]).toEqual(compound);
    expect([curl!.repsLow, curl!.repsHigh]).toEqual(isolation);
    expect(squat!.rir).toBe(rir);
  });

  it('rests longer for strength than for size', () => {
    const restFor = (goal: BlockDraftInput['goal']) =>
      doseOf({ goal }, [SQUAT]).days[0]!.lifts[0]!.restSec;
    expect(restFor('strength')).toBeGreaterThan(restFor('hypertrophy'));
  });

  it.each([
    ['intermediate', 4, [3, 2, 1, 0]],
    ['advanced', 3, [3, 3, 2]],
    ['beginner', 2, [null, null]],
  ] as const)('works an %s harder each week of %i', (tier, weeks, expected) => {
    expect(expected.map((_, at) => repsInReserve(tier, at + 1, weeks))).toEqual(expected);
  });

  it('gives every lift that stays a reason for each number', () => {
    const { days, reasons } = doseOf({ sessionMinutes: 30 }, [SQUAT, PRESS, CRUNCH, CURL]);
    const paths = days.flatMap(({ weekday, lifts }) =>
      lifts.flatMap(({ exerciseId }) =>
        ['sets', 'reps', 'rir', 'rest'].map((choice) => `lift/${weekday}/${exerciseId}/${choice}`),
      ),
    );
    expect(Object.keys(reasons).sort()).toEqual(paths.sort());
  });
});
