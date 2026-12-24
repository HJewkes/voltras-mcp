// VW-1010 (M1): the lifter's own weight milestones, judged against the counted
// readings (`daily-weight.ts`). Three rules, one per kind:
//
// - `trend_at_or_below`: the 7-day trend on some day is at or below the value.
//   "Back to" a weight describes where the lifter is, not one morning.
// - `reading_below`: one counted reading is strictly under the value.
// - `held_below`: every counted reading in a window is strictly under the value,
//   with at least a minimum number of readings in it, so a month without
//   weigh-ins cannot pass.
//
// Only readings on or after the milestone's start date count, and a reached date
// is the first day the rule held: a later rise never takes it back. The current
// state is reported beside it.
//
// PURE. No store, no clock: `today` is an input. Days are LOCAL calendar days.
// The values are the lifter's, so none lives here.

import { addDays } from '../plan/block-calendar.js';
import type { WeightMilestoneKind } from '../store/body-metric-source.js';
import {
  dailyWeights,
  TREND_WEIGHT_MIN_READINGS,
  TREND_WEIGHT_WINDOW_DAYS,
  type SourcedWeightReading,
} from './daily-weight.js';
import { localDate } from './training-days.js';

/**
 * The window and floor a `held_below` milestone uses when the lifter names none. ENGINEERING
 * DEFAULT, ours: four weeks, and 16 readings, which most four-week stretches of daily
 * weigh-ins reach and a month of sparse ones does not.
 */
export const HELD_BELOW_DEFAULT_WINDOW_DAYS = 28;
export const HELD_BELOW_DEFAULT_MIN_READINGS = 16;

export interface WeightMilestone {
  kind: WeightMilestoneKind;
  valueLbs: number;
  /** The first local day ('YYYY-MM-DD') whose readings count. */
  startsOn: string;
  /** `held_below` only. */
  windowDays?: number;
  /** `held_below` only. */
  minReadings?: number;
}

/** Where a milestone stands today. Only the fields of its own kind are present. */
export interface WeightMilestoneCurrent {
  /** `trend_at_or_below`: today's trend, or `null` with fewer than 3 readings in the week. */
  trendLbs?: number | null;
  /** `reading_below`: the latest counted reading since the start. */
  latestReading?: { on: string; lbs: number } | null;
  /** `held_below`: the readings in the window ending today, and the highest of them. */
  window?: { readingCount: number; highestLbs: number | null };
}

export interface WeightMilestoneState {
  /** The first local day the rule held, kept even if the weight rose after it. */
  reachedOn: string | null;
  current: WeightMilestoneCurrent;
}

/** One counted reading a day since the start, keyed by local day. */
type DayWeights = ReadonlyMap<string, number>;

function countedSince(
  readings: readonly SourcedWeightReading[],
  startsOn: string,
  today: string,
): DayWeights {
  const byDay = new Map<string, number>();
  for (const reading of dailyWeights(readings)) {
    const day = localDate(reading.measuredAt);
    if (day >= startsOn && day <= today) byDay.set(day, reading.bodyweightLbs);
  }
  return byDay;
}

/** The counted readings of the `days` local days ending `day`. */
function windowValues(byDay: DayWeights, day: string, days: number): number[] {
  const values: number[] = [];
  for (let back = 0; back < days; back++) {
    const lbs = byDay.get(addDays(day, -back));
    if (lbs !== undefined) values.push(lbs);
  }
  return values;
}

function trendOn(byDay: DayWeights, day: string): number | null {
  const values = windowValues(byDay, day, TREND_WEIGHT_WINDOW_DAYS);
  if (values.length < TREND_WEIGHT_MIN_READINGS) return null;
  return values.reduce((sum, lbs) => sum + lbs, 0) / values.length;
}

function firstDay(from: string, today: string, holds: (day: string) => boolean): string | null {
  for (let day = from; day <= today; day = addDays(day, 1)) {
    if (holds(day)) return day;
  }
  return null;
}

function trendState(milestone: WeightMilestone, byDay: DayWeights, today: string) {
  const reachedOn = firstDay(milestone.startsOn, today, (day) => {
    const trend = trendOn(byDay, day);
    return trend !== null && trend <= milestone.valueLbs;
  });
  return { reachedOn, current: { trendLbs: trendOn(byDay, today) } };
}

function readingState(milestone: WeightMilestone, byDay: DayWeights): WeightMilestoneState {
  const days = [...byDay.keys()].sort();
  const reachedOn = days.find((day) => byDay.get(day)! < milestone.valueLbs) ?? null;
  const latest = days.at(-1);
  const latestReading = latest === undefined ? null : { on: latest, lbs: byDay.get(latest)! };
  return { reachedOn, current: { latestReading } };
}

function heldState(milestone: WeightMilestone, byDay: DayWeights, today: string) {
  const windowDays = milestone.windowDays ?? HELD_BELOW_DEFAULT_WINDOW_DAYS;
  const minReadings = milestone.minReadings ?? HELD_BELOW_DEFAULT_MIN_READINGS;
  const held = (day: string): boolean => {
    const values = windowValues(byDay, day, windowDays);
    return values.length >= minReadings && values.every((lbs) => lbs < milestone.valueLbs);
  };
  const reachedOn = firstDay(addDays(milestone.startsOn, windowDays - 1), today, held);
  const recent = windowValues(byDay, today, windowDays);
  const highestLbs = recent.length === 0 ? null : Math.max(...recent);
  return { reachedOn, current: { window: { readingCount: recent.length, highestLbs } } };
}

/** Judge one milestone against the stored readings, as of the local day `today`. */
export function weightMilestoneState(
  milestone: WeightMilestone,
  readings: readonly SourcedWeightReading[],
  today: string,
): WeightMilestoneState {
  const byDay = countedSince(readings, milestone.startsOn, today);
  switch (milestone.kind) {
    case 'trend_at_or_below':
      return trendState(milestone, byDay, today);
    case 'reading_below':
      return readingState(milestone, byDay);
    case 'held_below':
      return heldState(milestone, byDay, today);
  }
}
