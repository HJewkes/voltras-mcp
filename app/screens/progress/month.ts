// One month of the calendar, as whole weeks from Monday.

import { addDays, mondayOf } from '../../../src/ui/planner/dates';
import type { PastWorkoutSummary } from '../../../src/ui/planner/types';

export interface MonthDay {
  readonly on: string;
  readonly isInMonth: boolean;
  readonly isToday: boolean;
  /** Empty: none that day. Two on one day are both kept. */
  readonly workouts: readonly PastWorkoutSummary[];
}

export interface Month {
  /** The first day, `2027-01-01`. */
  readonly first: string;
  readonly days: readonly MonthDay[];
  readonly count: number;
  /** The first day of the month before. `null`: nothing was done that early. */
  readonly before: string | null;
  /** `null`: this is the month of today. */
  readonly after: string | null;
}

const WEEK = 7;
const PAST_ANY_MONTH = 31;

export const firstOfMonth = (day: string): string => `${day.slice(0, 7)}-01`;

/** `workouts` come newest first, as the calendar gives them. */
export function monthOf(
  first: string,
  today: string,
  workouts: readonly PastWorkoutSummary[],
): Month {
  const next = firstOfMonth(addDays(first, PAST_ANY_MONTH));
  const days: MonthDay[] = [];
  for (let on = mondayOf(first); on < next || days.length % WEEK !== 0; on = addDays(on, 1)) {
    const isInMonth = on >= first && on < next;
    const done = isInMonth ? workouts.filter((one) => one.on === on) : [];
    days.push({ on, isInMonth, isToday: on === today, workouts: done });
  }
  const oldest = workouts.at(-1)?.on ?? today;
  return {
    first,
    days,
    count: days.reduce((sum, day) => sum + day.workouts.length, 0),
    before: oldest < first ? firstOfMonth(addDays(first, -1)) : null,
    after: next <= today ? next : null,
  };
}
