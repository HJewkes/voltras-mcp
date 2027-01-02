// Which days and lifts an easier stretch covers (VW-1300).
//
// One tired muscle calls for an easy session: that muscle's lifts, on the first day that trains it.
// Two or more call for a half week for the whole body: every lift, on the first half of the week's
// training days. A whole easy week is every lift on every day.

import { COMMITMENT_WEEKDAYS } from '../schemas/accountability.js';
import type { PlannedDay, PlannedWeek, WeekChange } from './types.js';
import { musclesOf } from './week-days.js';

type EasyChange = Extract<WeekChange, { kind: 'easy' }>;
export type EasyOffer = Pick<EasyChange, 'scope' | 'muscles'>;
type DayRow = { readonly dayId: string; readonly row: PlannedDay['lifts'][number] };

const isTired = ({ muscles }: EasyOffer, exerciseId: string): boolean =>
  musclesOf(exerciseId).some((muscle) => muscles.includes(muscle));

/** A day with no weekday comes last. */
const orderOf = ({ weekday }: PlannedDay): number =>
  weekday === null ? COMMITMENT_WEEKDAYS.length : COMMITMENT_WEEKDAYS.indexOf(weekday);

/** The rows that get lighter. */
export function easedRows({ days }: PlannedWeek, easy: EasyOffer): DayRow[] {
  const covers = (exerciseId: string): boolean =>
    easy.scope !== 'session' || isTired(easy, exerciseId);
  const training = days
    .filter(({ lifts }) => lifts.some(({ exerciseId }) => covers(exerciseId)))
    .sort((a, b) => orderOf(a) - orderOf(b));
  const count = { session: 1, half_week: Math.ceil(training.length / 2), week: training.length };
  return training
    .slice(0, count[easy.scope])
    .flatMap(({ dayId, lifts }) =>
      lifts.filter(({ exerciseId }) => covers(exerciseId)).map((row) => ({ dayId, row })),
    );
}

/** The lifts that get no change of their own: the tired muscles' on any day, and every eased one. */
export function liftsHeldByEasy(week: PlannedWeek, easy: EasyOffer): Set<string> {
  const planned = week.days.flatMap(({ lifts }) => lifts.map(({ exerciseId }) => exerciseId));
  return new Set([
    ...planned.filter((exerciseId) => isTired(easy, exerciseId)),
    ...easedRows(week, easy).map(({ row }) => row.exerciseId),
  ]);
}
