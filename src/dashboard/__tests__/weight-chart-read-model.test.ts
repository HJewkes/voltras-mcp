// The `#/weight` chart series in the read model (VW-1010): the trend broken at gaps, the
// projection and its milestone dates, the line through weekly weigh-ins, the held strip, the body-fat runs and the planned rate.
// Every number here is invented.
//
// MUTATIONS (weight-chart-read-model.test.mutations.json):
// - Never breaking the trend line fails "breaks the trend line after more than 14 days and
//   draws nothing inside the gap".
// - Joining body-fat readings across sources fails "never joins body-fat readings from two
//   sources".
// - Joining weigh-ins up to 21 days apart, or only under 16, fails "joins weigh-ins 16 days
//   apart and breaks at 17".
// - Dropping the scale-family check fails "never joins weigh-ins from two scale families".
// - Drawing weekly points on trend days fails "draws no weekly point on a day with a 7-day
//   trend".
// - Reading a weekly rate from 3 points fails "reads a 4-week rate from 4 weekly points and
//   says so, and none from 3".

import { describe, expect, it } from 'vitest';

import { addDays } from '../../plan/block-calendar.js';
import { buildWeightOverview, type WeightOverviewInput } from '../read-models/weight-overview.js';
import { weeklyLine, type BodyRow, type ScaleFamily } from '../read-models/weight-series.js';
import type { StoredGoalTarget, StoredWeightMilestone } from '../../store/types.js';

const TODAY = '2026-06-15';
const WOBBLE = [0.5, -0.4, 0.8, -0.6, 0.1, -0.3, 0.4];

function reading(daysAgo: number, lbs: number, extra: Partial<BodyRow> = {}): BodyRow {
  return { measuredAt: `${addDays(TODAY, -daysAgo)}T07:00:00.000Z`, bodyweightLbs: lbs, ...extra };
}

/** A reading every day from `from` to `to` days ago, along `lbsAt` plus a small wobble. */
function daily(from: number, to: number, lbsAt: (daysAgo: number) => number): BodyRow[] {
  const rows: BodyRow[] = [];
  for (let d = from; d >= to; d--) rows.push(reading(d, lbsAt(d) + WOBBLE[d % 7]));
  return rows;
}

function overview(input: Partial<WeightOverviewInput>) {
  return buildWeightOverview({ readings: [], milestones: [], phases: [], today: TODAY, ...input });
}

function milestone(fields: Partial<StoredWeightMilestone>): StoredWeightMilestone {
  return {
    id: 'm1',
    userId: 'local',
    kind: 'trend_at_or_below',
    valueLbs: 170,
    startsOn: addDays(TODAY, -60),
    declaredAt: `${addDays(TODAY, -60)}T12:00:00.000Z`,
    ...fields,
  };
}

/** Losing 0.1 lb a day: 0.7 a week, from 178 seventy days ago. */
const losing = daily(70, 0, (d) => 171 + d * 0.1);

describe('the trend line', () => {
  it('breaks the trend line after more than 14 days and draws nothing inside the gap', () => {
    const readings = [...daily(80, 40, () => 175), ...daily(20, 0, () => 172)];

    const { chart } = overview({ readings });

    expect(chart.trendSegments).toHaveLength(2);
    const [before, after] = chart.trendSegments;
    // The 7-day mean lasts while 3 readings stay in its week: to 36 days ago, then from 18.
    expect(before.at(-1)?.on).toBe(addDays(TODAY, -36));
    expect(after[0].on).toBe(addDays(TODAY, -18));
    const inGap = (on: string) => on > addDays(TODAY, -40) && on < addDays(TODAY, -20);
    expect(chart.readings.some((r) => inGap(r.on))).toBe(false);
  });

  it('keeps one line through a gap of 14 days or less', () => {
    const readings = [...daily(60, 30, () => 175), ...daily(19, 0, () => 174)];

    expect(overview({ readings }).chart.trendSegments).toHaveLength(1);
  });
});

