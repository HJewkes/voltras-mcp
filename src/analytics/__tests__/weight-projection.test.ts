// The weight projection and its band (VW-1010). Every weight here is invented.
//
// MUTATIONS (weight-projection.test.mutations.json):
// - Dropping the rate term from the band fails "widens the band with every week ahead".
// - Taking the crossing from the near edge instead of the centre fails "gives no date when
//   only the band reaches the value".

import { describe, expect, it } from 'vitest';

import { addDays } from '../../plan/block-calendar.js';
import {
  bandHalfWidth,
  PROJECTION_HORIZON_DAYS,
  projectedCrossing,
  projectionSpread,
  weightProjection,
  type DayValue,
  type WeightProjectionInput,
} from '../weight-projection.js';

const TODAY = '2026-05-04';
const WOBBLE = [0.6, -0.4, 0.9, -0.7, 0.2, -0.5, 0.3];

/** Daily readings for `days` days ending today, along `lbsAt(daysAgo)` plus a fixed wobble. */
function history(days: number, lbsAt: (daysAgo: number) => number, wobble = 1): DayValue[] {
  const rows: DayValue[] = [];
  for (let daysAgo = days - 1; daysAgo >= 0; daysAgo--) {
    rows.push({ on: addDays(TODAY, -daysAgo), lbs: lbsAt(daysAgo) + wobble * WOBBLE[daysAgo % 7] });
  }
  return rows;
}

/** The plain 7-day mean on each day with a full week behind it. */
function trendsOf(readings: readonly DayValue[]): DayValue[] {
  return readings.slice(6).map((r, i) => ({
    on: r.on,
    lbs: readings.slice(i, i + 7).reduce((sum, x) => sum + x.lbs, 0) / 7,
  }));
}

function input(rate: number | null, readings = history(70, (d) => 180 + d * 0.1)) {
  const trends = trendsOf(readings);
  return {
    today: TODAY,
    trendLbs: trends[trends.length - 1].lbs,
    trendReadingCount: 7,
    ratePerWeekLbs: rate,
    readings,
    trends,
  } satisfies WeightProjectionInput;
}

describe('the weight projection', () => {
  it('draws nothing without a 4-week rate', () => {
    expect(weightProjection(input(null))).toBeNull();
  });

  it('runs from the trend today along the rate, about 12 weeks out', () => {
    const projection = weightProjection(input(-0.7))!;

    expect(projection.points).toHaveLength(PROJECTION_HORIZON_DAYS + 1);
    expect(projection.horizonOn).toBe(addDays(TODAY, 84));
    expect(projection.points[0].centreLbs).toBeCloseTo(input(-0.7).trendLbs, 9);
    expect(projection.points[14].centreLbs - projection.points[0].centreLbs).toBeCloseTo(-1.4, 9);
  });

  it('widens the band with every week ahead', () => {
    const { points } = weightProjection(input(-0.7))!;
    const widths = points.map((p) => p.highLbs - p.lowLbs);

    widths.slice(1).forEach((width, i) => expect(width).toBeGreaterThan(widths[i]));
    expect(widths[84]).toBeGreaterThan(widths[7] * 3);
  });

  it('draws a wider band for noisier readings', () => {
    const calm = projectionSpread(
      input(
        -0.7,
        history(70, (d) => 180 + d * 0.1, 0.5),
      ),
    );
    const noisy = projectionSpread(
      input(
        -0.7,
        history(70, (d) => 180 + d * 0.1, 2),
      ),
    );

    expect(bandHalfWidth(noisy, 6)).toBeGreaterThan(bandHalfWidth(calm, 6));
  });

  it('draws a wider band when the rate has wandered', () => {
    const steady = history(70, (d) => 180 + d * 0.1);
    const wandering = history(70, (d) => 180 + d * 0.1 + (d < 14 ? (14 - d) * 0.15 : 0));

    expect(projectionSpread(input(-0.7, wandering)).rateSdLbsPerWeek).toBeGreaterThan(
      projectionSpread(input(-0.7, steady)).rateSdLbsPerWeek,
    );
  });
});

describe('where the projection meets a milestone', () => {
  it('gives a span of days that holds the centre crossing', () => {
    const projection = weightProjection(input(-0.7))!;
    const value = projection.points[0].centreLbs - 3;

    const crossing = projectedCrossing(projection, value)!;

    expect(crossing.centreOn).toBe(addDays(TODAY, 30));
    expect(crossing.earliestOn < crossing.centreOn).toBe(true);
    expect(crossing.latestOn).not.toBeNull();
    expect(crossing.centreOn < crossing.latestOn!).toBe(true);
  });

  it('leaves the far end open when the far edge does not get there inside the horizon', () => {
    const projection = weightProjection(input(-0.7))!;
    const value = projection.points[0].centreLbs - 0.7 * 11;

    const crossing = projectedCrossing(projection, value)!;

    expect(crossing.centreOn <= projection.horizonOn).toBe(true);
    expect(crossing.latestOn).toBeNull();
  });

  it('gives no date for a lower milestone when the trend is flat', () => {
    const projection = weightProjection(input(0))!;

    expect(projectedCrossing(projection, projection.points[0].centreLbs - 2)).toBeNull();
  });

  it('gives no date for a lower milestone when the trend is going up', () => {
    const projection = weightProjection(input(0.5))!;

    expect(projectedCrossing(projection, projection.points[0].centreLbs - 2)).toBeNull();
  });

  it('gives no date when only the band reaches the value', () => {
    const projection = weightProjection(input(-0.1))!;
    const value = projection.points[0].centreLbs - 2;

    expect(projection.points.at(-1)!.lowLbs).toBeLessThan(value);
    expect(projectedCrossing(projection, value)).toBeNull();
  });

  it('dates a milestone above the trend when the trend is going up', () => {
    const projection = weightProjection(input(0.5))!;

    const crossing = projectedCrossing(projection, projection.points[0].centreLbs + 2);

    expect(crossing?.centreOn).toBe(addDays(TODAY, 28));
  });
});
