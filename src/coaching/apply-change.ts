// What a week's plan is once one offered change is accepted (VW-1300).
//
// Plain data in and out, so the store, the app and a test all write the same week. A dropped day is
// not an edit: its rows stay as they were planned, and the caller records that it was dropped.

import { COMMITMENT_WEEKDAYS } from '../schemas/accountability.js';
import { daysBetween } from '../analytics/re-entry.js';
import type { Tier } from '../profile/tier.js';
import { repsInReserve } from './dose.js';
import { easedRows, type EasyOffer } from './easy-days.js';
import { COACH_NUMBERS } from './numbers.js';
import { setDown } from './starting-load.js';
import type {
  PlannedDay,
  PlannedLift,
  PlannedWeek,
  StartingLoad,
  WeekChange,
  Weekday,
} from './types.js';
import type { ChangeOf } from './week-context.js';

export interface ApplyContext {
  readonly tier: Tier;
  /** An easier stretch this week has already had. A lift swapped in later gets lighter too. */
  readonly alreadyEasy?: EasyOffer | null;
}

export function applyChange(
  week: PlannedWeek,
  change: WeekChange,
  { tier, alreadyEasy = null }: ApplyContext,
): PlannedWeek {
  switch (change.kind) {
    case 'load':
      return editLifts(week, (row) =>
        row.exerciseId === change.exerciseId
          ? { ...withReps(row, change.repsBy ?? 0), ...opening(change.to) }
          : row,
      );
    case 'swap':
      return swapLift(week, change, alreadyEasy);
    case 'reps':
    case 'sets':
      return editCount(week, change);
    case 'easy':
      return ease(week, change, tier);
    case 'move_day':
      return {
        ...week,
        days: week.days.map((day) =>
          day.dayId === change.dayId ? { ...day, weekday: weekdayOn(week, change.to) } : day,
        ),
      };
    case 'drop_day':
      return week;
  }
}

type Edit = (row: PlannedLift, day: PlannedDay) => PlannedLift;

const editLifts = (week: PlannedWeek, edit: Edit): PlannedWeek => ({
  ...week,
  days: week.days.map((day) => ({ ...day, lifts: day.lifts.map((row) => edit(row, day)) })),
});

const withReps = (row: PlannedLift, by: number): PlannedLift => ({
  ...row,
  repsLow: row.repsLow === null ? null : row.repsLow + by,
  repsHigh: row.repsHigh === null ? null : row.repsHigh + by,
});

/** A lift whose weight is still to be found has none in the plan, only an effort to stop at. */
function opening(load: StartingLoad): Partial<PlannedLift> {
  if (load.kind === 'known') return { weight: { lbs: load.lbs, scale: load.scale } };
  return load.kind === 'find_it' ? { weight: null, rir: load.topSetRir } : { weight: null };
}

function swapLift(
  week: PlannedWeek,
  { from, to, load }: ChangeOf<'swap'>,
  easy: EasyOffer | null,
): PlannedWeek {
  const eased = new Set(easy === null ? [] : easedRows(week, easy).map(({ row }) => row.rowId));
  return editLifts(week, (row) => {
    if (row.exerciseId !== from) return row;
    const next = { ...row, exerciseId: to, ...opening(load) };
    return eased.has(row.rowId) ? { ...next, weight: lighter(next.weight) } : next;
  });
}

/** One row only: the day may hold the lift twice, and the offer was made on one of them. */
function editCount(week: PlannedWeek, change: ChangeOf<'reps' | 'sets'>): PlannedWeek {
  const countOf = (row: PlannedLift): number | null =>
    change.kind === 'sets' ? row.sets : (row.repsHigh ?? row.repsLow);
  const offered = week.days
    .find(({ dayId }) => dayId === change.dayId)
    ?.lifts.find((row) => row.exerciseId === change.exerciseId && countOf(row) === change.from);
  return editLifts(week, (row) => {
    if (row.rowId !== offered?.rowId) return row;
    return change.kind === 'sets'
      ? { ...row, sets: change.to }
      : withReps(row, change.to - change.from);
  });
}

function weekdayOn({ startsOn }: PlannedWeek, date: string): Weekday {
  const weekday = COMMITMENT_WEEKDAYS[daysBetween(startsOn, date)];
  if (weekday === undefined) throw new Error(`${date} is not in the week of ${startsOn}`);
  return weekday;
}

// --- easier days ---

function ease(week: PlannedWeek, change: ChangeOf<'easy'>, tier: Tier): PlannedWeek {
  const eased = new Set(easedRows(week, change).map(({ row }) => row.rowId));
  return editLifts(week, (row) => (eased.has(row.rowId) ? easier(row, tier) : row));
}

const share = (count: number, kept: number): number => Math.max(1, Math.floor(count * kept));

/** A weight that never said what it counts stays as it is: half of it could be a wrong load. */
function lighter(weight: PlannedLift['weight']): PlannedLift['weight'] {
  const scale = weight?.scale ?? null;
  if (weight === null || scale === null) return weight;
  const half = setDown(weight.lbs * COACH_NUMBERS.easyWeekShare.value.load, scale);
  return { lbs: Math.min(weight.lbs, half), scale };
}

function easier(row: PlannedLift, tier: Tier): PlannedLift {
  const { sets, reps } = COACH_NUMBERS.easyWeekShare.value;
  const { repsLow, repsHigh } = row;
  return {
    ...row,
    sets: share(row.sets, sets),
    repsLow: repsLow === null ? null : share(repsLow, reps),
    repsHigh: repsHigh === null ? null : share(repsHigh, reps),
    rir: repsInReserve(tier, 1, 2) ?? row.rir,
    weight: lighter(row.weight),
  };
}
