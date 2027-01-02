// Every tier, day count, priority and set count, through the real picker and the real plan checks.

import { describe, expect, it } from 'vitest';

import type { Tier } from '../../profile/tier.js';
import { doseWeek, type WeekDose } from '../dose.js';
import { COACH_CATALOG, pickLifts, type PickedDay } from '../pick-lifts.js';
import { chooseSplit } from '../split.js';
import type { BlockDraft, BlockDraftInput, PlannedWeek } from '../types.js';
import { draftInput, specialize } from './draft-input.js';
import { weekCeilingFindings } from './sim/checks/ceilings.js';
import { weekWarnings } from './sim/checks/plan-warnings.js';

const TIERS: readonly Tier[] = ['beginner', 'intermediate', 'advanced'];
const DAYS = [2, 3, 4, 5, 6];
const MUSCLES = [
  'chest',
  'back',
  'shoulders',
  'biceps',
  'triceps',
  'quads',
  'hamstrings',
  'glutes',
  'abs',
];
const ADDED_SETS = [0, 1, 2, 3];
const FIRST_SETS = 2;

/** Each muscle with the next one in the list. */
const PAIRS = MUSCLES.map((muscle, at) => [muscle, MUSCLES[(at + 1) % MUSCLES.length]!]);
const SINGLES = [[], ...MUSCLES.map((muscle) => [muscle])];

/** As a last block would have left them, so that every lift asks for that many sets. */
function carrying(sets: number): NonNullable<BlockDraftInput['carry']> {
  const load = { kind: 'find_it', start: null, topSetRir: 3 } as const;
  const lifts = COACH_CATALOG.map(({ id }) => ({ exerciseId: id, sets, load }));
  return { fromBlockId: 'made-up', hardWeeks: 3, light: false, lifts };
}

interface GridCase {
  readonly name: string;
  readonly input: BlockDraftInput;
}

function gridOf(
  priorities: readonly (readonly string[])[],
  facts: Partial<BlockDraftInput>,
): GridCase[] {
  return TIERS.flatMap((tier) =>
    DAYS.flatMap((daysReliable) =>
      priorities.map((muscles) => ({
        name: `${tier}, ${daysReliable} days, ${muscles.join(' and ') || 'none'}`,
        input: draftInput({ tier, daysReliable, priorities: specialize(...muscles), ...facts }),
      })),
    ),
  );
}

interface Picked {
  readonly days: readonly PickedDay[];
  readonly gaps: BlockDraft['gaps'];
}

/** The lifts do not depend on the sets, so they are picked once for all four set counts. */
function pickWeek(input: BlockDraftInput): Picked {
  const picks = pickLifts(input, chooseSplit(input).days);
  if (!picks.ok) throw new Error(picks.why.text);
  return picks;
}

function plannedWeek(input: BlockDraftInput, { days }: Pick<WeekDose, 'days'>): PlannedWeek {
  const rows = days.map(({ weekday, name, lifts }) => ({
    dayId: weekday,
    weekday,
    name,
    lifts: lifts.map((lift) => ({ ...lift, rowId: lift.exerciseId, weight: null })),
  }));
  return { index: 1, startsOn: input.startsOn, easy: false, days: rows };
}

/** What the plan checks say, without the one warning that may stay beside a named gap. */
function problemsOf(input: BlockDraftInput, picks: Picked): string[] {
  const dose = doseWeek(input, picks.days);
  const week = plannedWeek(input, dose);
  const named = new Set<string | undefined>([...picks.gaps, ...dose.gaps].map((gap) => gap.muscle));
  const warnings = weekWarnings(input, week).filter(
    ({ code, muscleGroup }) =>
      code !== 'specialized_muscle_single_exercise' || !named.has(muscleGroup),
  );
  return [
    ...warnings.map(({ code, muscleGroup }) => `${code} ${muscleGroup}`),
    ...weekCeilingFindings(input, week).map(({ where, text }) => `${where}: ${text}`),
    ...week.days.filter(({ lifts }) => lifts.length === 0).map(({ name }) => `${name} is empty`),
  ];
}

function failuresIn(grid: readonly GridCase[]): string[] {
  return grid.flatMap(({ name, input }) => {
    const picks = pickWeek(input);
    return ADDED_SETS.flatMap((added) =>
      problemsOf({ ...input, carry: carrying(FIRST_SETS + added) }, picks).map(
        (text) => `${name}, +${added}: ${text}`,
      ),
    );
  });
}

const ALL_FREE_WEIGHTS = ['barbell', 'safety_squat_bar', 'dumbbell', 'machine'] as const;

describe('a drafted week against the plan checks', () => {
  it('covers 600 drafts with one priority or none', () => {
    expect(gridOf(SINGLES, {}).length * ADDED_SETS.length).toBe(600);
  });

  it.each<[string, readonly (readonly string[])[], Partial<BlockDraftInput>]>([
    ['one priority or none', SINGLES, {}],
    ['two priorities', PAIRS, {}],
    ['one unit', SINGLES, { gear: { units: 1, bar: false, freeWeights: [] } }],
    ['every kind of gear', PAIRS, { gear: { units: 2, bar: true, freeWeights: ALL_FREE_WEIGHTS } }],
    ['no overhead pressing and no hinging', SINGLES, { avoid: ['press_overhead', 'hinge'] }],
    ['no rows and no squats, two priorities', PAIRS, { avoid: ['row', 'squat'] }],
    ['30 minutes a day', PAIRS, { sessionMinutes: 30 }],
    ['strength rests', PAIRS, { goal: 'strength' }],
  ])('gives no warning with %s', (_name, priorities, facts) => {
    expect(failuresIn(gridOf(priorities, facts))).toEqual([]);
  });

  it('labels every figure a reason states', () => {
    const unlabelled = gridOf(SINGLES, {}).flatMap(({ input }) => {
      const { reasons } = doseWeek(input, pickWeek(input).days);
      return Object.values({ ...chooseSplit(input).reasons, ...reasons }).filter(
        ({ text, numbers }) => /\d/.test(text) && numbers.length === 0,
      );
    });
    expect(unlabelled).toEqual([]);
  });
});
