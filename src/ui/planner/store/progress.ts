// The Progress pages, read from the store (VW-1298).

import { localMidnightIso } from '../../../analytics/training-days.js';
import { buildMuscleWeekView } from '../../../dashboard/read-models/muscle-week.js';
import { todaysMuscles } from '../../../dashboard/read-models/todays-look.js';
import { addDays, mondayOf, weekdayIndex } from '../dates.js';
import type {
  Attendance,
  BodyweightView,
  CalendarView,
  GoalsView,
  LiftRecord,
  LiftView,
  MusclesView,
  MuscleWeek,
  PastWorkoutView,
  PlannerRead,
  ProgressView,
} from '../types.js';
import { bodyweightNow, readBodyweight, readWeighIns } from './bodyweight.js';
import { blockSummary } from './dress.js';
import { readGoals } from './goals.js';
import { judgeLift, type IsEasy } from './lift-days.js';
import { readLog, summaries } from './log.js';
import { readDatedBlocks, readWeek, type DatedBlock, type StoredWeek } from './plan.js';
import { liftOf, type Reads } from './reads.js';
import { readRecord } from './records.js';
import { countSets, pastWorkout, summaryOf, type DoneWorkout } from './workouts.js';

const NONE = { kind: 'none' } as const;
const found = <V>(view: V): PlannerRead<V> => ({ kind: 'found', view });

// --- workouts ---

export async function readCalendar(reads: Reads): Promise<PlannerRead<CalendarView>> {
  const { workouts, isEasy } = await readLog(reads, await readDatedBlocks(reads));
  const done = await summaries(reads, workouts, isEasy);
  return found({ today: reads.today, workouts: done.reverse() });
}

/** Any session of a workout opens it. */
export async function readPastWorkout(
  reads: Reads,
  sessionId: string,
): Promise<PlannerRead<PastWorkoutView>> {
  const { workouts, isEasy } = await readLog(reads, await readDatedBlocks(reads));
  const at = workouts.findIndex(({ sessions }) => sessions.some(({ id }) => id === sessionId));
  const workout = workouts[at];
  if (workout === undefined) return NONE;
  const beside = async (one: DoneWorkout | undefined) =>
    one === undefined ? null : summaryOf(reads, one, isEasy);
  return found({
    workout: await pastWorkout(reads, workout, isEasy),
    before: await beside(workouts[at - 1]),
    after: await beside(workouts[at + 1]),
  });
}

// --- lifts ---

export async function readRecords(reads: Reads): Promise<PlannerRead<readonly LiftRecord[]>> {
  const { isEasy } = await readLog(reads, await readDatedBlocks(reads));
  const records = await Promise.all(
    (await reads.liftsDone()).map((id) => readRecord(reads, id, isEasy)),
  );
  return found(
    records
      .flatMap((one) => (one === null ? [] : [one.record]))
      .sort((a, b) => a.lift.name.localeCompare(b.lift.name)),
  );
}

export async function readLift(reads: Reads, exerciseId: string): Promise<PlannerRead<LiftView>> {
  const { isEasy } = await readLog(reads, await readDatedBlocks(reads));
  const one = await readRecord(reads, exerciseId, isEasy);
  if (one === null) return NONE;
  return found({ record: one.record, days: await one.judged.dress(one.judged.days) });
}

async function newestRecord(reads: Reads, isEasy: IsEasy): Promise<ProgressView['newestRecord']> {
  const newest = await Promise.all(
    (await reads.liftsDone()).map(async (id) => {
      const { days } = await judgeLift(reads, id, isEasy);
      const on = days.filter(({ isRecord }) => isRecord).at(-1)?.on;
      return on === undefined ? [] : [{ lift: liftOf(reads, id), on }];
    }),
  );
  return newest.flat().sort((a, b) => b.on.localeCompare(a.on))[0] ?? null;
}

// --- muscles ---

const SHOWN_WEEKS = 4;
const SUNDAY = 6;

/** The Monday of the last week that is over. On a Sunday that is this one. */
function lastWeek(today: string): string {
  const monday = mondayOf(today);
  return weekdayIndex(today) === SUNDAY ? monday : addDays(monday, -7);
}

