// What becomes of a planned day nobody trained (VW-1300): an offer to move it to a free day later in
// the same week, or to drop it. Two days are never put on one date, a dropped day's sets are not
// added anywhere else, and the week keeps its day off.
//
// A day counts as missed only when its date has passed and no workout was started for it. A workout
// that was started and stopped early is not a missed day, and a missed day is not one where every
// set failed: it says nothing about the loads, so nothing here touches them.

import { attributionOfExercise } from '../exercises/seed-attribution.js';
import { targetMuscles } from '../exercises/muscle-attribution.js';
import type { TitanMuscleGroup } from '../exercises/muscle-map.js';
import { addDays } from '../plan/block-calendar.js';
import {
  lintSameMuscleHighVolumeConsecutiveDays,
  lintWeekWithoutOffDay,
  type PlanWarning,
} from '../plan/lint-plan.js';
import { lintMuscleFrequency } from '../plan/muscle-frequency.js';
import { COMMITMENT_WEEKDAYS } from '../schemas/accountability.js';
import { COACH_NUMBERS } from './numbers.js';
import type {
  DoneDay,
  PlannedDay,
  PlannedWeek,
  Reason,
  Unknown,
  WeekChange,
  WeekInput,
  WeekProposal,
  Weekday,
} from './types.js';

/** What choosing a day reads. */
export type DayInput = Pick<WeekInput, 'plan' | 'done' | 'today' | 'tier' | 'tierConfidence'> & {
  readonly lifts: readonly {
    readonly exerciseId: string;
    readonly sessions: readonly { readonly on: string; readonly sets: readonly unknown[] }[];
  }[];
};

const DAYS_IN_WEEK = COMMITMENT_WEEKDAYS.length;

/** The sets a skipped day takes out of the week. A lift with two target muscles counts for both. */
export interface SkipCost {
  readonly sets: number;
  readonly byMuscle: ReadonlyMap<TitanMuscleGroup, number>;
}

export function skipCost(day: PlannedDay): SkipCost {
  const byMuscle = new Map<TitanMuscleGroup, number>();
  for (const { exerciseId, sets } of day.lifts) {
    for (const muscle of musclesOf(exerciseId)) {
      byMuscle.set(muscle, (byMuscle.get(muscle) ?? 0) + sets);
    }
  }
  return { sets: day.lifts.reduce((sum, { sets }) => sum + sets, 0), byMuscle };
}

/** The week's days that were planned to be trained before `today` and never started. */
export function missedDays(
  week: PlannedWeek,
  done: readonly DoneDay[],
  today: string,
): PlannedDay[] {
  const weekIsOver = today >= addDays(week.startsOn, DAYS_IN_WEEK);
  return pendingDays(week, done).filter((day) => {
    const on = dateOf(week, day);
    return on === null ? weekIsOver : on < today;
  });
}

/**
 * The day changes for the week after `input.finished`, which is the one being trained when `today`
 * falls inside it. Before that week starts, no day of it can have been missed.
 */
export function proposeDayChanges(input: WeekInput): WeekProposal {
  const week = input.plan.find(({ index }) => index === input.finished + 1);
  const missed = week === undefined ? [] : missedDays(week, input.done, input.today);
  if (week === undefined || missed.length === 0) return { changes: [], kept: [], unknowns: [] };
  if (isWholeWeekMissed(input, week, missed)) {
    return { changes: [], kept: [WHOLE_WEEK_MISSED], unknowns: [] };
  }
  const open = missed.filter((day) => !wasDeclined(input, week, day));
  return {
    changes: dayChanges(input, week, open),
    kept: [LOADS_STAY],
    unknowns: open.flatMap(unknownLifts),
  };
}

// --- reading the week ---

const isTraining = (day: PlannedDay): boolean => day.lifts.length > 0;

function pendingDays(week: PlannedWeek, done: readonly DoneDay[]): PlannedDay[] {
  const started = new Set(done.map(({ dayId }) => dayId));
  return week.days.filter((day) => isTraining(day) && !started.has(day.dayId));
}

