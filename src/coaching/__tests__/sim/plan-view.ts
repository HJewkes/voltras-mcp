// One view of a plan for the checks: a draft's weeks and the stored rows read the same.

import { addDays } from '../../../plan/block-calendar.js';
import { COACH_NUMBERS } from '../../numbers.js';
import { COMMITMENT_WEEKDAYS } from '../../../schemas/accountability.js';
import type {
  BlockDraft,
  DraftLift,
  Load,
  PlannedDay,
  PlannedLift,
  PlannedWeek,
  PlannedWeight,
  WeekChange,
  Weekday,
} from '../../types.js';
import { setDown } from './observed.js';

/** A draft as the store would hold it: one row a lift, and no weight where none is known. */
export function plannedWeeks(draft: BlockDraft, startsOn: string): PlannedWeek[] {
  return draft.weeks.map(({ index, easy, days }) => ({
    index,
    easy,
    startsOn: addDays(startsOn, (index - 1) * 7),
    days: days.map(({ weekday, name, lifts }) => {
      const dayId = `${startsOn}/w${index}/${weekday}`;
      const rows = lifts.map((lift, at) => plannedLift(lift, `${dayId}/${at}`));
      return { dayId, weekday, name, lifts: rows };
    }),
  }));
}

function plannedLift({ load, ...lift }: DraftLift, rowId: string): PlannedLift {
  return { ...lift, rowId, weight: weightOf(load) };
}

export function weightOf(load: Load): PlannedWeight | null {
  if (load.kind !== 'known' && load.kind !== 'projected') return null;
  return { lbs: load.lbs, scale: load.scale };
}

/** Changes accepted together, written onto the week they are for. The week passed in stays. */
export function applyChanges(week: PlannedWeek, changes: readonly WeekChange[]): PlannedWeek {
  return { ...week, days: changes.reduce(applyOne, week.days) };
}

function applyOne(days: readonly PlannedDay[], change: WeekChange): readonly PlannedDay[] {
  switch (change.kind) {
    case 'load':
      return editLift(days, change.exerciseId, (lift) => ({
        weight: weightOf(change.to),
        ...shiftReps(change.repsBy ?? 0)(lift),
      }));
    case 'swap':
      return editLift(days, change.from, () => ({
        exerciseId: change.to,
        weight: weightOf(change.load),
      }));
    case 'sets':
      return editLift(days, change.exerciseId, () => ({ sets: change.to }), change.dayId);
    case 'reps':
      return editLift(days, change.exerciseId, shiftReps(change.to - change.from), change.dayId);
    case 'move_day':
      return days.map((day) =>
        day.dayId === change.dayId ? { ...day, weekday: weekdayOf(change.to) } : day,
      );
    case 'drop_day':
      return days.filter((day) => day.dayId !== change.dayId);
    case 'easy':
      return days.map((day) => ({ ...day, lifts: day.lifts.map(easier) }));
  }
}

function editLift(
  days: readonly PlannedDay[],
  exerciseId: string,
  edit: (lift: PlannedLift) => Partial<PlannedLift>,
  dayId?: string,
): PlannedDay[] {
  return days.map((day) => {
    if (dayId !== undefined && day.dayId !== dayId) return day;
    const lifts = day.lifts.map((lift) =>
      lift.exerciseId === exerciseId ? { ...lift, ...edit(lift) } : lift,
    );
    return { ...day, lifts };
  });
}

const shiftReps =
  (by: number) =>
  ({ repsLow, repsHigh }: PlannedLift): Partial<PlannedLift> => ({
    repsLow: repsLow === null ? null : repsLow + by,
    repsHigh: repsHigh === null ? null : repsHigh + by,
  });

const EASY = COACH_NUMBERS.easyWeekShare.value;
const share = (count: number, kept: number): number => Math.max(1, Math.floor(count * kept));

function easier(lift: PlannedLift): PlannedLift {
  const { sets, repsLow, repsHigh, weight } = lift;
  return {
    ...lift,
    sets: share(sets, EASY.sets),
    repsLow: repsLow === null ? null : share(repsLow, EASY.reps),
    repsHigh: repsHigh === null ? null : share(repsHigh, EASY.reps),
    weight:
      weight === null || weight.scale === null
        ? weight
        : { ...weight, lbs: setDown(weight.lbs * EASY.load, weight.scale) },
  };
}

export function weekdayOf(date: string): Weekday {
  const day = COMMITMENT_WEEKDAYS[(new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7];
  if (day === undefined) throw new Error(`not a date: ${date}`);
  return day;
}

/** Days from the week's Monday. */
export const dayOffset = (weekday: Weekday): number => COMMITMENT_WEEKDAYS.indexOf(weekday);
