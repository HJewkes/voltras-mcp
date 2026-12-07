// VW-1010: where the 7-day trend weight goes if the last 4 weeks' rate holds, and how
// unsure that is. The `#/weight` chart draws the centre as a dashed line inside the band.
//
// THE CENTRE. The trend today plus the 4-week rate times the weeks ahead. Nothing else
// bends it: no target, no planned rate, no phase.
//
// THE BAND. Its half-width after `w` weeks is
//
//     halfWidth(w) = Z * sqrt(levelSe^2 + (rateSd * w)^2)
//
// where, from the lifter's own last 28 days:
//
// - `readingSd` is the standard deviation of each counted reading less the trend on its
//   day: how far one morning sits from the week around it.
// - `levelSe = readingSd / sqrt(n)`, with `n` the readings behind today's trend: how
//   unsure today's trend itself is.
// - `rateSd = sqrt(observedRateSd^2 + rateNoiseSe^2)`. `observedRateSd` is the standard
//   deviation of the 4-week rate taken on each of the last 28 days: how much the rate has
//   wandered. `rateNoiseSe = sqrt(2) * levelSe / 4` is the error a 4-week rate carries
//   from the two trend values it subtracts, so the band still widens when the rate has
//   held perfectly still.
// - `Z = 1.28`, the half-width of a central 80% interval if the errors were normal. They
//   are not quite, so the band is a picture of the spread, not a promise.
//
// The rate term grows with `w`, so the band widens with time. The horizon is 12 weeks:
// past that a 4-week rate says too little to draw.
//
// PURE. No store, no clock. Days are LOCAL calendar days ('YYYY-MM-DD').

import { addDays } from '../plan/block-calendar.js';

/** How far ahead the projection runs. ENGINEERING DEFAULT, ours. */
export const PROJECTION_HORIZON_DAYS = 84;

/** The band's multiplier on the standard error: a central 80% interval under normal errors. */
export const PROJECTION_BAND_Z = 1.28;

/** The span the rate is read over, and the span its spread is read from. */
export const PROJECTION_RATE_DAYS = 28;

export interface DayValue {
  on: string;
  lbs: number;
}

export interface ProjectionSpread {
  /** How far one counted reading sits from the trend on its day (SD, lb). */
  readingSdLbs: number;
  /** How unsure today's trend is (SE, lb). */
  levelSeLbs: number;
  /** How unsure the weekly rate is (SD, lb a week). */
  rateSdLbsPerWeek: number;
}

export interface ProjectionPoint {
  on: string;
  centreLbs: number;
  lowLbs: number;
  highLbs: number;
}

export interface WeightProjection {
  fromOn: string;
  horizonOn: string;
  ratePerWeekLbs: number;
  spread: ProjectionSpread;
  /** One point a day, today first. */
  points: ProjectionPoint[];
}

export interface WeightProjectionInput {
  today: string;
  /** Today's 7-day trend. */
  trendLbs: number;
  /** Readings behind today's trend. */
  trendReadingCount: number;
  /** The 4-week rate, lb a week. `null` when there is none: then there is no projection. */
  ratePerWeekLbs: number | null;
  /** One counted reading per day, oldest first. */
  readings: readonly DayValue[];
  /** The trend on each day it exists, oldest first. */
  trends: readonly DayValue[];
}

/** Where a projection meets a weight, as a span of days. */
export interface ProjectedCrossing {
  /** The first day the near band edge reaches the value. */
  earliestOn: string;
  /** The first day the centre reaches it. */
  centreOn: string;
  /** The first day the far band edge reaches it, or `null` when that is past the horizon. */
  latestOn: string | null;
}

function sd(values: readonly number[]): number {
  if (values.length < 2) return 0;
  const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
  const variance = values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / (values.length - 1);
  return Math.sqrt(variance);
}

