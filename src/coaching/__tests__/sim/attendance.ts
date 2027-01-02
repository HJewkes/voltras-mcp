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

/** One draw per planned day. A week away plans none, so the caller asks {@link onBreak} first. */
export const turnsUp = (pattern: AttendancePattern, random: Random): boolean =>
  random() >= pattern.missRate;
