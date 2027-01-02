import { describe, expect, it } from 'vitest';

import type { TitanMuscleGroup } from '../../exercises/muscle-map.js';
import { chooseSplit } from '../split.js';
import type { BlockDraftInput, PastBlock } from '../types.js';
import { draftInput, specialize } from './draft-input.js';

const splitOf = (facts: Partial<BlockDraftInput>) => chooseSplit(draftInput(facts));
const weekdaysOf = (facts: Partial<BlockDraftInput>) =>
  splitOf(facts).days.map(({ weekday }) => weekday);
const namesOf = (facts: Partial<BlockDraftInput>) => splitOf(facts).days.map(({ name }) => name);

function daysTraining(muscle: TitanMuscleGroup, facts: Partial<BlockDraftInput>): number {
  return splitOf(facts).days.filter(({ muscles }) => muscles.includes(muscle)).length;
}

const pastBlock = (trainingDays: number, light = false): PastBlock => ({
  blockId: 'made-up',
  trainingDays,
  hardWeeks: 3,
  hadEasyWeek: true,
  light,
  plannedDays: trainingDays * 4,
  doneDays: trainingDays * 4,
  exerciseIds: [],
});

describe('how many days a block trains', () => {
  it('uses the days they can definitely make when they hope for more', () => {
    const split = splitOf({ daysWanted: 5, daysReliable: 3 });
    expect(split.days).toHaveLength(3);
    expect(split.reasons['block/days'].code).toBe('days_reliable');
  });

  it('uses the days they want when that is fewer', () => {
    expect(splitOf({ daysWanted: 2, daysReliable: 4 }).days).toHaveLength(2);
  });

  it.each([
    ['beginner', 2],
    ['intermediate', 3],
    ['advanced', 4],
  ] as const)('starts a %s who has not said at %i days, and asks', (tier, days) => {
    const { daysReliable: _, ...rest } = draftInput({ tier });
    const split = chooseSplit(rest);
    expect(split.days).toHaveLength(days);
    expect(split.unknowns.map(({ field }) => field)).toEqual(['daysReliable']);
  });

  it('holds the day count until two blocks have kept it', () => {
    const facts = { daysReliable: 5, pastBlocks: [pastBlock(2), pastBlock(3)] };
    expect(splitOf(facts).days).toHaveLength(3);
  });

  it('adds one day, not two, after two blocks at the same count', () => {
    const facts = { daysReliable: 5, pastBlocks: [pastBlock(3), pastBlock(3)] };
    expect(splitOf(facts).days).toHaveLength(4);
  });

  it('does not count a light block towards an added day', () => {
    const facts = { daysReliable: 4, pastBlocks: [pastBlock(3), pastBlock(3, true)] };
    expect(splitOf(facts).days).toHaveLength(3);
  });

  it('keeps one day off when they can make all seven', () => {
    expect(splitOf({ daysReliable: 7 }).days).toHaveLength(6);
  });

  it('trains no more days than the weekdays they named', () => {
    expect(weekdaysOf({ daysReliable: 4, weekdays: ['Friday', 'Tuesday'] })).toEqual([
      'Tuesday',
      'Friday',
    ]);
  });
});

describe('which weekdays', () => {
  it.each([
    [2, ['Monday', 'Thursday']],
    [3, ['Monday', 'Wednesday', 'Friday']],
    [4, ['Monday', 'Tuesday', 'Thursday', 'Saturday']],
  ])('spreads %i days across the week', (daysReliable, weekdays) => {
    expect(weekdaysOf({ daysReliable })).toEqual(weekdays);
  });

  it('never plans more than three days in a row on a five-day week', () => {
    expect(weekdaysOf({ daysReliable: 5 })).toEqual([
      'Monday',
      'Tuesday',
      'Wednesday',
      'Friday',
      'Saturday',
    ]);
  });

  it('takes the best spread of the weekdays they named', () => {
    const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Saturday'] as const;
    expect(weekdaysOf({ daysReliable: 3, weekdays })).toEqual(['Monday', 'Wednesday', 'Saturday']);
  });
});

describe('which muscles on which day', () => {
  it.each(['quads', 'hamstrings', 'glutes'] as const)(
    'trains %s on two of an intermediate lifter’s three days',
    (muscle) => {
      expect(daysTraining(muscle, { daysReliable: 3 })).toBe(2);
    },
  );

  it.each(['biceps', 'side_delts'] as const)(
    'puts %s on a lower day too, so an upper / lower week reaches three',
    (muscle) => {
      expect(namesOf({ daysReliable: 4 })).toEqual([
        'Upper body 1',
        'Lower body 1',
        'Upper body 2',
        'Lower body 2',
      ]);
      expect(daysTraining(muscle, { daysReliable: 4 })).toBe(3);
    },
  );

  it('gives a beginner the whole body every day on three days', () => {
    const facts = { tier: 'beginner', daysReliable: 3 } as const;
    expect(splitOf(facts).kind).toBe('whole_body');
    expect(daysTraining('quads', facts)).toBe(3);
  });

  it('gives a beginner push, legs and pull twice on six days', () => {
    expect(namesOf({ tier: 'beginner', daysReliable: 6 })).toEqual([
      'Push 1',
      'Legs 1',
      'Pull 1',
      'Push 2',
      'Legs 2',
      'Pull 2',
    ]);
  });

  it('names an advanced day after the muscles it trains', () => {
    const facts = { tier: 'advanced', daysReliable: 4, priorities: specialize('chest') } as const;
    expect(namesOf(facts)[0]).toBe('Chest and upper back 1');
  });

  it('starts each day with a priority muscle that it trains', () => {
    const { days } = splitOf({ daysReliable: 4, priorities: specialize('biceps') });
    const withBiceps = days.filter(({ muscles }) => muscles.includes('biceps'));
    expect(withBiceps.map(({ muscles }) => muscles[0])).toEqual(['biceps', 'biceps', 'biceps']);
  });

  it.each([1, 2, 3, 4, 5, 6])(
    'leaves no day empty and no muscle out on %i days',
    (daysReliable) => {
      for (const tier of ['beginner', 'intermediate', 'advanced'] as const) {
        const { days } = splitOf({ tier, daysReliable });
        expect(days.every(({ muscles }) => muscles.length > 0)).toBe(true);
        expect(new Set(days.flatMap(({ muscles }) => muscles)).size).toBe(15);
      }
    },
  );
});