const dateOf = ({ startsOn }: PlannedWeek, { weekday }: PlannedDay): string | null =>
  weekday === null ? null : addDays(startsOn, COMMITMENT_WEEKDAYS.indexOf(weekday));

const datesOf = ({ startsOn }: PlannedWeek): string[] =>
  COMMITMENT_WEEKDAYS.map((_weekday, at) => addDays(startsOn, at));

const weekdayIn = (week: PlannedWeek, date: string): Weekday =>
  COMMITMENT_WEEKDAYS[datesOf(week).indexOf(date)];

/** A week nobody trained is a question for `plan.week.skip`, once no day of it is left to use. */
const isWholeWeekMissed = (
  { today }: WeekInput,
  week: PlannedWeek,
  missed: readonly PlannedDay[],
): boolean =>
  today >= addDays(week.startsOn, DAYS_IN_WEEK) &&
  missed.length === week.days.filter(isTraining).length;

/** The muscles a lift's sets count toward. None for a lift the catalog does not know. */
export const musclesOf = (exerciseId: string): TitanMuscleGroup[] =>
  targetMuscles(attributionOfExercise({ id: exerciseId, muscleGroups: [] }));

const musclesOfDay = (day: PlannedDay): TitanMuscleGroup[] =>
  day.lifts.flatMap(({ exerciseId }) => musclesOf(exerciseId));

/** What a date trains: what was lifted on it, and what is still planned for it. */
function musclesOn({ plan, done, lifts, today }: DayInput, date: string): Set<TitanMuscleGroup> {
  const lifted = lifts
    .filter(({ sessions }) => sessions.some(({ on, sets }) => on === date && sets.length > 0))
    .flatMap(({ exerciseId }) => musclesOf(exerciseId));
  if (date < today) return new Set(lifted);
  const planned = plan.flatMap((week) =>
    pendingDays(week, done).filter((day) => dateOf(week, day) === date),
  );
  return new Set([...lifted, ...planned.flatMap(musclesOfDay)]);
}

// --- where a day can go ---

type DayChange = Extract<WeekChange, { kind: 'move_day' | 'drop_day' }>;
type WhyDropped = 'no_free_day' | 'keeps_day_off' | 'breaks_plan_checks';

/** One missed day at a time, each seeing where the ones before it went. */
function dayChanges(
  input: WeekInput,
  week: PlannedWeek,
  missed: readonly PlannedDay[],
): DayChange[] {
  let current = week;
  return missed.map((day) => {
    const place = placeFor(input, current, day);
    if (typeof place === 'string') return dropDay(week, day, place);
    current = withDayOn(current, day, place.on);
    return moveDay(week, day, place);
  });
}

export interface Place {
  readonly on: string;
  /** Days next to it that train some of the same muscles. Empty: none do. */
  readonly beside: readonly Beside[];
}

export interface Beside {
  readonly date: string;
  readonly muscles: readonly TitanMuscleGroup[];
}

/** Every day left in the week that a missed day could go to, the best first. Empty: none. */
export function freePlacesFor(input: DayInput, week: PlannedWeek, day: PlannedDay): Place[] {
  const places = placesFor(input, week, day);
  if (typeof places === 'string') return [];
  return [...places].sort((a, b) => Number(a.beside.length > 0) - Number(b.beside.length > 0));
}

/** The first free day with no neighbour that trains the same muscles, else the first free day. */
const placeFor = (input: DayInput, week: PlannedWeek, day: PlannedDay): Place | WhyDropped => {
  const places = placesFor(input, week, day);
  if (typeof places === 'string') return places;
  return places.find(({ beside }) => beside.length === 0) ?? places[0] ?? 'breaks_plan_checks';
};

