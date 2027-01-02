import { describe, expect, it } from 'vitest';

import { addDays } from '../../plan/block-calendar.js';
import type { WeekInput } from '../types.js';
import { proposeDayChanges } from '../week-days.js';
import { checkWeek } from './sim/checks/index.js';
import { fixedRules } from './sim/fixed-rules.js';
import { simMovementOf } from './sim/lift-facts.js';
import { lifterNamed, type Lifter, type LifterName } from './sim/lifters.js';
import { runYear, type WeekAsked } from './sim/year.js';

// --- simulated weeks, asked again on each of their days ---

const WEEKS = 20;

/** The week after `before`, as the coach would have seen it on one of its days. */
function midWeek(before: WeekAsked, after: WeekAsked, today: string): WeekInput {
  const { done, lifts, plan } = after.input;
  return {
    ...before.input,
    today,
    plan,
    done: done.filter(({ on }) => on < today),
    lifts: lifts.map((lift) => ({
      ...lift,
      sessions: lift.sessions.filter(({ on }) => on < today),
    })),
  };
}

function midWeeks(lifter: Lifter, seed: number): WeekInput[] {
  const { proposals } = runYear(lifter, fixedRules, { seed, weeks: WEEKS });
  return proposals.slice(1).flatMap((after, at) => {
    const before = proposals[at];
    if (after.input.finished !== before.input.finished + 1) return [];
    const monday = addDays(before.input.today, 1);
    return Array.from({ length: 7 }, (_, offset) =>
      midWeek(before, after, addDays(monday, offset)),
    );
  });
}

describe('simulated weeks with one day in four missed', () => {
  const NAMES: LifterName[] = ['beginner', 'intermediate-four-days', 'shared-bar'];

  it.each(NAMES)('pass every check in any mix of answers, for %s', (name) => {
    const lifter = { ...lifterNamed(name), attendance: { missRate: 0.25, breaks: [] } };
    const cases = [1, 2].flatMap((seed) =>
      midWeeks(lifter, seed).map((input) => ({
        input,
        proposal: proposeDayChanges(input),
        movementOf: simMovementOf,
      })),
    );
    const kinds = new Set(cases.flatMap(({ proposal }) => proposal.changes.map((c) => c.kind)));

    expect(kinds).toContain('move_day');
    expect(cases.flatMap(checkWeek)).toEqual([]);
  });
});