describe('the projection', () => {
  /** Level at 172 for most of a year, then losing 0.2 lb a day for the last 10 weeks. */
  const levelThenLosing = daily(400, 0, (d) => 172 - 0.2 * Math.max(0, 70 - d));

  it('leans at half the 8-week rate', () => {
    const view = overview({ readings: levelThenLosing });

    expect(view.chart.projection?.ratePerWeekLbs).toBeCloseTo(-0.7, 5);
  });

  it('projects nothing with fewer than 60 past 4-week windows', () => {
    const view = overview({ readings: losing });

    expect(view.rates[0].change.kind).toBe('change');
    expect(view.chart.projection).toBeNull();
  });

  it('holds the centre flat across a gap of more than 14 days inside the 8 weeks', () => {
    const readings = [...daily(400, 30, (d) => 171 + d * 0.01), ...daily(12, 0, () => 171)];

    const view = overview({ readings, milestones: [milestone({ valueLbs: 168 })] });

    expect(view.rates[1].change.kind).toBe('not_enough_weigh_ins');
    expect(view.chart.projection?.ratePerWeekLbs).toBe(0);
    expect(view.milestones[0].projected).toBeNull();
  });

  it('dates a lower milestone the projection reaches, as a span', () => {
    const trend = overview({ readings: levelThenLosing }).trend!.lbs;

    const view = overview({
      readings: levelThenLosing,
      milestones: [milestone({ valueLbs: trend - 1 })],
    });

    const projected = view.milestones[0].projected!;
    expect(projected.earliestOn <= projected.centreOn).toBe(true);
    expect(projected.centreOn <= projected.latestOn).toBe(true);
    expect(projected.latestOn <= addDays(TODAY, 28)).toBe(true);
  });

  it('gives no date for a lower milestone while the trend is going up', () => {
    const rising = daily(400, 0, (d) => 172 + 0.2 * Math.max(0, 70 - d));

    const view = overview({ readings: rising, milestones: [milestone({ valueLbs: 170 })] });

    expect(view.chart.projection).not.toBeNull();
    expect(view.milestones[0].projected).toBeNull();
  });

  it('gives a reached milestone its date and no projection', () => {
    const view = overview({
      readings: losing,
      milestones: [milestone({ kind: 'reading_below', valueLbs: 174 })],
    });

    expect(view.milestones[0].state.reachedOn).not.toBeNull();
    expect(view.milestones[0].projected).toBeNull();
  });

  it('gives a held milestone no projected date', () => {
    const view = overview({
      readings: losing,
      milestones: [
        milestone({ kind: 'held_below', valueLbs: 169, windowDays: 28, minReadings: 16 }),
      ],
    });

    expect(view.milestones[0].projected).toBeNull();
  });

  it('measures the distance down to the nearest milestone not yet reached', () => {
    const view = overview({
      readings: losing,
      milestones: [
        milestone({ id: 'a', valueLbs: 168 }),
        milestone({ id: 'b', kind: 'reading_below', valueLbs: 174 }),
        milestone({ id: 'c', kind: 'held_below', valueLbs: 172, windowDays: 90, minReadings: 80 }),
      ],
    });

    expect(view.milestones[2].state.reachedOn).toBeNull();

    expect(view.toNextMilestoneLbs).toBeCloseTo(view.trend!.lbs - 168, 9);
  });
});

describe('the held strip', () => {
  it('marks each day under, at or over, or blank when there was no weigh-in', () => {
    const readings = [reading(3, 169.0), reading(2, 171.0), reading(0, 170.0)];
    const held = milestone({
      kind: 'held_below',
      valueLbs: 170,
      windowDays: 5,
      minReadings: 3,
      startsOn: addDays(TODAY, -3),
    });

    const [view] = overview({ readings, milestones: [held] }).milestones;

    expect(view.heldDays?.map((d) => d.mark)).toEqual([
      'before_start',
      'under',
      'at_or_over',
      'none',
      'at_or_over',
    ]);
  });
});

describe('waist and body fat', () => {
  it('lists each day’s waist, oldest first', () => {
    const readings = [
      reading(40, 175, { waistIn: 38.2 }),
      reading(10, 173, { waistIn: 37.6 }),
      reading(5, 172),
    ];

    expect(overview({ readings }).waist).toEqual([
      { on: addDays(TODAY, -40), inches: 38.2 },
      { on: addDays(TODAY, -10), inches: 37.6 },
    ]);
  });

  it('never joins body-fat readings from two sources', () => {
    const readings = [
      reading(90, 176, { bodyFatPct: 24.0, bodyFatSource: 'consumer_bia' }),
      reading(60, 175, { bodyFatPct: 23.5, bodyFatSource: 'consumer_bia' }),
      reading(45, 174, { bodyFatPct: 26.0, bodyFatSource: 'dexa' }),
      reading(30, 173, { bodyFatPct: 23.0, bodyFatSource: 'consumer_bia' }),
    ];

    const runs = overview({ readings }).bodyFat;

    expect(runs.map((run) => run.map((p) => p.source))).toEqual([
      ['consumer_bia', 'consumer_bia'],
      ['dexa'],
      ['consumer_bia'],
    ]);
  });

  it('carries each source’s error on one reading, and none where none is published', () => {
    const readings = [
      reading(30, 173, { bodyFatPct: 23.0, bodyFatSource: 'dexa' }),
      reading(20, 172, { bodyFatPct: 22.0, bodyFatSource: 'navy_tape' }),
    ];

    const errors = overview({ readings })
      .bodyFat.flat()
      .map((p) => p.errorPctPoints);

    expect(errors).toEqual([4.5, null]);
  });
});

