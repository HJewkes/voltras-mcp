// The Progress pages, read from the store (VW-1298).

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
import {
  bodyweightNow,
  changeOver,
  readBodyweight,
  readWeighIns,
  weighedWeeks,
} from './bodyweight.js';
import { blockSummary } from './dress.js';
import { readGoals } from './goals.js';
import { judgeLift, type IsEasy } from './lift-days.js';
import { readLog, summaries } from './log.js';
import { weekMuscles } from './muscles.js';
import { readDatedBlocks, readEasy, readWeek, type DatedBlock, type StoredWeek } from './plan.js';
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
  const isEasy = await readEasy(reads, await readDatedBlocks(reads));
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
  const isEasy = await readEasy(reads, await readDatedBlocks(reads));
  const one = await readRecord(reads, exerciseId, isEasy);
  if (one === null) return NONE;
  const days = await one.judged.dress(one.judged.days);
  return found({ today: reads.today, record: one.record, days });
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
  const week = (await weeksIn(reads, blocks, startsOn, startsOn)).at(0);
  return {
    startsOn,
    endsOn: addDays(startsOn, 6),
    isEasy: week?.calendar.isDeload ?? false,
    muscles: (await weekMuscles(reads, week, startsOn)).sort((a, b) => b.done - a.done),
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
  const weeks = await Promise.all(mondays.map((on) => muscleWeek(reads, blocks, on)));
  return found({ today: reads.today, weeks });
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

function weekOf({ calendar }: DatedBlock, today: string): GoalsView['week'] {
  const now = calendar.weeks.find(({ startsOn, endsOn }) => startsOn <= today && today <= endsOn);
  const of = calendar.weeks.filter(({ planWeek }) => planWeek !== null).length;
  return now?.planWeek == null ? null : { index: now.planWeek, of };
}

export async function readGoalsPage(reads: Reads): Promise<PlannerRead<GoalsView>> {
  const blocks = await readDatedBlocks(reads);
  const { workouts, isEasy } = await readLog(reads, blocks);
  const current = blocks.find(({ calendar }) => calendar.state === 'current');
  return found({
    block: current === undefined ? null : blockSummary(current),
    week: current === undefined ? null : weekOf(current, reads.today),
    goals: await readGoals(reads, blocks, isEasy),
    bodyweight: await readBodyweight(reads),
    attendance: await recentAttendance(reads, blocks, workouts),
  });
}

export async function readBodyweightPage(reads: Reads): Promise<PlannerRead<BodyweightView>> {
  const days = await readWeighIns(reads);
  const weeks = weighedWeeks(days, reads.today);
  return found({ now: bodyweightNow(days, reads.today), days, weeks, change: changeOver(weeks) });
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
