// The `#/weight` read model (VW-1010, V1). Every weight here is invented.
//
// MUTATIONS (weight-overview-read-model.test.mutations.json):
// - Dropping the 14-day gap check fails "reads no rate across more than 14 days without a
//   reading, though both trends exist".
// - Taking the earlier trend on the exact day only fails "takes the trend a day either side".

import { describe, expect, it } from 'vitest';

import { addDays } from '../../plan/block-calendar.js';
import { buildWeightOverview, type WeightOverviewInput } from '../read-models/weight-overview.js';
import type { StoredDietPhase, StoredWeightMilestone } from '../../store/types.js';

const TODAY = '2026-03-30';

/** One reading `daysAgo` days before TODAY, in the morning. */
function reading(daysAgo: number, lbs: number) {
  return { measuredAt: `${addDays(TODAY, -daysAgo)}T07:00:00.000Z`, bodyweightLbs: lbs };
}

/** A reading every day from `from` days ago to `to` days ago, at `lbsAt(daysAgo)`. */
function daily(from: number, to: number, lbsAt: (daysAgo: number) => number) {
  const rows = [];
  for (let daysAgo = from; daysAgo >= to; daysAgo--) rows.push(reading(daysAgo, lbsAt(daysAgo)));
  return rows;
}

function overview(input: Partial<WeightOverviewInput>) {
  return buildWeightOverview({ readings: [], milestones: [], phases: [], today: TODAY, ...input });
}

function milestone(fields: Partial<StoredWeightMilestone>): StoredWeightMilestone {
  return {
    id: 'm1',
    userId: 'local',
    kind: 'reading_below',
    valueLbs: 170,
    startsOn: addDays(TODAY, -60),
    declaredAt: `${addDays(TODAY, -60)}T12:00:00.000Z`,
    ...fields,
  };
}

describe('the weight overview with steady weigh-ins', () => {
  // Rising 0.1 lb a day from 160.0 seventy days ago.
  const readings = daily(70, 0, (daysAgo) => 160 + (70 - daysAgo) / 10);

  it('states the trend, the last reading and the 4- and 8-week change per week', () => {
    const view = overview({ readings });

    expect(view.trend?.lbs).toBeCloseTo(166.7, 5);
    expect(view.lastReading).toEqual({ on: TODAY, lbs: 167 });
    const [four, eight] = view.rates;
    expect(four.weeks).toBe(4);
    expect(four.change).toMatchObject({ kind: 'change', fromOn: addDays(TODAY, -28) });
    if (four.change.kind !== 'change') throw new Error('expected a change');
    expect(four.change.changeLbs).toBeCloseTo(2.8, 5);
    expect(four.change.lbsPerWeek).toBeCloseTo(0.7, 5);
    expect(four.change.pctPerWeek).toBeCloseTo((0.7 / 163.9) * 100, 5);
    expect(eight.weeks).toBe(8);
    if (eight.change.kind !== 'change') throw new Error('expected a change');
    expect(eight.change.changeLbs).toBeCloseTo(5.6, 5);
  });

  it('counts one weigh-in a day over the last 28 days, today included', () => {
    const view = overview({ readings: [...readings, reading(0, 175)] });

    expect(view.weighInsLast28Days).toBe(28);
  });
});

describe('the weight overview after a gap', () => {
  it('leads with the reading and gives no trend or rate when only today follows the gap', () => {
    const readings = [...daily(60, 30, () => 170), reading(0, 176)];

    const view = overview({ readings });

    expect(view.trend).toBeNull();
    expect(view.lastReading).toEqual({ on: TODAY, lbs: 176 });
    expect(view.rates.map((rate) => rate.change.kind)).toEqual([
      'not_enough_weigh_ins',
      'not_enough_weigh_ins',
    ]);
  });

  it('reads no rate across more than 14 days without a reading, though both trends exist', () => {
    // Trends exist 28 days ago and today; nothing between 29 and 14 days ago, and the
    // readings back have had their 2 weeks to settle.
    const readings = [...daily(34, 29, () => 170), ...daily(14, 0, () => 174)];

    const view = overview({ readings });

    expect(view.trend).not.toBeNull();
    expect(view.rates[0].change).toEqual({ kind: 'not_enough_weigh_ins' });
  });

  it('still reads a rate across exactly 14 days without a reading', () => {
    const readings = [...daily(34, 28, () => 170), ...daily(14, 0, () => 174)];

    const view = overview({ readings });

    expect(view.rates[0].change).toMatchObject({ kind: 'change', changeLbs: 4 });
  });
});

