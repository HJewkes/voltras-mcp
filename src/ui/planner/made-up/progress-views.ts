// What Progress reads. All of it is worked out from the made-up workouts.

import { addDays, mondayOf, weekdayIndex } from '../dates.js';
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
} from '../types.js';
import {
  attendanceOf,
  dressSession,
  dressSet,
  liftDays,
  sessionSummary,
  summaryOf,
} from './dress.js';
import { isLift, lbsOf, liftFor } from './lifts.js';
import { bestSingle, inWeek, liftPoints, liftsDone, muscleSets, setsDone } from './log.js';
import { bodyweightNow, found, NONE, weighInsOf } from './plan-views.js';
import { goalsOf } from './review-views.js';
import type { Year } from './year.js';

function recordOf(liftId: string, { log }: Year): LiftRecord {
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
  };
}
export const recordsView = (year: Year): LiftRecord[] =>
  liftsDone(year.log).map((id) => recordOf(id, year));

export const liftView = (id: string, year: Year): PlannerRead<LiftView> =>
  isLift(id) ? found({ record: recordOf(id, year), days: liftDays(year.log, id) }) : NONE;

// --- muscles ---

function muscleWeek(startsOn: string, { log, blocks }: Year): MuscleWeek {
  const weeks = blocks.flatMap((block) => block.weeks);
  const week = weeks.find((one) => one.startsOn === startsOn && one.kind !== 'away');
  const days = (week?.days ?? []).filter(({ status }) => status !== 'skipped');
  const planned = week === undefined ? null : muscleSets(days.flatMap(({ rows }) => rows));
  const done = muscleSets(setsDone(inWeek(log, startsOn)));
  const muscles = [...new Set([...(planned?.keys() ?? []), ...done.keys()])]
    .map((muscle) => ({
      muscle,
      done: done.get(muscle) ?? 0,
      planned: planned === null ? null : (planned.get(muscle) ?? 0),
    }))
    .sort((a, b) => b.done - a.done);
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
export const musclesView = (year: Year) => ({ weeks: pastWeeks(year) });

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

const GOAL_DAYS = 28;
export function goalsView(year: Year): GoalsView {
  const range = { startsOn: addDays(year.today, 1 - GOAL_DAYS), endsOn: year.today };
  const planned = year.blocks
    .flatMap(({ weeks }) => weeks.flatMap(({ days }) => days))
    .filter(({ on }) => on >= range.startsOn && on <= range.endsOn);
  return {
    block: summaryOf(year.current),
    goals: goalsOf(year),
    bodyweight: bodyweightNow(year),
    attendance: attendanceOf(year.log, planned, range),
  };
}

export const bodyweightView = (year: Year): BodyweightView => ({
  now: bodyweightNow(year),
  days: weighInsOf(year),
});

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
