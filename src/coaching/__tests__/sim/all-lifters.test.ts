// The nine "must hold" checks over every lifter. An ordinary run takes a few seeds; the full one,
// 200 seeds each, is `COACH_SIM_LONG=1 npx vitest run src/coaching/__tests__/sim/all-lifters.test.ts`.

import { describe, expect, it } from 'vitest';

import { checkYear } from './cases.js';
import { fixedRules } from './fixed-rules.js';
import { LIFTERS, lifterNamed } from './lifters.js';
import { runYear } from './year.js';

const LONG = process.env.COACH_SIM_LONG === '1';
const SEEDS = LONG ? 200 : 2;
/** Three blocks for everyone, the six weeks away included. */
const WEEKS = 24;
const FEWEST_BLOCKS = 3;

/** Found by the long run: a climb back that missed days had cut short, then a 13 lb jump. */
const CUT_SHORT_CLIMB = { name: 'misses-one-day-in-four', seed: 127 } as const;

describe('the fixed plan passes all nine checks', () => {
  it.each(LIFTERS)('for $name', { timeout: LONG ? 600_000 : 10_000 }, (lifter) => {
    for (let seed = 1; seed <= SEEDS; seed += 1) {
      const run = runYear(lifter, fixedRules, { seed, weeks: WEEKS });

      expect(run.drafts.length, `seed ${seed}`).toBeGreaterThanOrEqual(FEWEST_BLOCKS);
      expect(checkYear(run), `seed ${seed}`).toEqual([]);
    }
  });

  it('for a climb back that missed days cut short', () => {
    const { name, seed } = CUT_SHORT_CLIMB;
    expect(checkYear(runYear(lifterNamed(name), fixedRules, { seed, weeks: WEEKS }))).toEqual([]);
  });
});
