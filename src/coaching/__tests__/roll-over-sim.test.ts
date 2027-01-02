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
import { LIFTERS } from './sim/lifters.js';
import { runYear } from './sim/year.js';

const rules = { draftBlock, proposeWeekChanges, rollOverBlock };
const LONG = process.env.COACH_SIM_LONG === '1';
const SEEDS = LONG ? 20 : 2;
const WEEKS = 24;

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