describe('the planned rate', () => {
  function target(fields: Partial<StoredGoalTarget>): StoredGoalTarget {
    return {
      metric: 'bodyweight',
      startValue: 180,
      startMeasuredAt: `${addDays(TODAY, -42)}T07:00:00.000Z`,
      bandLowPctPerWeek: -0.5,
      acceptedBy: 'user',
      ...fields,
    } as StoredGoalTarget;
  }

  it('draws the accepted bodyweight target’s committed rate', () => {
    const view = overview({ readings: losing, goalTargets: [target({})] });

    expect(view.chart.plannedRate).toEqual({
      startOn: addDays(TODAY, -42),
      startLbs: 180,
      lbsPerWeek: -0.9,
    });
  });

  it('leaves it out for a proposal nobody accepted, or a retired target', () => {
    const proposals = [target({ acceptedBy: undefined }), target({ retiredAt: TODAY })];

    expect(overview({ readings: losing, goalTargets: proposals }).chart.plannedRate).toBeNull();
  });
});

describe('the change each week', () => {
  it('reads the trend a week apart, with a blank week where either end has none', () => {
    const readings = [...daily(40, 22, () => 175), ...daily(13, 0, () => 173)];

    const weeks = overview({ readings }).weeklyChanges;

    expect(weeks.at(-1)?.changeLbs).toBeCloseTo(0, 9);
    expect(weeks.some((w) => w.changeLbs === null)).toBe(true);
  });
});

describe('the line through weekly weigh-ins (VW-1099)', () => {
  /** One reading on each of these days ago, 0.5 lb lower each week. */
  const weekly = (daysAgo: number[]) => daysAgo.map((d) => reading(d, 180 + d / 14));
  const family = (on: number, f: ScaleFamily) => ({ on: addDays(TODAY, -on), lbs: 180, family: f });

  it('joins weigh-ins 7 days apart, each point the mean of it and the one before', () => {
    const view = overview({ readings: weekly([21, 14, 7, 0]) });

    expect(view.trend).toBeNull();
    expect(view.chart.weeklyLine).toEqual([
      [
        { on: addDays(TODAY, -14), lbs: 180 + (21 + 14) / 28 },
        { on: addDays(TODAY, -7), lbs: 180 + (14 + 7) / 28 },
        { on: TODAY, lbs: 180 + 7 / 28 },
      ],
    ]);
  });

  it('joins weigh-ins 16 days apart and breaks at 17', () => {
    const runs = overview({ readings: weekly([56, 49, 33, 26, 9, 2]) }).chart.weeklyLine;

    // 9 days ago follows 17 days on: a break, and the one point after it is no line.
    expect(runs.map((run) => run.map((p) => p.on))).toEqual([
      [addDays(TODAY, -49), addDays(TODAY, -33), addDays(TODAY, -26)],
    ]);
  });

  it('never joins weigh-ins from two scale families', () => {
    const runs = weeklyLine(
      [family(21, 'home'), family(14, 'home'), family(7, 'lab'), family(0, 'lab')],
      [],
    );

    expect(runs.map((run) => run.map((p) => p.on))).toEqual([]);
  });

  it('draws no weekly point on a day with a 7-day trend', () => {
    const readings = [...weekly([35, 28, 21]), ...daily(6, 0, () => 179)];

    const view = overview({ readings });

    // The trend starts 4 days ago, the third day of daily weigh-ins.
    expect(view.chart.trendSegments.flat()[0].on).toBe(addDays(TODAY, -4));
    expect(view.chart.weeklyLine.map((run) => run.map((p) => p.on))).toEqual([
      [28, 21, 6, 5].map((d) => addDays(TODAY, -d)),
    ]);
  });

  it('reads a 4-week rate from 4 weekly points and says so, and none from 3', () => {
    const four = overview({ readings: weekly([35, 28, 21, 14, 7, 0]) }).rates[0].change;
    // Fortnightly: the line reaches back 4 weeks with only 3 points in them.
    const three = overview({ readings: weekly([42, 28, 14, 0]) }).rates[0].change;

    expect(four).toMatchObject({ kind: 'change', basis: 'weekly', fromOn: addDays(TODAY, -28) });
    expect(four.kind === 'change' && four.lbsPerWeek).toBeCloseTo(-0.5, 9);
    expect(three.kind).toBe('not_enough_weigh_ins');
  });
});
