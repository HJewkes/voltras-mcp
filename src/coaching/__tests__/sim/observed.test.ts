import { describe, expect, it } from 'vitest';

import { referenceSession, type LoadedSession } from './observed.js';

const session = (on: string, lbs: number): LoadedSession => ({
  sessionId: `s-${on}`,
  on,
  top: { lbs, scale: 'each_unit' },
  sets: [],
});

describe('where the lifter is on a lift', () => {
  it('passes over an easy week', () => {
    const sessions = [session('2030-01-07', 50), session('2030-01-14', 25)];
    expect(referenceSession(sessions)?.top.lbs).toBe(50);
  });

  it('does not reach back over a break to the load from before it', () => {
    const sessions = [session('2030-01-07', 68), session('2030-01-23', 50)];
    expect(referenceSession(sessions)?.top.lbs).toBe(50);
  });

  it('forgets a best from more than three weeks before the last session', () => {
    const sessions = ['2030-01-01', '2030-01-12', '2030-01-24'].map((on, at) =>
      session(on, [60, 50, 50][at]),
    );
    expect(referenceSession(sessions)?.top.lbs).toBe(50);
  });
});
