/**
 * The series the `#/weight` charts draw (VW-1010): one counted reading a day, the 7-day trend
 * broken at gaps, the days settling after a break, the change each week, the days of a held
 * milestone's window, the waist and body-fat readings, and the readings that never count:
 * a clinic scale's, and those with a month-only date (VW-1101).
 *
 * Nothing is filled in. A day without a reading has no dot, a day without 3 readings in its
 * week has no trend, and more than 14 days between two trend values ends one line and starts
 * another, so nothing is drawn inside a gap.
 *
 * PURE. Days are LOCAL calendar days ('YYYY-MM-DD').
 */
import { BODY_FAT_SOURCE_TIERS, type BodyFatSource } from '../../analytics/body-fat-sources.js';
import {
  dailyWeights,
  TREND_WEIGHT_MIN_READINGS,
  TREND_WEIGHT_WINDOW_DAYS,
  type SourcedWeightReading,
} from '../../analytics/daily-weight.js';
import { localDate } from '../../analytics/training-days.js';
import type { DayValue } from '../../analytics/weight-projection.js';
import { addDays } from '../../plan/block-calendar.js';

/** A stored reading as these series need it: a weight, and a waist or body fat if taken. */
export interface BodyRow extends SourcedWeightReading {
  waistIn?: number;
  bodyFatPct?: number;
  bodyFatSource?: BodyFatSource;
}

/** More days than this between two clinic readings and their line breaks: a missed week and a day. */
export const CLINIC_LINE_MAX_GAP_DAYS = 16;

/** More days than this between two trend values and the line breaks. */
export const TREND_LINE_MAX_GAP_DAYS = 14;

/** Weeks the change-each-week chart covers. */
export const WEEKLY_CHANGE_WEEKS = 12;

const DAY_MS = 24 * 60 * 60 * 1000;

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
}

/** The counted reading of each local day up to `today`, oldest first. */
export function countedReadings(
  readings: readonly SourcedWeightReading[],
  today: string,
): DayValue[] {
  return dailyWeights(readings)
    .map((r) => ({ on: localDate(r.measuredAt), lbs: r.bodyweightLbs }))
    .filter((r) => r.on <= today);
}

/** The 7-day trend on every day it exists, from the first reading to `today`. */
export function dailyTrends(counted: readonly DayValue[], today: string): DayValue[] {
  if (counted.length === 0) return [];
  const byDay = new Map(counted.map((r) => [r.on, r.lbs]));
  const trends: DayValue[] = [];
  for (let day = counted[0].on; day <= today; day = addDays(day, 1)) {
    const week: number[] = [];
    for (let back = 0; back < TREND_WEIGHT_WINDOW_DAYS; back++) {
      const lbs = byDay.get(addDays(day, -back));
      if (lbs !== undefined) week.push(lbs);
    }
    if (week.length >= TREND_WEIGHT_MIN_READINGS) {
      trends.push({ on: day, lbs: week.reduce((sum, lbs) => sum + lbs, 0) / week.length });
    }
  }
  return trends;
}

/** Readings a typical day's spread is read from: the last year's. */
export const DAILY_SPREAD_DAYS = 365;

/** Fewer readings than this beside a trend and no spread is given. */
export const DAILY_SPREAD_MIN_READINGS = 14;

/**
 * How far a typical morning sits from the trend that day: the standard deviation of each
 * counted reading less the trend on its day, over the last year. `null` with too few.
 */
export function dailySpread(
  counted: readonly DayValue[],
  trends: readonly DayValue[],
  today: string,
): number | null {
  const trendOn = new Map(trends.map((t) => [t.on, t.lbs]));
  const from = addDays(today, 1 - DAILY_SPREAD_DAYS);
  const residuals = counted
    .filter((r) => r.on >= from && trendOn.has(r.on))
    .map((r) => r.lbs - trendOn.get(r.on)!);
  if (residuals.length < DAILY_SPREAD_MIN_READINGS) return null;
  const mean = residuals.reduce((sum, v) => sum + v, 0) / residuals.length;
  const variance = residuals.reduce((sum, v) => sum + (v - mean) ** 2, 0) / (residuals.length - 1);
  return Math.sqrt(variance);
}

