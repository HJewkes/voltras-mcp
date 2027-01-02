// The climb back on one lift that was left out for weeks (VW-1207).
//
// MUTATION CONTROL: `lift-gap.test.mutations.json`.

import { describe, expect, it } from 'vitest';

import { nextLiftGapLoad, openLiftGap, type LiftDay } from '../lift-gap.js';

const days = (...rows: [string, number | undefined][]): LiftDay[] =>
  rows.map(([day, topLoadLbs]) => ({ day, topLoadLbs }));

describe('the gap still being climbed back from', () => {
  it('is none for a lift trained at least every two weeks', () => {
    expect(openLiftGap(days(['2026-01-01', 90], ['2026-01-15', 30]))).toBeNull();
    expect(openLiftGap([])).toBeNull();
  });

  it('is open from the first day back, with the load from before it', () => {
    expect(openLiftGap(days(['2026-01-01', 90], ['2026-01-16', 70]))).toEqual({
      gapDays: 15,
      endsOn: '2026-01-16',
      targetLbs: 90,
    });
  });

  it('closes when a session reaches that load, and stays closed', () => {
    const back = days(['2026-01-01', 90], ['2026-02-01', 30], ['2026-02-04', 90]);
    expect(openLiftGap(back)).toBeNull();
    expect(openLiftGap([...back, ...days(['2026-02-07', 40])])).toBeNull();
  });

  it('keeps the first target through a second gap', () => {
    const twice = days(['2026-01-01', 90], ['2026-02-01', 30], ['2026-03-01', 30]);
    expect(openLiftGap(twice)).toEqual({ gapDays: 28, endsOn: '2026-03-01', targetLbs: 90 });
  });

  it('stays open when no load was recorded before it', () => {
    const unknown = days(['2026-01-01', undefined], ['2026-02-01', 30], ['2026-02-04', 90]);
    expect(openLiftGap(unknown)).toMatchObject({ targetLbs: undefined });
  });
});

describe('the most the next session may lift', () => {
  const gap = (gapDays: number, targetLbs?: number) => ({
    gapDays,
    endsOn: '2026-02-01',
    targetLbs,
  });

  it.each([
    ['the next step of the climb', gap(37, 90), 30, 50],
    ['the step after a load between two', gap(37, 90), 55, 70],
    ['the target at the end', gap(37, 90), 70, 90],
    ['one step over a session far below the first', gap(20, 90), 20, 30],
    ['5 lb after a gap too long to scale from', gap(200, 90), 30, 35],
    ['the target at most after such a gap', gap(200, 32), 30, 32],
    ['5 lb with no load from before the gap', gap(37), 30, 35],
  ])('is %s', (_what, open, lifted, next) => {
    expect(nextLiftGapLoad(open, lifted)).toBe(next);
  });
});
