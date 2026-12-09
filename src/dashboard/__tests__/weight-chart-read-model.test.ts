// The `#/weight` chart series in the read model (VW-1010): the trend broken at gaps, the
// projection and its milestone dates, the settling after a break, the line through weekly
// weigh-ins, the held strip, the waist's mean and the planned rate.
// Every number here is invented.
//
// MUTATIONS (weight-chart-read-model.test.mutations.json):
// - Never breaking the trend line fails "breaks the trend line after more than 14 days and
//   draws nothing inside the gap".
// - Breaking the waist's mean only after 28 days fails "breaks the waist's 4-week mean after
//   more than 21 days without a reading".
// - Joining weigh-ins up to 21 days apart, or only under 16, fails "joins weigh-ins 16 days
//   apart and breaks at 17".
// - Dropping the scale-family check fails "never joins weigh-ins from two scale families".
// - Drawing weekly points on trend days fails "draws no weekly point on a day with a 7-day
//   trend".
// - Reading a weekly rate from 3 points fails "reads a 4-week rate from 4 weekly points and
//   says so, and none from 3".
// - Settling only after 7 days between readings fails "holds the projection and both rates for
//   14 days from a reading 6 days after the last".
// - Settling at more than 5 days, not 5 or more, fails "settles after 5 days between readings,
//   not after 4".
// - Settling after any break, trend or not, fails "never settles weekly weigh-ins that had no
//   7-day trend".
// - A hold that never ends fails "reads the projection and the rates again on day 14".
// - Holding a rate with no number fails "says not enough weigh-ins, not held, for a rate with
//   no number after a long break".
// - Starting the planned line at the goal's start inside a phase fails "starts from the trend on
//   the day the phase began, not from the goal’s own start".
// - Drawing a corridor as a flat planned line fails "draws no line for a corridor with no weekly
//   rate".
// - Hiding the planned line while readings settle fails "keeps the line while readings settle
//   after a break, since it is a plan".
// - Treating an accepted plan as a phase start fails "never moves the trend, the rates, the
//   projection or a milestone".

import { describe, expect, it } from 'vitest';

import { addDays } from '../../plan/block-calendar.js';
import { buildWeightOverview, type WeightOverviewInput } from '../read-models/weight-overview.js';
import { weeklyLine, type BodyRow, type ScaleFamily } from '../read-models/weight-series.js';
import type {
  StoredDietPhase,
  StoredGoalTarget,
  StoredWeightMilestone,
} from '../../store/types.js';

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
    const readings = [...daily(400, 30, (d) => 171 + d * 0.01), ...daily(14, 0, () => 171)];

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

describe('the waist', () => {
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

  it('breaks the waist’s 4-week mean after more than 21 days without a reading', () => {
    const readings = [
      reading(100, 175, { waistIn: 39.0 }),
      reading(79, 175, { waistIn: 38.6 }),
      reading(57, 174, { waistIn: 38.4 }),
      reading(50, 174, { waistIn: 38.0 }),
    ];

    const runs = overview({ readings }).waistMean.map((run) => run.map((r) => r.on));

    expect(runs).toEqual([
      [addDays(TODAY, -100), addDays(TODAY, -79)],
      [addDays(TODAY, -57), addDays(TODAY, -50)],
    ]);
  });

  it('means the readings of the 28 days ending each day, never across a break', () => {
    const readings = [
      reading(80, 176, { waistIn: 40.0 }),
      reading(50, 175, { waistIn: 39.0 }),
      reading(40, 175, { waistIn: 38.0 }),
      reading(20, 174, { waistIn: 37.0 }),
    ];

    const [early, late] = overview({ readings }).waistMean;

    expect(early).toEqual([{ on: addDays(TODAY, -80), inches: 40.0 }]);
    expect(late.map((r) => r.inches)).toEqual([39.0, 38.5, 37.5]);
  });
});

