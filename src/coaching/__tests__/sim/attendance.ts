// Which planned days a made-up lifter turns up for. Separate from the body, so a missed day is a
// fact about the calendar and never looks like a failed set.

import type { Random } from './random.js';

export interface AttendancePattern {
  /** Chance that any one planned day is missed. */
  readonly missRate: number;
  /** Whole weeks away, counted from 0 at the start of the year. */
  readonly breaks: readonly { readonly fromWeek: number; readonly weeks: number }[];
}

export function onBreak(pattern: AttendancePattern, week: number): boolean {
  return pattern.breaks.some(({ fromWeek, weeks }) => week >= fromWeek && week < fromWeek + weeks);
}

/** One draw per planned day, whatever the answer, so the stream stays in step. */
export function turnsUp(pattern: AttendancePattern, week: number, random: Random): boolean {
  const missed = random() < pattern.missRate;
  return !missed && !onBreak(pattern, week);
}