function placesFor(input: DayInput, week: PlannedWeek, day: PlannedDay): Place[] | WhyDropped {
  const pending = pendingDays(week, input.done);
  // A planned day without a weekday still needs a date of its own.
  const undated = pending.filter(({ weekday }) => weekday === null).length;
  const taken = takenDates(input, week, pending);
  const free = datesOf(week).filter((date) => date >= input.today && !taken.has(date));
  if (free.length <= undated) return 'no_free_day';
  if (taken.size + undated >= COACH_NUMBERS.mostTrainingDays.value) return 'keeps_day_off';
  const allowed = free.filter((on) => !addsWarning(input, week, withDayOn(week, day, on)));
  return allowed.map((on) => ({ on, beside: sameMusclesBeside(input, week, day, on) }));
}

/** Dates in the week with a workout on them, done or still to come. A missed date is not one. */
function takenDates(
  { done, today }: DayInput,
  week: PlannedWeek,
  pending: readonly PlannedDay[],
): Set<string> {
  const ahead = pending.map((day) => dateOf(week, day)).filter((on) => on !== null && on >= today);
  const trained = new Set([...ahead, ...done.map(({ on }) => on)]);
  return new Set(datesOf(week).filter((date) => trained.has(date)));
}

function sameMusclesBeside(
  input: DayInput,
  week: PlannedWeek,
  day: PlannedDay,
  on: string,
): Beside[] {
  const own = new Set(musclesOfDay(day));
  const plan = input.plan.map((one) => (one.index === week.index ? week : one));
  return [addDays(on, -1), addDays(on, 1)]
    .map((date) => ({
      date,
      muscles: [...musclesOn({ ...input, plan }, date)].filter((muscle) => own.has(muscle)),
    }))
    .filter(({ muscles }) => muscles.length > 0);
}

const withDayOn = (week: PlannedWeek, moved: PlannedDay, on: string): PlannedWeek => ({
  ...week,
  days: week.days.map((day) =>
    day.dayId === moved.dayId ? { ...day, weekday: weekdayIn(week, on) } : day,
  ),
});

function addsWarning(input: DayInput, before: PlannedWeek, after: PlannedWeek): boolean {
  const keyOf = ({ code, muscleGroup }: PlanWarning): string => `${code} ${muscleGroup ?? ''}`;
  const already = new Set(dayWarnings(input, before).map(keyOf));
  return dayWarnings(input, after).some((warning) => !already.has(keyOf(warning)));
}

/** The plan checks that a change of day can set off. */
function dayWarnings(
  { tier, tierConfidence: confidence }: DayInput,
  week: PlannedWeek,
): PlanWarning[] {
  const orderOf = (day: PlannedDay): string => dateOf(week, day) ?? addDays(week.startsOn, 7);
  const days = [...week.days].sort((a, b) => orderOf(a).localeCompare(orderOf(b)));
  const templates = days.map(({ name, weekday, lifts }) => ({
    name,
    ...(weekday === null ? {} : { dayLabel: weekday }),
    exercises: lifts.map(({ exerciseId, sets }) => ({
      exerciseId,
      targetSets: sets,
      muscleGroups: musclesOf(exerciseId),
    })),
  }));
  return [
    ...lintWeekWithoutOffDay(templates),
    ...lintSameMuscleHighVolumeConsecutiveDays({ templates, tier, confidence }),
    ...lintMuscleFrequency({ templates, tier, confidence }),
  ];
}

// --- the offers ---

/** The evidence is the day and the date it was missed on, so a day missed again asks again. */
const keyFor = (kind: DayChange['kind'], week: PlannedWeek, day: PlannedDay): string =>
  `${kind}/${day.dayId}/${dateOf(week, day) ?? week.startsOn}`;

/** A no to either offer settles the day: it stays missed, and no other date is suggested. */
function wasDeclined({ answered }: WeekInput, week: PlannedWeek, day: PlannedDay): boolean {
  const keys = [keyFor('move_day', week, day), keyFor('drop_day', week, day)];
  return answered.some(({ key, response }) => response === 'declined' && keys.includes(key));
}