/** The trend as unbroken lines: a new one starts after more than 14 days without a value. */
export function trendSegments(trends: readonly DayValue[]): DayValue[][] {
  const segments: DayValue[][] = [];
  for (const point of trends) {
    const current = segments.at(-1);
    const last = current?.at(-1);
    if (current === undefined || last === undefined) segments.push([point]);
    else if (daysBetween(last.on, point.on) > TREND_LINE_MAX_GAP_DAYS) segments.push([point]);
    else current.push(point);
  }
  return segments;
}

/** This many days or more between two counted readings, and the readings after need to settle. */
export const SETTLING_GAP_DAYS = 5;

/** How long the projection and the rates are held after the first reading back. */
export const SETTLING_DAYS = 14;

/**
 * The days after a break in weigh-ins while the readings settle: the first reading back
 * often sits well off the trend before the break, and most of that is gone within weeks.
 */
export interface SettlingWindow {
  /** The last counted reading before the break. */
  afterOn: string;
  /** The first counted reading back, the window's first day. */
  fromOn: string;
  /** The window's last day, inclusive. */
  toOn: string;
}

/**
 * The settling window `today` falls in, or `null`: 14 days from the latest first reading
 * back after 5 or more days between counted readings. A later break starts a new window.
 * Only a break in a stretch with a 7-day trend counts: for someone who weighs in once a week,
 * 7 days between readings is the routine, not a break.
 */
export function settlingWindow(
  counted: readonly DayValue[],
  trends: readonly DayValue[],
  today: string,
): SettlingWindow | null {
  const hadTrend = new Set(trends.map((t) => t.on));
  for (let i = counted.length - 1; i > 0; i--) {
    const fromOn = counted[i].on;
    if (fromOn > today) continue;
    if (daysBetween(fromOn, today) >= SETTLING_DAYS) return null;
    const afterOn = counted[i - 1].on;
    if (daysBetween(afterOn, fromOn) >= SETTLING_GAP_DAYS && hadTrend.has(afterOn)) {
      return { afterOn, fromOn, toOn: addDays(fromOn, SETTLING_DAYS - 1) };
    }
  }
  return null;
}

/** One week's change in the trend, or `null` when either end has none. */
export interface WeeklyChange {
  endsOn: string;
  changeLbs: number | null;
}

/** The change in trend over each of the last weeks ending today, oldest first. */
export function weeklyChanges(trends: readonly DayValue[], today: string): WeeklyChange[] {
  const trendOn = new Map(trends.map((t) => [t.on, t.lbs]));
  const weeks: WeeklyChange[] = [];
  for (let k = WEEKLY_CHANGE_WEEKS - 1; k >= 0; k--) {
    const endsOn = addDays(today, -7 * k);
    const end = trendOn.get(endsOn);
    const start = trendOn.get(addDays(endsOn, -7));
    weeks.push({
      endsOn,
      changeLbs: end === undefined || start === undefined ? null : end - start,
    });
  }
  const firstWithValue = weeks.findIndex((w) => w.changeLbs !== null);
  return firstWithValue < 0 ? [] : weeks.slice(firstWithValue);
}

/** One day of a held milestone's window. `none` is a day without a weigh-in: a blank. */
export type HeldDayMark = 'under' | 'at_or_over' | 'none' | 'before_start';

export interface HeldDay {
  on: string;
  mark: HeldDayMark;
}

/** The `windowDays` days ending today, each marked against the value. */
export function heldWindowDays(
  counted: readonly DayValue[],
  rule: { valueLbs: number; startsOn: string; windowDays: number },
  today: string,
): HeldDay[] {
  const byDay = new Map(counted.map((r) => [r.on, r.lbs]));
  const days: HeldDay[] = [];
  for (let back = rule.windowDays - 1; back >= 0; back--) {
    const on = addDays(today, -back);
    const lbs = byDay.get(on);
    let mark: HeldDayMark;
    if (on < rule.startsOn) mark = 'before_start';
    else if (lbs === undefined) mark = 'none';
    else mark = lbs < rule.valueLbs ? 'under' : 'at_or_over';
    days.push({ on, mark });
  }
  return days;
}

