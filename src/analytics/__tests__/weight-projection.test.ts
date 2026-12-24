// The weight projection and its band (VW-1010, VW-1090). Every weight here is invented.
//
// MUTATIONS (weight-projection.test.mutations.json):
// - A band from the misses' root-mean-square times 1.28 fails "makes the band at 4 weeks the
//   80th percentile of the rule's own past misses".
// - A floor of `<=` 60, or none, fails "draws nothing with 59 past windows and a projection
//   with 60".
// - Reading windows through today fails "learns the band only from windows that ended by the
//   last whole week".
// - Stopping the points a day short fails "dates a milestone the far edge reaches on day 28";
//   dropping the far-edge check fails "gives no date when the far edge gets there only after
//   4 weeks".
// - Leaning on the 4-week rate fails "leans the centre at half the 8-week rate".
// - Carrying the pre-phase rate fails "holds the centre flat when a phase was declared 3 days
//   ago after a 4-week gain"; reading 8 weeks across the phase start fails "on day 28 reads
//   the rate from the phase start, not across it"; letting the slack day reach before the
//   phase fails "never takes the earlier trend from the day before the phase began".

import { describe, expect, it } from 'vitest';

import { addDays } from '../../plan/block-calendar.js';
import { nearestRank } from '../projection-misses.js';
import {
  bandThroughOn,
  PROJECTION_HORIZON_DAYS,
  projectedCrossing,
  weightProjection,
  type DayValue,
} from '../weight-projection.js';

/** A Wednesday: the band reads windows through the Sunday three days earlier. */
const TODAY = '2026-05-06';
const THROUGH = bandThroughOn(TODAY);

/** A trend every day for `days` days ending today, at `lbsAt(daysAgo)`. */
function trends(days: number, lbsAt: (daysAgo: number) => number): DayValue[] {
  const out: DayValue[] = [];
  for (let daysAgo = days - 1; daysAgo >= 0; daysAgo--) {
    out.push({ on: addDays(TODAY, -daysAgo), lbs: lbsAt(daysAgo) });
  }
  return out;
}

function project(series: DayValue[], countedDays = series.map((t) => t.on)) {
  return weightProjection({ today: TODAY, trends: series, countedDays });
}

const halfWidths = (series: DayValue[]) =>
  project(series)!.points.map((p) => p.highLbs - p.centreLbs);

/** Four weeks up 0.25 lb a day, four weeks down: the 8-week rate is always nothing. */
const zigzag = (daysAgo: number) => {
  const phase = daysAgo % 56;
  return 180 + 0.25 * (phase < 28 ? phase : 56 - phase);
};

describe('the weight projection', () => {
  it('draws nothing without a trend today', () => {
    const series = trends(200, () => 180).slice(0, -1);

    expect(project(series)).toBeNull();
  });

  it('runs 4 weeks from the trend today', () => {
    const projection = project(trends(200, zigzag))!;

    expect(projection.points).toHaveLength(PROJECTION_HORIZON_DAYS + 1);
    expect(projection.horizonOn).toBe(addDays(TODAY, 28));
    expect(projection.points[0]).toMatchObject({ on: TODAY, centreLbs: zigzag(0) });
  });

  it("makes the band at 4 weeks the 80th percentile of the rule's own past misses", () => {
    const series = trends(200, zigzag);
    const byDay = new Map(series.map((t) => [t.on, t.lbs]));
    const misses = series
      .filter((t) => t.on <= addDays(THROUGH, -27))
      .map((t) => {
        const check = addDays(t.on, 28) <= THROUGH ? addDays(t.on, 28) : addDays(t.on, 27);
        return Math.abs(byDay.get(check)! - t.lbs);
      });

    const band = halfWidths(series);

    expect(new Set(misses).size).toBeGreaterThan(10);
    expect(band[28]).toBeCloseTo(nearestRank(misses, 0.8)!, 9);
  });

  it('draws nothing with 59 past windows and a projection with 60', () => {
    // Each day with a trend from the first to 27 days before the band's last day is a window.
    const firstFor = (windows: number) => addDays(THROUGH, -27 - (windows - 1));
    const since = (first: string) => trends(200, zigzag).filter((t) => t.on >= first);

    expect(project(since(firstFor(59)))).toBeNull();
    expect(project(since(firstFor(60)))?.windowCount).toBe(60);
  });

  it('learns the band only from windows that ended by the last whole week', () => {
    const wavy = (daysAgo: number) => 180 + 3 * Math.sin(daysAgo / 9) + 0.01 * daysAgo;
    const calm = trends(200, wavy);
    const jumpAfterThrough = trends(200, (d) => wavy(d) + (addDays(TODAY, -d) > THROUGH ? 20 : 0));

    expect(halfWidths(jumpAfterThrough)).toEqual(halfWidths(calm));
  });

  it('leans the centre at half the 8-week rate', () => {
    // Level until 28 days ago, then up 0.2 lb a day: the 8-week rate is 0.7, the 4-week 1.4.
    const series = trends(200, (d) => 180 + 0.2 * Math.max(0, 28 - d));

    const projection = project(series)!;

    expect(projection.ratePerWeekLbs).toBeCloseTo(0.35, 9);
    expect(projection.points[14].centreLbs - projection.points[0].centreLbs).toBeCloseTo(0.7, 9);
  });

  it('holds the centre flat without an 8-week rate', () => {
    // Up 0.2 lb a day, with no weigh-in from 50 to 30 days ago.
    const series = trends(200, (d) => 180 + 0.2 * (200 - d)).filter((t) => {
      const daysAgo = (Date.parse(TODAY) - Date.parse(t.on)) / 86_400_000;
      return daysAgo > 50 || daysAgo < 30;
    });

    const projection = project(series)!;

    expect(projection.ratePerWeekLbs).toBe(0);
    expect(projection.points.at(-1)!.centreLbs).toBe(projection.points[0].centreLbs);
  });
});

