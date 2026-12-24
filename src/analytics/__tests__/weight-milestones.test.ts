// Weight milestones (VW-1010). Every weight, date and lifter here is invented.

import { describe, expect, it } from 'vitest';

import { addDays } from '../../plan/block-calendar.js';
import { weightMilestoneState, type WeightMilestone } from '../weight-milestones.js';

const START = '2027-03-01';

/** A hand-logged reading at 07:00 local on `day`. */
function reading(day: string, lbs: number) {
  const [year, month, date] = day.split('-').map(Number);
  return { measuredAt: new Date(year, month - 1, date, 7).toISOString(), bodyweightLbs: lbs };
}

/** One reading a day from `from`, one weight per entry. */
function daily(from: string, weights: readonly number[]) {
  return weights.map((lbs, i) => reading(addDays(from, i), lbs));
}

function milestone(kind: WeightMilestone['kind'], extra: Partial<WeightMilestone> = {}) {
  return { kind, valueLbs: 200, startsOn: START, ...extra };
}

const HELD = { windowDays: 28, minReadings: 16 };

describe('a trend milestone', () => {
  it('is not reached by one reading under the value', () => {
    const readings = daily(START, [203, 204, 199]);

    const state = weightMilestoneState(milestone('trend_at_or_below'), readings, '2027-03-03');

    expect(state.reachedOn).toBeNull();
    expect(state.current.trendLbs).toBe(202);
  });

  it('is reached on the first day the 7-day trend is at the value', () => {
    const readings = daily(START, [202, 200, 198, 197]);

    const state = weightMilestoneState(milestone('trend_at_or_below'), readings, '2027-03-04');

    expect(state.reachedOn).toBe('2027-03-03');
  });

  it('keeps its reached date after the weight rises again', () => {
    const readings = daily(START, [201, 199, 199, 205, 206, 206, 207, 207, 208]);

    const state = weightMilestoneState(milestone('trend_at_or_below'), readings, '2027-03-09');

    expect(state.reachedOn).toBe('2027-03-03');
    expect(state.current.trendLbs).toBeGreaterThan(200);
  });

  it('does not count lows logged before its start date', () => {
    const readings = [...daily('2027-02-24', [195, 195, 195]), ...daily(START, [201, 201])];

    const state = weightMilestoneState(milestone('trend_at_or_below'), readings, '2027-03-02');

    expect(state.reachedOn).toBeNull();
    expect(state.current.trendLbs).toBeNull();
  });
});

describe('a reading milestone', () => {
  it('is reached by one reading under the value', () => {
    const readings = daily(START, [203, 204, 199.6, 204]);

    const state = weightMilestoneState(milestone('reading_below'), readings, '2027-03-04');

    expect(state.reachedOn).toBe('2027-03-03');
    expect(state.current.latestReading).toEqual({ on: '2027-03-04', lbs: 204 });
  });

  it('is not reached by a reading exactly at the value', () => {
    const readings = daily(START, [201, 200, 201]);

    const state = weightMilestoneState(milestone('reading_below'), readings, '2027-03-03');

    expect(state.reachedOn).toBeNull();
  });

  it('does not count a low before its start date', () => {
    const readings = [reading('2027-02-27', 196), ...daily(START, [202, 203])];

    const state = weightMilestoneState(milestone('reading_below'), readings, '2027-03-02');

    expect(state.reachedOn).toBeNull();
  });
});

describe('a held milestone', () => {
  /** `count` readings at `lbs`, spread over the 28 days from the start. */
  function spread(count: number, lbs: number) {
    return Array.from({ length: count }, (_, i) =>
      reading(addDays(START, Math.floor((i * 28) / count)), lbs),
    );
  }

  it('does not hold over 28 days with only 10 readings, every one under', () => {
    const state = weightMilestoneState(
      milestone('held_below', HELD),
      spread(10, 195),
      '2027-03-28',
    );

    expect(state.reachedOn).toBeNull();
    expect(state.current.window).toEqual({ readingCount: 10, highestLbs: 195 });
  });

  it('holds on the 28th day with 16 readings, every one under', () => {
    const state = weightMilestoneState(
      milestone('held_below', HELD),
      spread(16, 195),
      '2027-03-28',
    );

    expect(state.reachedOn).toBe('2027-03-28');
  });

  it('does not hold when one reading in the window is exactly at the value', () => {
    const readings = [...daily(START, Array<number>(27).fill(195)), reading('2027-03-28', 200)];

    const state = weightMilestoneState(milestone('held_below', HELD), readings, '2027-03-28');

    expect(state.reachedOn).toBeNull();
    expect(state.current.window).toEqual({ readingCount: 28, highestLbs: 200 });
  });

  it('does not count a window that reaches back before its start date', () => {
    const readings = daily('2027-02-15', Array<number>(30).fill(195));

    const state = weightMilestoneState(milestone('held_below', HELD), readings, '2027-03-16');

    expect(state.reachedOn).toBeNull();
    expect(state.current.window?.readingCount).toBe(16);
  });
});