describe('the earlier point of a change', () => {
  it('takes the trend a day either side when the exact day has none', () => {
    // 28 days ago the week holds two readings; 29 days ago it holds three.
    const readings = [
      reading(35, 170),
      reading(33, 170),
      reading(29, 170),
      ...daily(27, 0, () => 171),
    ];

    const view = overview({ readings });

    expect(view.rates[0].change).toMatchObject({ kind: 'change', fromOn: addDays(TODAY, -29) });
  });

  it('gives no change when neither the day nor a day either side has a trend', () => {
    const readings = [reading(33, 170), reading(31, 170), ...daily(26, 0, () => 171)];

    expect(overview({ readings }).rates[0].change.kind).toBe('not_enough_weigh_ins');
  });
});

describe('the declared phase', () => {
  const phase: StoredDietPhase = {
    id: 'p1',
    userId: 'local',
    phase: 'gain',
    startedAt: `${addDays(TODAY, -20)}T12:00:00.000Z`,
    declaredAt: `${addDays(TODAY, -20)}T12:00:00.000Z`,
  };

  it('says how many weeks in and the change since it began', () => {
    const readings = daily(40, 0, (daysAgo) => 180 - daysAgo / 10);

    const view = overview({ readings, phases: [phase] });

    expect(view.phase).toMatchObject({ phase: 'gain', startedOn: addDays(TODAY, -20), weeksIn: 2 });
    expect(view.phase?.change).toMatchObject({ kind: 'change', changeLbs: expect.closeTo(2, 5) });
  });

  it('shows no phase once the declared one has ended', () => {
    const ended = { ...phase, endedAt: `${addDays(TODAY, -5)}T12:00:00.000Z` };

    expect(overview({ phases: [ended] }).phase).toBeNull();
  });
});

describe('the milestones', () => {
  it('keeps a reached date after the weight rises, with the current reading beside it', () => {
    const readings = [...daily(20, 11, () => 172), reading(10, 169.5), ...daily(9, 0, () => 173)];

    const [state] = overview({ readings, milestones: [milestone({})] }).milestones;

    expect(state.state.reachedOn).toBe(addDays(TODAY, -10));
    expect(state.state.current.latestReading).toEqual({ on: TODAY, lbs: 173 });
  });

  it('judges each kind by its own rule and keeps the held window as stored', () => {
    const readings = daily(40, 0, () => 168);
    const held = milestone({ id: 'm2', kind: 'held_below', windowDays: 28, minReadings: 16 });

    const [view] = overview({ readings, milestones: [held] }).milestones;

    expect(view).toMatchObject({ kind: 'held_below', windowDays: 28, minReadings: 16 });
    expect(view.state.current.window).toEqual({ readingCount: 28, highestLbs: 168 });
    expect(view.state.reachedOn).not.toBeNull();
  });
});

describe('an empty store', () => {
  it('builds a page with nothing on it and no invented value', () => {
    expect(overview({})).toEqual({
      today: TODAY,
      trend: null,
      lastReading: null,
      rates: [
        { weeks: 4, change: { kind: 'not_enough_weigh_ins' } },
        { weeks: 8, change: { kind: 'not_enough_weigh_ins' } },
      ],
      weighInsLast28Days: 0,
      phase: null,
      milestones: [],
      toNextMilestoneLbs: null,
      chart: {
        readings: [],
        trendSegments: [],
        weeklyLine: [],
        projection: null,
        plannedRate: null,
        dailySpreadLbs: null,
        waterWeeks: null,
        settling: null,
        clinic: [],
        monthOnly: [],
      },
      weeklyChanges: [],
      waist: [],
      waistMean: [],
      lab: { tests: [], changes: [] },
    });
  });
});