async function muscleWeek(
  reads: Reads,
  blocks: readonly DatedBlock[],
  startsOn: string,
): Promise<MuscleWeek> {
  const catalog = (id: string) => reads.exercises.getById(id);
  const now = new Date(localMidnightIso(startsOn));
  const sets = await reads.setsBetween(startsOn, addDays(startsOn, 6));
  const done = buildMuscleWeekView({ sets, catalog, now }).muscles;
  const week = (await weeksIn(reads, blocks, startsOn, startsOn)).at(0);
  const rows = week?.days.filter(({ status }) => status !== 'skipped').flatMap((day) => day.rows);
  const planned = rows === undefined ? null : todaysMuscles(rows, catalog);
  const muscles = done
    .map((one) => ({
      muscle: one.muscle,
      done: one.sets,
      planned: planned && (planned.find(({ muscle }) => muscle === one.muscle)?.sets ?? 0),
    }))
    .filter((one) => one.done > 0 || (one.planned ?? 0) > 0)
    .sort((a, b) => b.done - a.done);
  return {
    ...{ startsOn, endsOn: addDays(startsOn, 6), muscles },
    isEasy: week?.calendar.isDeload ?? false,
  };
}

/** The plan's weeks that start between two Mondays. A week taken off has no plan. */
function weeksIn(
  reads: Reads,
  blocks: readonly DatedBlock[],
  from: string,
  to: string,
): Promise<StoredWeek[]> {
  return Promise.all(
    blocks.flatMap((dated) =>
      dated.calendar.weeks
        .filter(({ startsOn, skipped }) => skipped === null && from <= startsOn && startsOn <= to)
        .map((week) => readWeek(reads, dated, week)),
    ),
  );
}

export async function readMuscles(reads: Reads): Promise<PlannerRead<MusclesView>> {
  const blocks = await readDatedBlocks(reads);
  const last = lastWeek(reads.today);
  const mondays = Array.from({ length: SHOWN_WEEKS }, (_, i) => addDays(last, -7 * i));
  return found({ weeks: await Promise.all(mondays.map((on) => muscleWeek(reads, blocks, on))) });
}

// --- goals, bodyweight and the front page ---

const ATTENDANCE_DAYS = 28;

async function recentAttendance(
  reads: Reads,
  blocks: readonly DatedBlock[],
  workouts: readonly DoneWorkout[],
): Promise<Attendance> {
  const from = addDays(reads.today, 1 - ATTENDANCE_DAYS);
  const isRecent = (on: string | null): boolean => on !== null && from <= on && on <= reads.today;
  const weeks = await weeksIn(reads, blocks, mondayOf(from), reads.today);
  const planned = weeks
    .flatMap(({ days }) => days)
    .filter(({ on, rows, status }) => status !== 'skipped' && rows.length > 0 && isRecent(on));
  const done = workouts.filter(({ on }) => isRecent(on));
  const sets = await Promise.all(done.map(({ sessions }) => countSets(reads, sessions)));
  return {
    done: done.length,
    planned: planned.length,
    sets: sets.reduce((sum, n) => sum + n, 0),
  };
}

export async function readGoalsPage(reads: Reads): Promise<PlannerRead<GoalsView>> {
  const blocks = await readDatedBlocks(reads);
  const { workouts, isEasy } = await readLog(reads, blocks);
  const current = blocks.find(({ calendar }) => calendar.state === 'current');
  return found({
    block: current === undefined ? null : blockSummary(current),
    goals: await readGoals(reads, blocks, isEasy),
    bodyweight: await readBodyweight(reads),
    attendance: await recentAttendance(reads, blocks, workouts),
  });
}

export async function readBodyweightPage(reads: Reads): Promise<PlannerRead<BodyweightView>> {
  const days = await readWeighIns(reads);
  return found({ now: bodyweightNow(days, reads.today), days });
}

export async function readProgress(reads: Reads): Promise<PlannerRead<ProgressView>> {
  const blocks = await readDatedBlocks(reads);
  const { workouts, isEasy } = await readLog(reads, blocks);
  const goals = await readGoals(reads, blocks, isEasy);
  const week = await muscleWeek(reads, blocks, lastWeek(reads.today));
  return found({
    today: reads.today,
    workouts: workouts.length,
    since: workouts[0]?.on ?? null,
    newestRecord: await newestRecord(reads, isEasy),
    mostTrained: week.muscles.find(({ done }) => done > 0) ?? null,
    goals: { met: goals.filter(({ verdict }) => verdict === 'met').length, of: goals.length },
    bodyweight: await readBodyweight(reads),
  });
}
