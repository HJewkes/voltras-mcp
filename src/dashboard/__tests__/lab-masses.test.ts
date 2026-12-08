// Body-scan tests as fat and lean mass (VW-1100). Every lifter here is invented.
//
// MUTATIONS (lab-masses.test.mutations.json):
// - Lean read from the percentage alone fails "splits each test's weight into fat mass and
//   lean mass".
// - Treating every pair of tests as one machine fails "says whether two tests share a machine".
// - Judging a change by its signed size fails "calls a change no larger than a repeat test can
//   see too small to tell, either way".
// - Judging a change against one test's error fails "reads a change past the repeat figure,
//   even inside one test's error".
// - Dropping the estimate filter fails "leaves out an estimate and every other kind of scan".

import { describe, expect, it } from 'vitest';

import { addDays } from '../../plan/block-calendar.js';
import {
  LAB_ACCURACY_PCT_POINTS,
  LAB_REPEAT_PCT_POINTS,
  labMasses,
} from '../read-models/lab-masses.js';
import type { BodyRow } from '../read-models/weight-series.js';

const TODAY = '2026-06-15';

function scan(daysAgo: number, lbs: number, pct: number, extra: Partial<BodyRow> = {}): BodyRow {
  return {
    measuredAt: `${addDays(TODAY, -daysAgo)}T15:00:00.000Z`,
    bodyweightLbs: lbs,
    bodyFatPct: pct,
    bodyFatSource: 'bodpod',
    measurementProtocol: 'Bod Pod, east lab',
    ...extra,
  };
}

describe('the tests', () => {
  it("splits each test's weight into fat mass and lean mass", () => {
    const [test] = labMasses([scan(30, 250, 30)], TODAY).tests;

    expect(test).toMatchObject({ on: addDays(TODAY, -30), datePrecision: 'day', weightLbs: 250 });
    expect(test.fatLbs).toBeCloseTo(75);
    expect(test.leanLbs).toBeCloseTo(175);
  });

  it('carries one test’s error and the repeat figure in pounds at its own weight', () => {
    const [test] = labMasses([scan(30, 250, 30)], TODAY).tests;

    expect(test.accuracyLbs).toBeCloseTo((LAB_ACCURACY_PCT_POINTS / 100) * 250);
    expect(test.repeatLbs).toBeCloseTo((LAB_REPEAT_PCT_POINTS / 100) * 250);
    expect(test.repeatLbs).toBeLessThan(test.accuracyLbs);
  });

  it('leaves out an estimate and every other kind of scan', () => {
    const rows = [
      scan(200, 260, 33, { note: 'Estimated by the clinic before the test' }),
      scan(150, 255, 32, { measurementProtocol: 'estimate, no chamber' }),
      scan(100, 250, 31, { bodyFatSource: 'dexa' }),
      scan(60, 248, 30.5, { bodyFatSource: 'consumer_bia' }),
      scan(30, 245, 30),
      scan(-5, 244, 29.5),
    ];

    const { tests, changes } = labMasses(rows, TODAY);

    expect(tests.map((t) => t.on)).toEqual([addDays(TODAY, -30)]);
    expect(changes).toEqual([]);
  });
});

describe('the change from one test to the next', () => {
  it('prints the scale’s change beside the fat and lean change', () => {
    const [change] = labMasses([scan(120, 260, 32), scan(20, 248, 28)], TODAY).changes;

    expect(change.fromOn).toBe(addDays(TODAY, -120));
    expect(change.toOn).toBe(addDays(TODAY, -20));
    expect(change.weightLbs).toBeCloseTo(-12);
    expect(change.fat.lbs).toBeCloseTo(248 * 0.28 - 260 * 0.32);
    expect(change.lean.lbs).toBeCloseTo(248 * 0.72 - 260 * 0.68);
    expect(change.fat.lbs + change.lean.lbs).toBeCloseTo(change.weightLbs);
  });

  it('calls a change no larger than a repeat test can see too small to tell, either way', () => {
    // 1.6 points of 250 lb is 4 lb: lean +3.0, then lean -3.0, then fat -15.
    const rows = [
      scan(200, 250, 30),
      scan(120, 253, 29.644),
      scan(60, 250, 30),
      scan(10, 235, 25.5),
    ];

    const changes = labMasses(rows, TODAY).changes;

    expect(changes[0].lean).toMatchObject({ verdict: 'too_small_to_tell' });
    expect(changes[0].lean.lbs).toBeCloseTo(3.0, 1);
    expect(changes[1].lean).toMatchObject({ verdict: 'too_small_to_tell' });
    expect(changes[1].lean.lbs).toBeCloseTo(-3.0, 1);
    expect(changes[2].fat.verdict).toBe('loss');
  });

  it('reads a change past the repeat figure, even inside one test’s error', () => {
    // Lean +6 lb: past the 4 lb repeat figure, inside the 8 lb error of one test.
    const [change] = labMasses([scan(100, 250, 30), scan(10, 256, 29.3)], TODAY).changes;

    expect(change.lean.lbs).toBeGreaterThan(change.smallestLbs);
    expect(change.lean.lbs).toBeLessThan((LAB_ACCURACY_PCT_POINTS / 100) * 250);
    expect(change.lean.verdict).toBe('gain');
  });

  it('says whether two tests share a machine', () => {
    const rows = [
      scan(300, 260, 32, { measurementProtocol: 'Bod Pod, west lab' }),
      scan(200, 255, 31, { measurementProtocol: 'Bod Pod,  EAST lab ' }),
      scan(100, 250, 30),
      scan(10, 245, 29, { measurementProtocol: undefined }),
    ];

    const machines = labMasses(rows, TODAY).changes.map((c) => c.machine);

    expect(machines).toEqual(['different', 'same', 'not_stated']);
  });
});
