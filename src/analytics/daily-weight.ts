// VW-1009 (D1b): one counted bodyweight reading per local day. Every row stays in
// the store; this module decides which one a trend, rate or goal start reads.
// Without it a scale reading and a hand-logged copy of it on the same morning
// count twice.
//
// PURE. No store, no clock: `nowIso` is an input. Days are the lifter's LOCAL
// calendar days (`localDate`), so a 23:30 weigh-in stays on the day it was taken.

import type { BodyMetricDatePrecision, BodyMetricSource } from '../store/body-metric-source.js';
import { localDate } from './training-days.js';

/**
 * A stored reading as this module needs it. An absent `source` is a hand-logged one, and an
 * absent `datePrecision` an exact day.
 */
export interface SourcedWeightReading {
  measuredAt: string;
  bodyweightLbs: number;
  source?: BodyMetricSource;
  datePrecision?: BodyMetricDatePrecision;
}

/**
 * Which source wins a day, best first. A `lab` or `clinic_scale` weight is absent on
 * purpose: each comes from a different scale under different conditions, so it never
 * counts, and no trend, rate, projection or milestone reads it. The page draws clinic
 * readings as their own series (VW-1101). A `personal_log` weight is the lifter's own
 * written copy of a home reading, so it counts below a hand entry made through the server.
 */
const COUNTED_SOURCE_RANK: readonly BodyMetricSource[] = [
  'scale_export',
  'manual',
  'personal_log',
  'checkin_report',
];

/**
 * The trend weight's window and floor. ENGINEERING DEFAULT, ours not RP's: the same
 * 7 days and 3 readings `bodyweight-trend.ts` smooths over, stated here for the plain
 * mean a goal start and `profile.get_body_metrics` report.
 */
export const TREND_WEIGHT_WINDOW_DAYS = 7;
export const TREND_WEIGHT_MIN_READINGS = 3;

const DAY_MS = 24 * 60 * 60 * 1000;

/** -1 for a reading that never counts: one from an uncounted source, or one without a day. */
function rankOf(reading: SourcedWeightReading): number {
  if (reading.datePrecision === 'month') return -1;
  return COUNTED_SOURCE_RANK.indexOf(reading.source ?? 'manual');
}

function beats(candidate: SourcedWeightReading, incumbent: SourcedWeightReading): boolean {
  const byRank = rankOf(candidate) - rankOf(incumbent);
  if (byRank !== 0) return byRank < 0;
  return Date.parse(candidate.measuredAt) < Date.parse(incumbent.measuredAt);
}

/**
 * The counted reading of each local day, oldest first: the best source that day, and
 * within it the earliest reading. Lab and clinic weights never count, nor does a reading
 * whose date is known only to its month: its day is not known.
 */
export function dailyWeights<T extends SourcedWeightReading>(rows: readonly T[]): T[] {
  const byDay = new Map<string, T>();
  for (const row of rows) {
    if (rankOf(row) < 0) continue;
    const day = localDate(row.measuredAt);
    const incumbent = byDay.get(day);
    if (incumbent === undefined || beats(row, incumbent)) byDay.set(day, row);
  }
  return [...byDay.values()].sort((a, b) => Date.parse(a.measuredAt) - Date.parse(b.measuredAt));
}

export interface TrendWeight {
  lbs: number;
  readingCount: number;
}

/**
 * The plain mean of the counted readings in the 7 days ending `nowIso`, or `null` with
 * fewer than 3. A caller reading the store asks for `TREND_WEIGHT_WINDOW_DAYS + 1` days,
 * so the day at the window's edge is whole when its counted reading is picked.
 */
export function trendWeight(
  rows: readonly SourcedWeightReading[],
  nowIso: string,
): TrendWeight | null {
  const now = Date.parse(nowIso);
  const from = now - TREND_WEIGHT_WINDOW_DAYS * DAY_MS;
  const inWindow = dailyWeights(rows).filter((reading) => {
    const at = Date.parse(reading.measuredAt);
    return at >= from && at <= now;
  });
  if (inWindow.length < TREND_WEIGHT_MIN_READINGS) return null;
  const total = inWindow.reduce((sum, reading) => sum + reading.bodyweightLbs, 0);
  return { lbs: total / inWindow.length, readingCount: inWindow.length };
}