describe('the planned rate (VW-1103)', () => {
  function target(fields: Partial<StoredGoalTarget>): StoredGoalTarget {
    return {
      metric: 'bodyweight',
      startValue: 204,
      startMeasuredAt: `${addDays(TODAY, -42)}T07:00:00.000Z`,
      bandLowPctPerWeek: -0.5,
      acceptedBy: 'user',
      ...fields,
    } as StoredGoalTarget;
  }
  function phase(startedOn: string): StoredDietPhase {
    return {
      id: 'p',
      userId: 'local',
      phase: 'fat-loss',
      startedAt: `${startedOn}T12:00:00.000Z`,
      declaredAt: `${startedOn}T12:00:00.000Z`,
    };
  }
  /** An invented lifter losing 0.1 lb a day: 203 seventy days ago, 196 today. */
  const cutting = daily(70, 0, (d) => 196 + d * 0.1);
  const phaseOn = addDays(TODAY, -21);

  it('starts from the trend on the day the phase began, not from the goal’s own start', () => {
    const view = overview({
      readings: cutting,
      phases: [phase(phaseOn)],
      goalTargets: [target({})],
    });
    const trendThen = overview({ readings: cutting, today: phaseOn }).trend;

    expect(view.chart.plannedRate).toEqual({
      startOn: phaseOn,
      startLbs: trendThen?.lbs,
      pctPerWeek: -0.5,
      from: 'phase',
    });
  });

  it('starts from the accepted goal’s start without an open phase', () => {
    const view = overview({ readings: cutting, goalTargets: [target({})] });

    expect(view.chart.plannedRate).toEqual({
      startOn: addDays(TODAY, -42),
      startLbs: 204,
      pctPerWeek: -0.5,
      from: 'goal',
    });
  });

  it('draws no line for a corridor with no weekly rate', () => {
    const corridor = target({ bandLowPctPerWeek: 0 });

    expect(overview({ readings: cutting, goalTargets: [corridor] }).chart.plannedRate).toBeNull();
  });

  it('leaves it out for a proposal nobody accepted, or a retired target', () => {
    const proposals = [target({ acceptedBy: undefined }), target({ retiredAt: TODAY })];

    expect(overview({ readings: cutting, goalTargets: proposals }).chart.plannedRate).toBeNull();
  });

  it('keeps the line while readings settle after a break, since it is a plan', () => {
    const backOn = addDays(TODAY, -3);
    const readings = [...daily(90, 10, (d) => 196 + d * 0.1), ...daily(3, 0, () => 197)];

    const view = overview({ readings, phases: [phase(backOn)], goalTargets: [target({})] });

    expect(view.chart.settling).not.toBeNull();
    expect(view.chart.plannedRate?.pctPerWeek).toBe(-0.5);
  });

  it('never moves the trend, the rates, the projection or a milestone', () => {
    const input = {
      readings: daily(400, 0, (d) => 196 + d * 0.1),
      phases: [phase(addDays(TODAY, -40))],
      milestones: [milestone({ valueLbs: 195 })],
    };

    const without = overview(input);
    const withPlan = overview({ ...input, goalTargets: [target({ bandLowPctPerWeek: -1 })] });

    expect(without.chart.projection).not.toBeNull();
    expect(withPlan.chart.plannedRate).not.toBeNull();
    expect({ ...withPlan, chart: { ...withPlan.chart, plannedRate: null } }).toEqual(without);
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

describe('settling after a break in weigh-ins (VW-1099)', () => {
  /** Losing 0.1 lb a day for a year up to `gapDays` before `backOn`, then daily from it. */
  function brokenAt(backOn: string, gapDays: number): BodyRow[] {
    const daysAgo = (on: string) => Math.round((Date.parse(TODAY) - Date.parse(on)) / 86_400_000);
    const back = daysAgo(backOn);
    return [
      ...daily(back + 400, back + gapDays, (d) => 171 + d * 0.01),
      ...daily(back, -20, () => 175),
    ];
  }
  const backOn = addDays(TODAY, -13);
  const readings = brokenAt(backOn, 6);
  const on = (today: string) =>
    buildWeightOverview({ readings, milestones: [], phases: [], today });

  it('holds the projection and both rates for 14 days from a reading 6 days after the last', () => {
    for (const today of [addDays(backOn, 2), addDays(backOn, 13)]) {
      const view = on(today);

      expect(view.chart.settling).toEqual({
        afterOn: addDays(backOn, -6),
        fromOn: backOn,
        toOn: addDays(backOn, 13),
      });
      expect(view.chart.projection).toBeNull();
      expect(view.rates.map((r) => r.change)).toEqual([
        { kind: 'held', resumesOn: addDays(backOn, 14) },
        { kind: 'held', resumesOn: addDays(backOn, 14) },
      ]);
      expect(view.trend).not.toBeNull();
      expect(view.chart.readings.at(-1)?.on).toBe(today);
    }
  });

  it('reads the projection and the rates again on day 14', () => {
    const view = on(addDays(backOn, 14));

    expect(view.chart.settling).toBeNull();
    expect(view.chart.projection).not.toBeNull();
    expect(view.rates.map((r) => r.change.kind)).toEqual(['change', 'change']);
  });

  it('settles after 5 days between readings, not after 4', () => {
    const settles = (gapDays: number) =>
      buildWeightOverview({
        readings: brokenAt(TODAY, gapDays),
        milestones: [],
        phases: [],
        today: TODAY,
      }).chart.settling;

    expect(settles(5)).not.toBeNull();
    expect(settles(4)).toBeNull();
  });

  it('holds a new phase’s projection while settling, then holds its centre flat', () => {
    const phase = {
      id: 'p',
      userId: 'local',
      phase: 'fat-loss',
      startedAt: `${addDays(backOn, 3)}T12:00:00.000Z`,
      declaredAt: `${addDays(backOn, 3)}T12:00:00.000Z`,
    };
    const inPhase = (today: string) =>
      buildWeightOverview({ readings, milestones: [], phases: [phase], today });

    const settling = inPhase(addDays(backOn, 5));
    const settled = inPhase(addDays(backOn, 14));

    expect(settling.chart.projection).toBeNull();
    expect(settling.chart.waterWeeks).not.toBeNull();
    expect(settled.chart.projection?.ratePerWeekLbs).toBe(0);
  });

  it('never settles weekly weigh-ins that had no 7-day trend', () => {
    const weekly = [0, 7, 14, 21, 28, 35].map((d) => reading(d, 172));

    expect(overview({ readings: weekly }).chart.settling).toBeNull();
  });

  it('says not enough weigh-ins, not held, for a rate with no number after a long break', () => {
    const view = buildWeightOverview({
      readings: brokenAt(addDays(TODAY, -5), 40),
      milestones: [],
      phases: [],
      today: TODAY,
    });

    expect(view.chart.settling).not.toBeNull();
    expect(view.rates.map((r) => r.change.kind)).toEqual([
      'not_enough_weigh_ins',
      'not_enough_weigh_ins',
    ]);
  });
});
