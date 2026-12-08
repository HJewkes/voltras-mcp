// VW-1090: how far the weight projection's rule has missed for this lifter before.
//
// The rule (see `weight-projection.ts`) starts at the 7-day trend on a day and leans at half
// the 8-week rate on that day. Run from every earlier day that had a trend, it gives a centre
// 1 to 28 days on; the miss is how far the real trend that day sat from it. The band is a
// share of those misses, so it is as wide as this lifter's history says it has to be.
//
// Nothing here looks past the day it is given as `anchor`: a window counts only when its last
// day, and the trend it is checked against, are on or before it.
//
// PURE. No store, no clock. Days are LOCAL calendar days ('YYYY-MM-DD').

import { addDays } from '../plan/block-calendar.js';

/** The span the centre's rate is read over. */
export const CENTRE_RATE_DAYS = 56;

/** The share of that rate the centre leans at. */
export const CENTRE_RATE_SHARE = 0.5;

/** The first days of a phase, through which the centre is held flat. */
export const PHASE_FLAT_DAYS = 28;

/** How far either side of the exact day a rate or a check may take its trend. */
const SLACK_DAYS = 1;

/** More days than this between two counted readings and no rate is read across them. */
const MAX_DAYS_WITHOUT_READING = 14;

/** The trend's own window: a rate's earlier trend reads readings this far back. */
const TREND_WINDOW_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

/** The trend on each day it exists, and the days with a counted reading. */
export interface TrendSeries {
  trendOn: ReadonlyMap<string, number>;
  countedDays: readonly string[];
}

/** A day the rule could have started from: its trend and the centre's slope then. */
export interface ProjectionOrigin {
  on: string;
  trendLbs: number;
  slopePerWeekLbs: number;
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
}

function hasGap(countedDays: readonly string[], from: string, to: string): boolean {
  const inSpan = countedDays.filter((day) => day >= from && day <= to);
  return inSpan.some(
    (day, i) => i > 0 && daysBetween(inSpan[i - 1], day) > MAX_DAYS_WITHOUT_READING,
  );
}

/**
 * The trend on `target`, or a day either side, exact day first, never on or after `before`
 * and never before `notBefore`.
 */
function trendNear(
  trendOn: ReadonlyMap<string, number>,
  target: string,
  before: string,
  notBefore = '',
): { on: string; lbs: number } | null {
  for (const offset of [0, -SLACK_DAYS, SLACK_DAYS]) {
    const on = addDays(target, offset);
    const lbs = on < before && on >= notBefore ? trendOn.get(on) : undefined;
    if (lbs !== undefined) return { on, lbs };
  }
  return null;
}

/**
 * The trend's rate in pounds a week over the `days` ending `on`, read the way the page reads
 * its 4- and 8-week change, or `null` without one. The earlier trend is never taken before
 * `notBefore`.
 */
export function trendRate(
  series: TrendSeries,
  on: string,
  days: number,
  notBefore = '',
): number | null {
  const now = series.trendOn.get(on);
  const earlier = trendNear(series.trendOn, addDays(on, -days), on, notBefore);
  if (now === undefined || earlier === null) return null;
  const windowStart = addDays(earlier.on, 1 - TREND_WINDOW_DAYS);
  if (hasGap(series.countedDays, windowStart, on)) return null;
  return (now - earlier.lbs) / (daysBetween(earlier.on, on) / 7);
}

/** The centre's slope from `on`: half the 8-week rate, or flat without one. */
export function centreSlope(series: TrendSeries, on: string): number {
  const rate = trendRate(series, on, CENTRE_RATE_DAYS);
  return rate === null ? 0 : rate * CENTRE_RATE_SHARE;
}

/**
 * The centre's slope from `on` inside a phase begun on `phaseStartOn`. For its first 4 weeks
 * the centre is flat: the rate before the phase says nothing about the phase, and the first
 * weeks' own rate is mostly water. From day 28 it is half the rate over the last 8 weeks or
 * since the phase began, whichever is shorter, never reaching back before the phase.
 */
export function phaseCentreSlope(series: TrendSeries, on: string, phaseStartOn: string): number {
  const daysIn = daysBetween(phaseStartOn, on);
  if (daysIn < PHASE_FLAT_DAYS) return 0;
  const rate = trendRate(series, on, Math.min(CENTRE_RATE_DAYS, daysIn), phaseStartOn);
  return rate === null ? 0 : rate * CENTRE_RATE_SHARE;
}

/** Every day on or before `anchor` with a trend, as a place the rule could have started. */
export function projectionOrigins(series: TrendSeries, anchor: string): ProjectionOrigin[] {
  return [...series.trendOn]
    .filter(([on]) => on <= anchor)
    .map(([on, trendLbs]) => ({ on, trendLbs, slopePerWeekLbs: centreSlope(series, on) }));
}

/**
 * How far the rule missed `days` ahead, from each origin whose check day is on or before
 * `anchor`: one miss in pounds per window, never negative.
 */
export function pastMisses(
  series: TrendSeries,
  origins: readonly ProjectionOrigin[],
  days: number,
  anchor: string,
): number[] {
  const misses: number[] = [];
  for (const origin of origins) {
    const actual = trendNear(series.trendOn, addDays(origin.on, days), addDays(anchor, 1));
    if (actual === null) continue;
    const centre = origin.trendLbs + origin.slopePerWeekLbs * (days / 7);
    misses.push(Math.abs(actual.lbs - centre));
  }
  return misses;
}

/** The nearest-rank `share` percentile of `values`, or `null` for none. */
export function nearestRank(values: readonly number[], share: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(share * sorted.length) - 1)];
}
