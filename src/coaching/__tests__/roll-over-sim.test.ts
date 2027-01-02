// Three blocks for each of the eight made-up lifters, every one after the first rolled over from
// the block before, under the nine checks.

import { describe, expect, it } from 'vitest';

import { draftBlock } from '../draft-block.js';
import { movementsOf } from '../movements.js';
import { rollOverBlock } from '../roll-over.js';
import type { Movement } from '../types.js';
import { proposeWeekChanges } from '../week-changes.js';
import { checkYear } from './sim/cases.js';
import type { MovementLookup } from './sim/lift-facts.js';
import { LIFTERS, lifterNamed } from './sim/lifters.js';
import { runYear } from './sim/year.js';

const rules = { draftBlock, proposeWeekChanges, rollOverBlock };
const LONG = process.env.COACH_SIM_LONG === '1';
const SEEDS = LONG ? 20 : 2;
const WEEKS = 24;
const SIX_BLOCKS = 28;

const lookupFor =
  (avoid: readonly Movement[] | null): MovementLookup =>
  (exerciseId) => {
    const movements = movementsOf(exerciseId) ?? [];
    return movements.find((movement) => avoid?.includes(movement)) ?? movements[0];
  };

describe('three blocks, each rolled over from the last', () => {
  it.each(LIFTERS)('pass all nine checks for $name', { timeout: 110_000 }, (lifter) => {
    for (let seed = 1; seed <= SEEDS; seed += 1) {
      const run = runYear(lifter, rules, { seed, weeks: WEEKS });

      expect(run.drafts.length, `seed ${seed}`).toBeGreaterThanOrEqual(3);
      expect(run.rollovers).toHaveLength(run.drafts.length - 1);
      const findings = checkYear(run, lookupFor(lifter.known.avoid));
      expect(findings.slice(0, 5), `seed ${seed}`).toEqual([]);
    }
  });
});

/** The heaviest squat of each block, its easy weeks left out. */
function heaviestSquats(seed: number): number[] {
  const run = runYear(lifterNamed('intermediate-four-days'), rules, { seed, weeks: SIX_BLOCKS });
  const starts = [...run.drafts, ...run.rollovers].map(({ input }) => input.startsOn);
  return [...new Set(starts)].sort().map((from, at, all) => {
    const until = all[at + 1] ?? '9999';
    const days = run.trained.filter(({ easy, on }) => !easy && on >= from && on < until);
    const squats = days.flatMap(({ lifts }) => lifts.filter((l) => l.exerciseId === 'cable-squat'));
    return Math.max(...squats.map(({ session }) => session.top?.lbs ?? 0));
  });
}

describe('a squat that is clearly too light, in six blocks', () => {
  it.each([1, 2, 3])('goes up though the legs are often still sore, seed %i', (seed) => {
    const heaviest = heaviestSquats(seed);

    expect(heaviest[5]).toBeGreaterThanOrEqual(heaviest[0]! + 10);
  });
});