const baseOf = (kind: DayChange['kind'], week: PlannedWeek, day: PlannedDay) => ({
  key: keyFor(kind, week, day),
  evidence: [day.dayId],
  basedOn: JSON.stringify([
    day.dayId,
    day.weekday,
    day.lifts.map(({ rowId, exerciseId, sets }) => [rowId, exerciseId, sets]),
  ]),
  dayId: day.dayId,
});

function moveDay(week: PlannedWeek, day: PlannedDay, { on, beside }: Place): DayChange {
  const to = weekdayIn(week, on);
  const where =
    beside.length === 0
      ? `${to} is free.`
      : `Each free day left is next to a day with some of the same muscles. ${to} is next to ` +
        `${joined(beside.map((one) => besideText(week, one)))}.`;
  const reason: Reason = {
    code: beside.length === 0 ? 'missed_day_moves' : 'missed_day_moves_beside_same_muscles',
    text: `${missedText(day)} ${where} ${costText('Skipping it would cost', day)}`,
    numbers: ['missedDay'],
  };
  return { ...baseOf('move_day', week, day), kind: 'move_day', to: on, reason };
}

const WHY_DROPPED: Record<WhyDropped, Pick<Reason, 'text' | 'numbers'>> = {
  no_free_day: { text: 'No free day is left for it this week.', numbers: ['missedDay'] },
  keeps_day_off: {
    text: 'Moving it would leave this week with no day off.',
    numbers: ['missedDay', 'fewestDaysOff', 'mostTrainingDays'],
  },
  breaks_plan_checks: {
    text: 'On any free day left it would crowd the same muscles.',
    numbers: ['missedDay'],
  },
};

function dropDay(week: PlannedWeek, day: PlannedDay, why: WhyDropped): DayChange {
  const { text, numbers } = WHY_DROPPED[why];
  const reason: Reason = {
    code: `missed_day_drops_${why}`,
    text:
      `${missedText(day)} ${text} ${costText('Skipping it costs', day)} ` +
      'Nothing is added to other days.',
    numbers,
  };
  return { ...baseOf('drop_day', week, day), kind: 'drop_day', reason };
}

export const LOADS_STAY: Reason = {
  code: 'missed_day_keeps_loads',
  text: 'A missed day is not a failed one, so it lowers no load.',
  numbers: [],
};

const WHOLE_WEEK_MISSED: Reason = {
  code: 'whole_week_missed',
  text: 'No planned day of this week was trained, so the choice is about the whole week.',
  numbers: [],
};

// --- words ---

const missedText = ({ name, weekday }: PlannedDay): string =>
  weekday === null || name.includes(weekday)
    ? `You missed ${name}.`
    : `You missed ${name} on ${weekday}.`;

const setsText = (sets: number): string => `${sets} ${sets === 1 ? 'set' : 'sets'}`;

const labelOf = (muscle: TitanMuscleGroup): string => muscle.replaceAll('_', ' ');

const joined = (parts: readonly string[]): string =>
  parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;

function costText(opening: string, day: PlannedDay): string {
  const { sets, byMuscle } = skipCost(day);
  const each = [...byMuscle].map(([muscle, count]) => `${labelOf(muscle)} ${count}`);
  const split = each.length === 0 ? '' : ` By muscle: ${each.join(', ')}.`;
  return `${opening} ${setsText(sets)}.${split}`;
}

function besideText(week: PlannedWeek, { date, muscles }: Beside): string {
  const at = COMMITMENT_WEEKDAYS[datesOf(week).indexOf(date)];
  const name = at ?? (date < week.startsOn ? 'last Sunday' : 'next Monday');
  return `${name} (${muscles.map(labelOf).join(', ')})`;
}

const unknownLifts = (day: PlannedDay): Unknown[] =>
  day.lifts
    .filter(({ exerciseId }) => musclesOf(exerciseId).length === 0)
    .map(({ exerciseId }) => ({
      field: `muscles/${exerciseId}`,
      text: `The muscles ${exerciseId} trains are not on record, so they were not compared with the days around it.`,
    }));