function recentResiduals(input: WeightProjectionInput, trendOn: Map<string, number>): number[] {
  const from = addDays(input.today, 1 - PROJECTION_RATE_DAYS);
  return input.readings
    .filter((r) => r.on >= from && r.on <= input.today && trendOn.has(r.on))
    .map((r) => r.lbs - trendOn.get(r.on)!);
}

function recentRates(input: WeightProjectionInput, trendOn: Map<string, number>): number[] {
  const rates: number[] = [];
  const weeks = PROJECTION_RATE_DAYS / 7;
  for (let back = 0; back < PROJECTION_RATE_DAYS; back++) {
    const day = addDays(input.today, -back);
    const now = trendOn.get(day);
    const then = trendOn.get(addDays(day, -PROJECTION_RATE_DAYS));
    if (now !== undefined && then !== undefined) rates.push((now - then) / weeks);
  }
  return rates;
}

/** How much the lifter's own readings and rate vary: the inputs to the band. */
export function projectionSpread(input: WeightProjectionInput): ProjectionSpread {
  const trendOn = new Map(input.trends.map((t) => [t.on, t.lbs]));
  const readingSdLbs = sd(recentResiduals(input, trendOn));
  const levelSeLbs = readingSdLbs / Math.sqrt(Math.max(1, input.trendReadingCount));
  const rateNoiseSe = (Math.SQRT2 * levelSeLbs) / (PROJECTION_RATE_DAYS / 7);
  const observedRateSd = sd(recentRates(input, trendOn));
  return {
    readingSdLbs,
    levelSeLbs,
    rateSdLbsPerWeek: Math.sqrt(observedRateSd ** 2 + rateNoiseSe ** 2),
  };
}

/** The band's half-width `weeks` ahead. */
export function bandHalfWidth(spread: ProjectionSpread, weeks: number): number {
  return (
    PROJECTION_BAND_Z * Math.sqrt(spread.levelSeLbs ** 2 + (spread.rateSdLbsPerWeek * weeks) ** 2)
  );
}

/** The projection from today to the horizon, or `null` without a 4-week rate. */
export function weightProjection(input: WeightProjectionInput): WeightProjection | null {
  const rate = input.ratePerWeekLbs;
  if (rate === null || !Number.isFinite(rate)) return null;
  const spread = projectionSpread(input);
  const points: ProjectionPoint[] = [];
  for (let day = 0; day <= PROJECTION_HORIZON_DAYS; day++) {
    const weeks = day / 7;
    const centreLbs = input.trendLbs + rate * weeks;
    const half = bandHalfWidth(spread, weeks);
    points.push({
      on: addDays(input.today, day),
      centreLbs,
      lowLbs: centreLbs - half,
      highLbs: centreLbs + half,
    });
  }
  return {
    fromOn: input.today,
    horizonOn: addDays(input.today, PROJECTION_HORIZON_DAYS),
    ratePerWeekLbs: rate,
    spread,
    points,
  };
}

/**
 * The days the projection meets `valueLbs`, or `null` when its centre does not reach it
 * within the horizon: a flat rate, a rate moving away, or a crossing past the horizon all
 * give no date. Which edge is "near" follows the side the value is on.
 */
export function projectedCrossing(
  projection: WeightProjection,
  valueLbs: number,
): ProjectedCrossing | null {
  const start = projection.points[0];
  const below = valueLbs < start.centreLbs;
  const reaches = (lbs: number): boolean => (below ? lbs <= valueLbs : lbs >= valueLbs);
  const first = (pick: (p: ProjectionPoint) => number): string | null =>
    projection.points.find((p) => reaches(pick(p)))?.on ?? null;
  const centreOn = first((p) => p.centreLbs);
  if (centreOn === null) return null;
  const earliestOn = first((p) => (below ? p.lowLbs : p.highLbs))!;
  const latestOn = first((p) => (below ? p.highLbs : p.lowLbs));
  return { earliestOn, centreOn, latestOn };
}
