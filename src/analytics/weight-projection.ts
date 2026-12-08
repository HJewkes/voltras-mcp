// VW-1010, VW-1090: where the 7-day trend weight may go over the next 4 weeks, and how sure
// this lifter's own history says that can be. The `#/weight` chart draws the centre as a
// dashed line inside the band.
//
// THE CENTRE. The trend today plus half the 8-week rate times the weeks ahead, or flat with
// no 8-week rate. Half, because rates in a weight history mostly do not hold: a replay over
// real daily scale data missed least with half the 8-week rate among the leaning rules, and
// the full 4-week rate missed most. No target or planned rate bends it.
//
// A PHASE. For the first 4 weeks of a declared phase the centre is flat: neither the rate
// before it nor the early weeks' water-heavy rate says where the phase goes. From day 28
// the rate is read over 8 weeks or since the phase began, whichever is shorter.
//
// THE BAND. Its half-width `d` days out is the 80th percentile of how far the same rule
// missed `d` days out from every earlier day with a trend (`projection-misses.ts`). It reads
// only windows that ended by the last whole week, so it changes once a week, not every
// morning, and never sees a day it is drawn over. With fewer than 60 past 4-week windows
// there is nothing to learn from: no band, and no centre either.
//
// THE HORIZON is 4 weeks. Past that, the band the history allows says nothing useful.
//
// PURE. No store, no clock. Days are LOCAL calendar days ('YYYY-MM-DD').

import { addDays, mondayOf } from '../plan/block-calendar.js';
import {
  centreSlope,
  nearestRank,
  phaseCentreSlope,
  pastMisses,
  projectionOrigins,
  type TrendSeries,
} from './projection-misses.js';

/** How far ahead the projection runs. */
export const PROJECTION_HORIZON_DAYS = 28;

/** The share of past misses the band holds. */
export const PROJECTION_BAND_SHARE = 0.8;

/** Past 4-week windows needed before a projection is drawn. */
export const PROJECTION_MIN_WINDOWS = 60;

export interface DayValue {
  on: string;
  lbs: number;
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
  /** The centre's slope: half the 8-week rate, or 0 without one. */
  ratePerWeekLbs: number;
  /** The last day a window feeding the band could end on. */
  bandThroughOn: string;
  /** Past 4-week windows behind the band. */
  windowCount: number;
  /** One point a day, today first. */
  points: ProjectionPoint[];
}

export interface WeightProjectionInput {
  today: string;
  /** The trend on each day it exists, oldest first. */
  trends: readonly DayValue[];
  /** The days with a counted reading, oldest first. */
  countedDays: readonly string[];
  /** The day the open declared phase began, if there is one. */
  phaseStartOn?: string | undefined;
}

/** Where a projection meets a weight, as a span of days inside the horizon. */
export interface ProjectedCrossing {
  /** The first day the near band edge reaches the value. */
  earliestOn: string;
  /** The first day the centre reaches it. */
  centreOn: string;
  /** The first day the far band edge reaches it. */
  latestOn: string;
}

/** The last day of the last whole local week before `today`. */
export function bandThroughOn(today: string): string {
  return addDays(mondayOf(today), -1);
}

/** The band's half-width each day from 0 to the horizon, or `null` below the window floor. */
function bandHalfWidths(series: TrendSeries, today: string) {
  const through = bandThroughOn(today);
  const origins = projectionOrigins(series, through);
  const windowCount = pastMisses(series, origins, PROJECTION_HORIZON_DAYS, through).length;
  if (windowCount < PROJECTION_MIN_WINDOWS) return null;
  const halfWidths = [0];
  for (let day = 1; day <= PROJECTION_HORIZON_DAYS; day++) {
    const misses = pastMisses(series, origins, day, through);
    halfWidths.push(nearestRank(misses, PROJECTION_BAND_SHARE) ?? 0);
  }
  return { through, windowCount, halfWidths };
}

/** The projection from today to the horizon, or `null` without a trend today or enough past. */
export function weightProjection(input: WeightProjectionInput): WeightProjection | null {
  const series: TrendSeries = {
    trendOn: new Map(input.trends.map((t) => [t.on, t.lbs])),
    countedDays: input.countedDays,
  };
  const trendLbs = series.trendOn.get(input.today);
  if (trendLbs === undefined) return null;
  const band = bandHalfWidths(series, input.today);
  if (band === null) return null;
  const rate =
    input.phaseStartOn === undefined
      ? centreSlope(series, input.today)
      : phaseCentreSlope(series, input.today, input.phaseStartOn);
  const points = band.halfWidths.map((half, day) => {
    const centreLbs = trendLbs + rate * (day / 7);
    return {
      on: addDays(input.today, day),
      centreLbs,
      lowLbs: centreLbs - half,
      highLbs: centreLbs + half,
    };
  });
  return {
    fromOn: input.today,
    horizonOn: addDays(input.today, PROJECTION_HORIZON_DAYS),
    ratePerWeekLbs: rate,
    bandThroughOn: band.through,
    windowCount: band.windowCount,
    points,
  };
}

/**
 * The days the projection meets `valueLbs`, or `null` unless the band's far edge reaches it
 * within the horizon (the centre and the near edge then have too). A flat centre, one moving
 * away, or a far edge that gets there only later all give no date. Which edge is "near" follows the side the value is on.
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
  const latestOn = first((p) => (below ? p.highLbs : p.lowLbs));
  if (latestOn === null) return null;
  const centreOn = first((p) => p.centreLbs)!;
  const earliestOn = first((p) => (below ? p.lowLbs : p.highLbs))!;
  return { earliestOn, centreOn, latestOn };
}
