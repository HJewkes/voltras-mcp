// The Program pages, read from the store (VW-1298): every block, one block's weeks, one workout.

import { freePlacesFor } from '../../../coaching/week-days.js';
import { unsaidRows } from '../../../plan/load-basis-answer.js';
import { LOCAL_USER_ID } from '../../../store/types.js';
import { getTierSignal } from '../../../tools/tier-signal.js';
import type {
  Attendance,
  BlockView,
  DoneSet,
  FreeDay,
  LiftDay,
  LiftGain,
  PlanDay,
  PlanLift,
  PlannerRead,
  ProgramView,
  WorkoutView,
} from '../types.js';
import { blockSummary, planDay, planWeek } from './dress.js';
import { bestSingle, dayOfSession, readLiftDays } from './lift-days.js';
import {
  readBreaks,
  readDatedBlocks,
  readEasy,
  readWeek,
  type DatedBlock,
  type StoredDay,
  type StoredWeek,
} from './plan.js';
import { liftOf, type Reads } from './reads.js';
import { countSets, pastWorkout, withUnplanned } from './workouts.js';

const NONE = { kind: 'none' } as const;

export async function readProgram(reads: Reads): Promise<PlannerRead<ProgramView>> {
  const blocks = (await readDatedBlocks(reads)).map(blockSummary);
  return { kind: 'found', view: { today: reads.today, blocks } };
}

export const readWeeks = (reads: Reads, dated: DatedBlock): Promise<StoredWeek[]> =>
  Promise.all(dated.calendar.weeks.map((week) => readWeek(reads, dated, week)));

export async function readBlock(reads: Reads, blockId: string): Promise<PlannerRead<BlockView>> {
  const blocks = await readDatedBlocks(reads);
  const dated = blocks.find(({ block }) => block.id === blockId);
  if (dated === undefined) return NONE;
  const weeks = await readWeeks(reads, dated);
  const breakOn = await readBreaks(reads);
  const block = blockSummary(dated);
  return {
    kind: 'found',
    view: {
      today: reads.today,
      block,
      weeks: await Promise.all(weeks.map((week) => planWeek(reads, week, dated, breakOn))),
      result: block.status === 'done' ? await resultOf(reads, blocks, dated, weeks) : null,
    },
  };
}

export async function resultOf(
  reads: Reads,
  blocks: readonly DatedBlock[],
  { calendar }: DatedBlock,
  weeks: readonly StoredWeek[],
): Promise<NonNullable<BlockView['result']>> {
  const isEasy = await readEasy(reads, blocks);
  const days = weeks.flatMap((week) => week.days);
  const ids = [...new Set(days.flatMap(({ rows }) => rows.map(({ exerciseId }) => exerciseId)))];
  const gains = await Promise.all(
    ids.map(async (id): Promise<LiftGain> => {
      const isInBlock = ({ on }: LiftDay): boolean =>
        calendar.startsOn <= on && on <= calendar.endsOn;
      const done = await readLiftDays(reads, id, isEasy, (day) => isInBlock(day) && !day.isEasy);
      const tops = done.flatMap(({ top }) => top ?? []);
      return { lift: liftOf(reads, id), first: tops[0] ?? null, best: bestOf(tops), reason: null };
    }),
  );
  return { attendance: await attendanceOf(reads, days), gains };
}

/** Null when the tops do not all count the same thing, so no best can be named. */
export function bestOf(tops: readonly DoneSet[]): DoneSet | null {
  if (new Set(tops.map(({ load }) => load?.reads)).size !== 1) return null;
  return tops.reduce((a, b) => ((bestSingle(b) ?? 0) > (bestSingle(a) ?? 0) ? b : a));
}

/** Days off the lifter chose are not planned days. */
export async function attendanceOf(reads: Reads, days: readonly StoredDay[]): Promise<Attendance> {
  const planned = days.filter(({ status, rows }) => status !== 'skipped' && rows.length > 0);
  const done = planned.filter(({ sessions }) => sessions.length > 0);
  const sets = await Promise.all(done.map(({ sessions }) => countSets(reads, sessions)));
  return {
    done: done.length,
    planned: planned.length,
    sets: sets.reduce((sum, n) => sum + n, 0),
  };
}

