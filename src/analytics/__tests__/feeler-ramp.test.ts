// The shared feeler-ramp rule (VW-1056): the cable ramp and the free-weight ladder both call it,
// differing only in the load ladder they pass.

import { describe, expect, it } from 'vitest';
import { FEELER_RESTS_SEC, feelerRamp, feelerStart, type LoadLadder } from '../feeler-ramp.js';

const CABLE: LoadLadder = { stepLbs: 1, minLbs: 5 };
/** An invented bar: 45 lb empty, 2.5 lb plates in pairs. */
const BAR: LoadLadder = { stepLbs: 5, minLbs: 45 };

describe('feelerRamp', () => {
  it('climbs from the feeler to the load its reps in reserve support', () => {
    const ramp = feelerRamp({
      feeler: { weightLbs: 30, reps: 5, rir: 10 },
      topSetRir: 3,
      ladder: CABLE,
    });

    // e1RM 45; 5 reps leaving 3 in reserve: 45 / (1 + 8/30) = 35.5, floored to 35.
    expect(ramp.topSet.weightLbs).toBe(35);
    expect(ramp.rungs.map((rung) => rung.weightLbs)).toEqual([31, 33]);
  });

  it('puts the same rule on a bar ladder', () => {
    const ramp = feelerRamp({
      feeler: { weightLbs: 95, reps: 5, rir: 10 },
      topSetRir: 3,
      ladder: BAR,
    });

    // e1RM 142.5 => 112.5, down to the 5 lb plate step.
    expect(ramp.topSet.weightLbs).toBe(110);
    expect(ramp.rungs.map((rung) => rung.weightLbs)).toEqual([100, 105]);
  });

  it('gives no rungs, and a lighter top set, after a hard feeler', () => {
    const ramp = feelerRamp({
      feeler: { weightLbs: 40, reps: 5, rir: 1 },
      topSetRir: 5,
      ladder: CABLE,
    });

    expect(ramp.rungs).toEqual([]);
    expect(ramp.topSet.weightLbs).toBeLessThan(40);
  });

  it('keeps every set at 5 or 6 reps, and the longest rest before the top set', () => {
    const ramp = feelerRamp({
      feeler: { weightLbs: 20, reps: 5, rir: 10 },
      topSetRir: 3,
      ladder: CABLE,
    });

    for (const set of [...ramp.rungs, ramp.topSet]) expect(set.reps).toBeLessThanOrEqual(6);
    expect(ramp.rungs.every((rung) => rung.restSecBefore >= 120)).toBe(true);
    expect(ramp.topSet.restSecBefore).toBeGreaterThanOrEqual(180);
    expect(FEELER_RESTS_SEC.sourceKind).toBe('engineering-default');
  });

  it('never passes the cap', () => {
    const ramp = feelerRamp({
      feeler: { weightLbs: 95, reps: 5, rir: 10 },
      topSetRir: 3,
      capLbs: 102,
      ladder: BAR,
    });

    expect(ramp.topSet.weightLbs).toBe(100);
  });
});

describe('feelerStart', () => {
  it('starts at the lightest setting when no window load exists', () => {
    expect(feelerStart(null, BAR)).toEqual({
      weightLbs: 45,
      source: 'the lightest load that can be set',
    });
  });

  it('halves a window load and names it', () => {
    const start = feelerStart({ loadLbs: 60, source: 'a cited rule' }, CABLE);

    expect(start.weightLbs).toBe(30);
    expect(start.source).toContain('60 lb (a cited rule)');
  });
});
