// Which lifts a short day leaves out (VW-1298).
//
// MUTATION CONTROL: `short-day.test.mutations.json`.

import { describe, expect, it } from 'vitest';

import type { TitanMuscleGroup } from '../../exercises/muscle-map.js';
import { shortDay } from '../short-day.js';
import type { CoachPriority } from '../types.js';

const lift = (exerciseId: string, muscles: TitanMuscleGroup[], isBegun = false) => ({
  ...{ exerciseId, muscles, isBegun },
});
const first = (kind: CoachPriority['kind'], ref: string): CoachPriority => ({
  ...{ kind, ref, level: 'specialize', blocksHeld: 1 },
});
const DAY = [
  lift('press', ['chest']),
  lift('row', ['upper_back', 'lats']),
  lift('fly', ['chest']),
  lift('pulldown', ['lats']),
  lift('curl', ['biceps']),
];
const dropped = (lifts: typeof DAY, priorities: CoachPriority[] = []) =>
  shortDay(lifts, priorities).drops.map(({ exerciseId }) => exerciseId);

describe('a short day', () => {
  it('keeps the first lift for each muscle, and drops the rest from the end', () => {
    expect(dropped(DAY)).toEqual(['pulldown', 'fly']);
    expect(shortDay(DAY, []).reason).toMatchObject({ code: 'short_day' });
  });

  it('keeps a lift that is the first for only one of its muscles', () => {
    expect(dropped([lift('pulldown', ['lats']), lift('row', ['upper_back', 'lats'])])).toEqual([]);
  });

  it('keeps every lift for a muscle the lifter put first, and a lift put first itself', () => {
    expect(dropped(DAY, [first('muscle', 'lats')])).toEqual(['fly']);
    expect(dropped(DAY, [first('lift', 'fly')])).toEqual(['pulldown']);
  });

  it('keeps a lift that was begun, and one whose muscles nobody knows', () => {
    const lifts = [...DAY.slice(0, 2), lift('fly', ['chest'], true), lift('mystery', [])];
    expect(dropped(lifts)).toEqual([]);
  });

  it('with nothing to spare drops nothing, and gives no reason', () => {
    expect(shortDay(DAY.slice(0, 2), [])).toEqual({ drops: [], reason: null });
  });
});