export async function readWorkout(reads: Reads, dayId: string): Promise<PlannerRead<WorkoutView>> {
  const template = await reads.store.getWorkoutTemplate(dayId);
  const blocks = await readDatedBlocks(reads);
  const dated = blocks.find(({ weekRows }) => weekRows.some(({ id }) => id === template?.weekId));
  if (dated === undefined) return NONE;
  const weeks = await readWeeks(reads, dated);
  const week = weeks.find(({ row }) => row?.id === template?.weekId);
  const day = week?.days.find((one) => one.template.id === dayId);
  if (week === undefined || day === undefined) return NONE;
  const isLater = week.calendar.startsOn > reads.today;
  const planned = await planDay(reads, day, isLater);
  return {
    kind: 'found',
    view: {
      today: reads.today,
      block: blockSummary(dated),
      week: await planWeek(reads, week, dated, await readBreaks(reads)),
      day: planned,
      done: day.status === 'done' ? await doneFor(reads, day, blocks) : null,
      freeDays: day.status === 'done' ? [] : await freeDaysFor(reads, { weeks, week, day }),
      unsaid: await unsaidFor(reads, dated, planned),
    },
  };
}

/** Also for a lift that says already here: its other rows may still ask. */
async function unsaidFor({ store }: Reads, { block }: DatedBlock, { lifts }: PlanDay) {
  const isPair = ({ load }: PlanLift): boolean =>
    load.kind === 'unclear'
      ? load.asks === 'each_or_pair'
      : 'reads' in load && load.reads === 'each_dumbbell';
  const ids = new Set(lifts.filter(isPair).map(({ lift }) => lift.exerciseId));
  return ids.size === 0 ? {} : unsaidRows(store, block.programId, ids);
}

async function doneFor(reads: Reads, day: StoredDay, blocks: readonly DatedBlock[]) {
  const on = day.on ?? reads.today;
  const sessions = await withUnplanned(reads, day.sessions, on);
  return pastWorkout(
    reads,
    { on, name: day.template.name, sessions },
    await readEasy(reads, blocks),
  );
}

/** Days left in the week that the coaching rule would move this one to, the best first. */
export async function freeDaysFor(
  reads: Reads,
  at: { weeks: readonly StoredWeek[]; week: StoredWeek; day: StoredDay },
): Promise<FreeDay[]> {
  const planned = at.week.planned.days.find(({ dayId }) => dayId === at.day.template.id);
  if (planned === undefined) return [];
  const { tier, confidence } = await getTierSignal(reads, LOCAL_USER_ID, reads.nowIso);
  const all = at.weeks.flatMap(({ days }) => days);
  const done = all.flatMap(({ template, on, sessions }) =>
    sessions.map(({ id }) => ({ dayId: template.id, sessionId: id, on: on ?? '' })),
  );
  const places = freePlacesFor(
    {
      plan: at.weeks.map((week) => week.planned),
      done: [...done, ...(await unplannedDone(reads, at.week, done))],
      today: reads.today,
      tier,
      tierConfidence: confidence,
      lifts: all.flatMap(({ rows, on, sessions }) =>
        rows.map(({ exerciseId }) => ({
          exerciseId,
          sessions: sessions.length === 0 ? [] : [{ on: on ?? '', sets: [true] }],
        })),
      ),
    },
    at.week.planned,
    planned,
  );
  const nameOn = (dates: readonly string[]): string | null =>
    all.find(({ on, status }) => on !== null && dates.includes(on) && status !== 'missed')?.template
      .name ?? null;
  return places.map(({ on, beside }) => ({ on, nextTo: nameOn(beside.map(({ date }) => date)) }));
}

/** A day trained off the plan is taken too. */
async function unplannedDone(
  reads: Reads,
  { calendar }: StoredWeek,
  planned: readonly { sessionId: string }[],
) {
  const known = new Set(planned.map(({ sessionId }) => sessionId));
  return [...(await reads.trainingSessions()).values()]
    .map((session) => ({ dayId: null, sessionId: session.id, on: dayOfSession(session) }))
    .filter(({ sessionId, on }) => !known.has(sessionId) && on >= calendar.startsOn)
    .filter(({ on }) => on <= calendar.endsOn);
}
