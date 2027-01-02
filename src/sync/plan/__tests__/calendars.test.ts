import { describe, expect, it } from 'vitest';

import { calendarClashes, hasRoom, placedBlocks, type Calendars } from '../calendars.js';
import { type PlanBody } from '../schema.js';
import { madeUpPlan, madeUpSchedule } from './made-up-plan.js';

/** A program with one block of two weeks. Ids are its own. */
function planOn(id: string, startsOn: string, archivedAt: string | null = null): PlanBody {
  const plan = madeUpPlan();
  return madeUpPlan({
    program: { ...plan.program, name: id, archived_at: archivedAt },
    blocks: [{ ...plan.blocks[0]!, id: `${id}-block` }],
    schedules: [madeUpSchedule(`${id}-s`, `${id}-block`, 1, startsOn)],
  });
}

const world = (...plans: PlanBody[]): Calendars =>
  new Map(plans.map((plan) => [plan.program.name, plan]));
const NOBODY: Calendars = new Map();
const [MARCH, APRIL, MAY] = ['2026-03-02', '2026-04-06', '2026-05-04'] as const;

describe('the dates of a plan', () => {
  it('come from the schedule in force, with the weeks put off', () => {
    const plan = planOn('a', MARCH);
    const skipped = {
      ...madeUpSchedule('later', 'a-block', 2, MARCH),
      skips_json: '[{"weekOf":"2026-03-09","mode":"extend"}]',
    };

    expect(placedBlocks('a', plan)[0]).toMatchObject({ startsOn: MARCH, endsOn: '2026-03-15' });
    expect(placedBlocks('a', { ...plan, schedules: [skipped, ...plan.schedules] })).toMatchObject([
      { startsOn: MARCH, endsOn: '2026-03-22' },
    ]);
  });

  it('are none when the program is archived', () => {
    expect(placedBlocks('a', planOn('a', MARCH, MARCH))).toEqual([]);
  });
});

describe('two programs with the same dates', () => {
  it('clash, unless one is archived or the dates only touch', () => {
    const here = world(planOn('a', MARCH));

    expect(calendarClashes('b', planOn('b', '2026-03-09'), here)).toMatchObject([
      { block: { programId: 'b' }, other: { programId: 'a' } },
    ]);
    expect(calendarClashes('b', planOn('b', '2026-03-16'), here)).toEqual([]);
    expect(calendarClashes('b', planOn('b', MARCH, MARCH), here)).toEqual([]);
    expect(calendarClashes('b', planOn('b', MARCH), world(planOn('a', MARCH, MARCH)))).toEqual([]);
  });

  it('do not clash again when neither moved', () => {
    const here = world(planOn('a', MARCH), planOn('b', MARCH));
    const renamed = { ...planOn('b', MARCH), program: madeUpPlan().program };

    expect(calendarClashes('b', renamed, here)).toEqual([]);
  });
});

describe('room for a plan', () => {
  it('is there when the one in the way is about to move', () => {
    const here = world(planOn('a', MARCH), planOn('b', APRIL));

    expect(hasRoom('a', planOn('a', APRIL), here, NOBODY)).toBe(false);
    expect(hasRoom('b', planOn('b', MARCH), here, world(planOn('a', APRIL)))).toBe(true);
  });

  it('is there for the last of three that changed places', () => {
    const here = world(planOn('a', MARCH), planOn('b', APRIL), planOn('c', MAY));
    const waiting = world(planOn('a', APRIL), planOn('b', MAY));

    expect(hasRoom('a', planOn('a', APRIL), here, waiting)).toBe(false);
    expect(hasRoom('c', planOn('c', MARCH), here, waiting)).toBe(true);
  });

  it('is not there when the one in the way has nowhere to go', () => {
    const here = world(planOn('a', MARCH), planOn('b', APRIL), planOn('c', MAY));

    expect(hasRoom('b', planOn('b', MARCH), here, world(planOn('a', MAY)))).toBe(false);
  });
});
