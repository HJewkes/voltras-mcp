// What Progress reads. All of it is worked out from the made-up workouts.

import { addDays, daysBetween, mondayOf, weekdayIndex } from '../dates.js';
import type {
  BodyweightView,
  CalendarView,
  GoalsView,
  LiftRecord,
  LiftView,
  MuscleSets,
  MuscleWeek,
  PastWorkoutView,
  PlannerRead,
  ProgressView,
  WeighIn,
} from '../types.js';
import {
  attendanceOf,
  dressSession,
  dressSet,
  liftDays,
  sessionSummary,
  summaryOf,
  weekMuscles,
} from './dress.js';
import { isLift, lbsOf, liftFor } from './lifts.js';
import { bestSingle, liftPoints, liftsDone } from './log.js';
import { bodyweightNow, found, NONE, weighInsOf } from './plan-views.js';
import { goalsOf } from './review-views.js';
import { weekWith, type Year } from './year.js';

const NEW_DAYS = 30;
function recordOf(liftId: string, { log, today }: Year): LiftRecord {
  const points = liftPoints(log, liftId).filter(({ isEasy }) => !isEasy);
  const sets = points.flatMap(({ on, sets: done }) => done.map((set) => ({ on, set })));
  const [heaviest] = [...sets].sort((a, b) => b.set.load - a.set.load || b.set.reps - a.set.reps);
  const [best] = [...points].sort((a, b) => bestSingle(b.top) - bestSingle(a.top));
  return {
    lift: liftFor(liftId),
    heaviest:
      heaviest === undefined ? null : { on: heaviest.on, set: dressSet(liftId, heaviest.set) },
    bestSingle:
      best === undefined
        ? null
        : {
            on: best.on,
            from: dressSet(liftId, best.top),
            estimate: lbsOf(liftId, Math.round(bestSingle(best.top))),
          },
    isNew: best !== undefined && daysBetween(best.on, today) <= NEW_DAYS,
  };
}
export const recordsView = (year: Year): LiftRecord[] =>
  liftsDone(year.log).map((id) => recordOf(id, year));

export const liftView = (id: string, year: Year): PlannerRead<LiftView> =>
  isLift(id)
    ? found({ today: year.today, record: recordOf(id, year), days: liftDays(year.log, id) })
    : NONE;

// --- muscles ---

function muscleWeek(startsOn: string, year: Year): MuscleWeek {
  const weeks = year.blocks.flatMap((block) => block.weeks);
  const week = weeks.find((one) => one.startsOn === startsOn && one.kind !== 'away');
  const muscles = weekMuscles(week, startsOn, year).sort((a, b) => b.done - a.done);
  return { startsOn, endsOn: addDays(startsOn, 6), isEasy: week?.kind === 'easy', muscles };
}

const SHOWN_WEEKS = 4;
const SUNDAY = 6;
/** The last weeks that are over. On a Sunday that is this one. */
function pastWeeks(year: Year): MuscleWeek[] {
  const monday = mondayOf(year.today);
  const last = weekdayIndex(year.today) === SUNDAY ? monday : addDays(monday, -7);
  return Array.from({ length: SHOWN_WEEKS }, (_, i) => muscleWeek(addDays(last, -7 * i), year));
}
export const musclesView = (year: Year) => ({ today: year.today, weeks: pastWeeks(year) });

// --- workouts ---

export const calendarView = ({ today, log }: Year): CalendarView => ({
  today,
  workouts: [...log].reverse().map(sessionSummary),
});

export function pastWorkoutView(sessionId: string, { log }: Year): PlannerRead<PastWorkoutView> {
  const at = log.findIndex((one) => one.sessionId === sessionId);
  const session = log[at];
  if (session === undefined) return NONE;
  const [before, after] = [log[at - 1], log[at + 1]];
  return found({
    workout: dressSession(session),
    before: before === undefined ? null : sessionSummary(before),
    after: after === undefined ? null : sessionSummary(after),
  });
}

// --- goals, bodyweight and the front page ---

function blockWeek({ current, today }: Year): GoalsView['week'] {
  const index = weekWith(current, today)?.index ?? null;
  const of = current.weeks.filter((week) => week.index !== null).length;
  return index === null ? null : { index, of };
}

const GOAL_DAYS = 28;
export function goalsView(year: Year): GoalsView {
  const range = { startsOn: addDays(year.today, 1 - GOAL_DAYS), endsOn: year.today };
  const planned = year.blocks
    .flatMap(({ weeks }) => weeks.flatMap(({ days }) => days))
    .filter(({ on }) => on >= range.startsOn && on <= range.endsOn);
  return {
    block: summaryOf(year.current),
    week: blockWeek(year),
    goals: goalsOf(year),
    bodyweight: bodyweightNow(year),
    attendance: attendanceOf(year.log, planned, range),
  };
}

const tenth = (lbs: number): number => Math.round(lbs * 10) / 10;
function weighedWeeks(days: readonly WeighIn[], today: string): BodyweightView['weeks'] {
  const first = days[0];
  if (first === undefined) return [];
  const from = mondayOf(first.on);
  const count = daysBetween(from, mondayOf(today)) / 7 + 1;
  return Array.from({ length: count }, (_, i) => {
    const startsOn = addDays(from, i * 7);
    const week = days.filter(({ on }) => mondayOf(on) === startsOn);
    const sum = week.reduce((total, { lbs }) => total + lbs, 0);
    return { startsOn, averageLbs: week.length === 0 ? null : tenth(sum / week.length) };
  });
}
export function bodyweightView(year: Year): BodyweightView {
  const days = weighInsOf(year);
  const weeks = weighedWeeks(days, year.today);
  const weighed = weeks.flatMap(({ averageLbs }) => averageLbs ?? []);
  const [first, last] = [weighed[0], weighed.at(-1)];
  const since = days[0]?.on;
  const canCompare = weighed.length > 1 && since !== undefined;
  return {
    ...{ now: bodyweightNow(year), days, weeks },
    change: canCompare ? { byLbs: tenth(last! - first!), since } : null,
  };
}

export function progressView(year: Year): ProgressView {
  const goals = goalsOf(year);
  const [newest] = recordsView(year)
    .flatMap(({ lift, bestSingle: best }) => (best === null ? [] : [{ lift, on: best.on }]))
    .sort((a, b) => b.on.localeCompare(a.on));
  const mostTrained: MuscleSets | undefined = pastWeeks(year)[0]?.muscles[0];
  return {
    today: year.today,
    workouts: year.log.length,
    since: year.log[0]?.on ?? null,
    newestRecord: newest ?? null,
    mostTrained: mostTrained ?? null,
    goals: { met: goals.filter(({ verdict }) => verdict === 'met').length, of: goals.length },
    bodyweight: bodyweightNow(year),
  };
}