export interface WaistReading {
  on: string;
  inches: number;
}

/** Each day's waist reading, the latest that day, oldest first. */
export function waistReadings(rows: readonly BodyRow[], today: string): WaistReading[] {
  const byDay = new Map<string, { at: string; inches: number }>();
  for (const row of rows) {
    if (row.waistIn === undefined) continue;
    const on = localDate(row.measuredAt);
    const held = byDay.get(on);
    if (on <= today && (held === undefined || row.measuredAt > held.at)) {
      byDay.set(on, { at: row.measuredAt, inches: row.waistIn });
    }
  }
  return [...byDay.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([on, { inches }]) => ({ on, inches }));
}

export interface BodyFatPoint {
  on: string;
  pct: number;
  source: BodyFatSource;
  /** The source's error on one reading, in points, or `null` where none is published. */
  errorPctPoints: number | null;
}

/**
 * Body-fat readings as runs: each run holds consecutive readings from one source, so a line
 * may join readings inside a run and never two runs. A reading with no source is `other`.
 */
export function bodyFatRuns(rows: readonly BodyRow[], today: string): BodyFatPoint[][] {
  const points = rows
    .filter((row) => row.bodyFatPct !== undefined && localDate(row.measuredAt) <= today)
    .sort((a, b) => a.measuredAt.localeCompare(b.measuredAt))
    .map((row): BodyFatPoint => {
      const source = row.bodyFatSource ?? 'other';
      return {
        on: localDate(row.measuredAt),
        pct: row.bodyFatPct!,
        source,
        errorPctPoints: BODY_FAT_SOURCE_TIERS[source].absoluteSeePctPoints,
      };
    });
  const runs: BodyFatPoint[][] = [];
  for (const point of points) {
    const run = runs.at(-1);
    if (run !== undefined && run[0].source === point.source) run.push(point);
    else runs.push([point]);
  }
  return runs;
}

export interface ClinicPoint {
  on: string;
  lbs: number;
  /** The date is known only to its month: drawn hollow and never joined. */
  monthOnly: boolean;
}

/**
 * A clinic scale's readings as their own series (VW-1101). A clinic scale reads apart from the
 * home scale, so these never count toward a day: nothing here joins, averages or compares them
 * with a home reading. A run joins clinic readings at most 16 days apart; a month-only reading
 * stands alone, since its place on the line is not known.
 */
export function clinicRuns(rows: readonly BodyRow[], today: string): ClinicPoint[][] {
  const points = rows
    .filter((row) => row.source === 'clinic_scale' && localDate(row.measuredAt) <= today)
    .sort((a, b) => a.measuredAt.localeCompare(b.measuredAt))
    .map((row) => ({
      on: localDate(row.measuredAt),
      lbs: row.bodyweightLbs,
      monthOnly: row.datePrecision === 'month',
    }));
  const runs: ClinicPoint[][] = [];
  for (const point of points) {
    const last = runs.at(-1)?.at(-1);
    const joins =
      last !== undefined &&
      !last.monthOnly &&
      !point.monthOnly &&
      daysBetween(last.on, point.on) <= CLINIC_LINE_MAX_GAP_DAYS;
    if (joins) runs.at(-1)!.push(point);
    else runs.push([point]);
  }
  return runs;
}

/**
 * Home readings whose date is known only to its month (VW-1101). They never count, so no
 * trend or rate reads them; the chart draws each hollow on the day the source wrote.
 */
export function monthOnlyReadings(rows: readonly BodyRow[], today: string): DayValue[] {
  return rows
    .filter((row) => row.datePrecision === 'month' && isHomeScale(row.source))
    .map((row) => ({ on: localDate(row.measuredAt), lbs: row.bodyweightLbs }))
    .filter((point) => point.on <= today)
    .sort((a, b) => a.on.localeCompare(b.on));
}

/** A home scale's reading, however it reached the store. */
function isHomeScale(source: BodyRow['source']): boolean {
  return source !== 'clinic_scale' && source !== 'lab';
}