describe('where the projection meets a milestone', () => {
  // Drifting slowly within half a pound for a year, then down 0.2 lb a day for 10 weeks: a
  // narrow band, and a centre falling faster than it widens.
  const level = (d: number) => 200 + 0.5 * Math.sin(d / 40);
  const series = trends(420, (d) => (d >= 70 ? level(d) : level(70) - 0.2 * (70 - d)));
  const projection = project(series)!;
  const farEdge = projection.points.map((p) => p.highLbs);

  it('falls faster than its band widens, so the far edge goes down every day', () => {
    farEdge.slice(1).forEach((lbs, i) => expect(lbs).toBeLessThan(farEdge[i]));
  });

  it('dates a milestone the far edge reaches on day 28', () => {
    const crossing = projectedCrossing(projection, farEdge[28]);

    expect(crossing?.latestOn).toBe(addDays(TODAY, 28));
    expect(crossing!.earliestOn <= crossing!.centreOn).toBe(true);
    expect(crossing!.centreOn <= crossing!.latestOn).toBe(true);
  });

  it('gives no date when the far edge gets there only after 4 weeks', () => {
    const value = farEdge[28] - 0.01;

    expect(projection.points[28].centreLbs).toBeLessThan(value);
    expect(projectedCrossing(projection, value)).toBeNull();
  });

  it('gives no date for a lower milestone when the centre is flat', () => {
    const flat = project(trends(200, zigzag))!;

    expect(projectedCrossing(flat, flat.points[0].centreLbs - 2)).toBeNull();
  });

  it('dates a milestone above the trend when the trend is going up', () => {
    const rising = trends(420, (d) => (d >= 70 ? level(d) : level(70) + 0.2 * (70 - d)));
    const up = project(rising)!;

    const crossing = projectedCrossing(up, up.points[28].lowLbs);

    expect(crossing?.latestOn).toBe(addDays(TODAY, 28));
  });
});

describe('the first weeks of a phase', () => {
  /** Level for most of a year, down 0.3 lb a day for 4 weeks to 22 days ago, then level. */
  const dropThenLevel = (d: number) => 200 - 0.3 * Math.min(28, Math.max(0, 50 - d));
  /** Level for most of a year, then up 0.25 lb a day for the last 4 weeks. */
  const gaining = (d: number) => 200 + 0.25 * Math.max(0, 28 - d);

  it('holds the centre flat when a phase was declared 3 days ago after a 4-week gain', () => {
    const series = trends(400, gaining);

    const projection = weightProjection({
      today: TODAY,
      trends: series,
      countedDays: series.map((t) => t.on),
      phaseStartOn: addDays(TODAY, -3),
    })!;

    expect(project(series)!.ratePerWeekLbs).toBeGreaterThan(0.4);
    expect(projection.ratePerWeekLbs).toBe(0);
    expect(projection.points[28].centreLbs).toBe(projection.points[0].centreLbs);
  });

  it('on day 28 reads the rate from the phase start, not across it', () => {
    // A 4-week drop ends 22 days ago; the phase began 28 days ago, inside the drop.
    const series = trends(400, (d) =>
      d <= 28 ? dropThenLevel(d) + 0.1 * (28 - d) : dropThenLevel(d),
    );
    const startOn = addDays(TODAY, -28);
    const byDay = new Map(series.map((t) => [t.on, t.lbs]));

    const projection = weightProjection({
      today: TODAY,
      trends: series,
      countedDays: series.map((t) => t.on),
      phaseStartOn: startOn,
    })!;

    const sincePhase = (byDay.get(TODAY)! - byDay.get(startOn)!) / 4;
    expect(projection.ratePerWeekLbs).toBeCloseTo(sincePhase / 2, 9);
  });

  it('never takes the earlier trend from the day before the phase began', () => {
    const series = trends(400, (d) =>
      d <= 30 ? dropThenLevel(d) + 0.1 * (30 - d) : dropThenLevel(d),
    );
    const startOn = addDays(TODAY, -30);
    const withoutStartDay = series.filter((t) => t.on !== startOn);
    const byDay = new Map(series.map((t) => [t.on, t.lbs]));

    const projection = weightProjection({
      today: TODAY,
      trends: withoutStartDay,
      countedDays: series.map((t) => t.on),
      phaseStartOn: startOn,
    })!;

    const dayAfter = addDays(startOn, 1);
    const fromDayAfter = (byDay.get(TODAY)! - byDay.get(dayAfter)!) / (29 / 7);
    expect(projection.ratePerWeekLbs).toBeCloseTo(fromDayAfter / 2, 9);
  });
});
