// The Today page, read from the store (VW-1298).

import { localMidnightIso } from '../../../analytics/training-days.js';
import { addDays, mondayOf } from '../../../plan/block-calendar.js';
import { resolveCurrentBlock, type CurrentBlockRead } from '../../../plan/current-block.js';
import { joinedOf } from '../../../plan/units-joined.js';
import { skipCost } from '../../../coaching/week-days.js';
import { nameKey, todaysMuscles } from '../../../dashboard/read-models/todays-look.js';
import { findOpenWorkout } from '../../../dashboard/read-models/todays-workout.js';
import { findNextWorkout } from '../../../tools/plan-tools.js';
import type {
  MuscleToday,
  PastWorkout,
  PlanDay,
  PlannerRead,
  ReviewNews,
  TodayLift,
  TodayNews,
  TodayView,
  TodayWorkout,
} from '../types.js';
import { readBodyweight } from './bodyweight.js';
import { blockSummary, planDay, planWeek, returnNote } from './dress.js';
import { readLiftDays, type IsEasy } from './lift-days.js';
import { stepFor } from './loads.js';
import {
  readBreaks,
  readDatedBlocks,
  readDay,
  readDone,
  readEasy,
  type DatedBlock,
  type StoredDay,
  type StoredWeek,
} from './plan.js';
import { plannedSets, setsDone } from './muscles.js';
import { endedBlock } from './next-block.js';
import { freeDaysFor, readWeeks } from './program.js';
import { liftOf, type Reads } from './reads.js';
import { readReview } from './review.js';
import { editedDay, liftToday, liftsToday, loggedToday, type EditedDay } from './today-edits.js';
import { pastWorkout, withUnplanned, type DoneWorkout } from './workouts.js';

const RECENT_DAYS = 84;
const NONE = { kind: 'none' } as const;

interface Plan {
  readonly blocks: readonly DatedBlock[];
  readonly read: CurrentBlockRead;
  /** The block in force, with its weeks. */
  readonly current: { readonly dated: DatedBlock; readonly weeks: readonly StoredWeek[] } | null;
  readonly week: StoredWeek | null;
  readonly isEasy: IsEasy;
}

async function readPlan(reads: Reads): Promise<Plan> {
  const blocks = await readDatedBlocks(reads);
  const read = await resolveCurrentBlock(reads.store, reads.today);
  const dated =
    read.state === 'current' ? blocks.find(({ block }) => block.id === read.block?.id) : undefined;
  const weeks = dated === undefined ? [] : await readWeeks(reads, dated);
  const isNow = ({ calendar: { startsOn, endsOn } }: StoredWeek): boolean =>
    startsOn <= reads.today && reads.today <= endsOn;
  return {
    blocks,
    read,
    current: dated === undefined ? null : { dated, weeks },
    week: weeks.find(isNow) ?? null,
    isEasy: await readEasy(reads, blocks),
  };
}

export async function readToday(reads: Reads): Promise<PlannerRead<TodayView>> {
  const plan = await readPlan(reads);
  const day = await todaysDay(reads, plan);
  const edited = day === null ? null : await editedDay(reads, day);
  const breakOn = await readBreaks(reads);
  const { current, week } = plan;
  const view: TodayView = {
    today: reads.today,
    news: await readNews(reads, plan, breakOn(reads.today)),
    workout: edited === null ? null : await todayWorkout(reads, edited, plan.isEasy),
    muscles: await musclesToday(reads, edited?.day ?? null, week),
    week:
      current === null || week === null
        ? null
        : await planWeek(reads, week, current.dated, breakOn),
    next: await nextDay(reads, plan, day),
    bodyweight: await readBodyweight(reads),
  };
  return { kind: 'found', view };
}

/**
 * The workout on today's date. A plan that gives its days no date cannot say which days are rest
 * days, so there the next workout is offered, as the start screen does.
 */
async function todaysDay(reads: Reads, { week }: Plan): Promise<StoredDay | null> {
  const dated = week?.days.find(({ on, status }) => on === reads.today && status !== 'skipped');
  if (dated !== undefined) return dated;
  const hasDates = week?.days.some(({ plannedOn }) => plannedOn !== null) ?? false;
  if (hasDates) return null;
  const { program } = await resolveCurrentBlock(reads.store, reads.today);
  if (program === null) return null;
  const begun = await begunToday(reads);
  if (begun !== null) return readDay(reads, begun, null);
  const next = await findNextWorkout(reads, reads.today);
  if (!('template' in next)) return null;
  return { ...(await readDay(reads, next, null)), status: 'today' };
}

/** Once begun it is no longer the next workout, and it is still the one being done. */
async function begunToday({ store, today, nowIso }: Reads): ReturnType<typeof findOpenWorkout> {
  const sessions = await store.listSessions({
    from: localMidnightIso(today),
    to: nowIso,
    kind: 'any',
  });
  return findOpenWorkout(
    store,
    sessions.map(({ id }) => id),
  );
}

/** Today's workout before today's own changes. Null: a rest day. */
export const readTodaysDay = async (reads: Reads): Promise<StoredDay | null> =>
  todaysDay(reads, await readPlan(reads));

async function todayWorkout(
  reads: Reads,
  { day, planned, edits, loads, swaps, short }: EditedDay,
  isEasy: IsEasy,
): Promise<TodayWorkout> {
  const dressed = await planDay(reads, day, false, loads);
  const lifts = await Promise.all(
    dressed.lifts.map(async (lift): Promise<TodayLift> => {
      const { exerciseId, freeWeight } = lift.lift;
      const units = await reads.units(exerciseId);
      const plannedId = planned.rows.find(({ id }) => id === lift.rowId)!.exerciseId;
      const from = addDays(reads.today, -RECENT_DAYS);
      const days = await readLiftDays(
        reads,
        exerciseId,
        isEasy,
        // The last time is shown however long ago it was.
        ({ on }, newer) =>
          on < reads.today && (on >= from || newer.every((day) => day.on >= reads.today)),
      );
      return {
        ...lift,
        insteadOf: plannedId === exerciseId ? null : liftOf(reads, plannedId),
        swaps: await swaps.for(plannedId, liftsToday(planned, edits.rows, lift.rowId)),
        joined: joinedOf(units),
        stepLbs: stepFor(units, reads.exercises.getById(exerciseId)),
        last: days.at(-1) ?? null,
        recent: days.filter(({ on }) => on >= from),
        logged: freeWeight === null ? [] : await loggedToday(reads, exerciseId),
      };
    }),
  );
  return {
    ...dressed,
    lifts,
    isShort: edits.short !== null,
    shortDrops: short.drops.map((rowId) => liftOf(reads, liftToday(planned, edits.rows, rowId))),
    shortReason: short.reason,
    plannedSets: planned.rows.reduce((sum, { targetSets }) => sum + targetSets, 0),
    lastTime: await lastTimeOf(reads, planned, isEasy),
  };
}

/** The newest workout with this name in the same program, before today. */
async function lastTimeOf(
  reads: Reads,
  { template, block }: StoredDay,
  isEasy: IsEasy,
): Promise<PastWorkout | null> {
  const { store } = reads;
  let latest: DoneWorkout | null = null;
  for (const other of await store.getTrainingBlocksForProgram(block.programId)) {
    for (const week of await store.getTrainingWeeksForBlock(other.id)) {
      for (const { id, name } of await store.getWorkoutTemplatesForWeek(week.id)) {
        if (id === template.id || nameKey(name) !== nameKey(template.name)) continue;
        const done = await readDone(reads, id);
        if (done === null || done.on >= reads.today) continue;
        if (latest === null || done.on > latest.on) latest = { ...done, name };
      }
    }
  }
  if (latest === null) return null;
  const sessions = await withUnplanned(reads, latest.sessions, latest.on);
  return pastWorkout(reads, { ...latest, sessions }, isEasy);
}

/** The week holds what is done, today, and the days still to come. */
async function musclesToday(
  reads: Reads,
  day: StoredDay | null,
  week: StoredWeek | null,
): Promise<MuscleToday[]> {
  const others = (week?.days ?? []).filter(({ template }) => template.id !== day?.template.id);
  const toCome = plannedSets(
    reads,
    others.filter(({ status }) => status === 'planned'),
  );
  const planned = plannedSets(reads, day === null ? [] : [day]);
  const isAhead = day !== null && day.sessions.length === 0;
  return (await setsDone(reads, mondayOf(reads.today)))
    .map(({ muscle, sets }) => {
      const today = planned(muscle);
      return { muscle, today, week: sets + (isAhead ? today : 0) + toCome(muscle) };
    })
    .filter(({ today, week: inWeek }) => today > 0 || inWeek > 0)
    .sort((a, b) => b.today - a.today || b.week - a.week);
}

async function nextDay(
  reads: Reads,
  { current, blocks }: Plan,
  today: StoredDay | null,
): Promise<PlanDay | null> {
  const upcoming = blocks.find(({ calendar }) => calendar.state === 'upcoming');
  const weeks = [
    ...(current?.weeks ?? []),
    ...(upcoming === undefined ? [] : await readWeeks(reads, upcoming)),
  ];
  for (const { calendar, days } of weeks) {
    if (calendar.endsOn < reads.today) continue;
    const found = days.find(
      ({ on, status, template, rows }) =>
        status === 'planned' &&
        rows.length > 0 &&
        template.id !== today?.template.id &&
        (on === null || on > reads.today),
    );
    if (found !== undefined) return planDay(reads, found, calendar.startsOn > reads.today);
  }
  return null;
}

// --- news ---

async function readNews(
  reads: Reads,
  plan: Plan,
  broke: ReturnType<Awaited<ReturnType<typeof readBreaks>>>,
): Promise<TodayNews[]> {
  return [
    ...(await missedNews(reads, plan)),
    ...(await changedNews(reads, plan)),
    ...(await backNews(reads, plan, broke)),
    ...(await blockNews(reads, plan)),
  ];
}

async function missedNews(reads: Reads, { current, week }: Plan): Promise<TodayNews[]> {
  if (current === null || week === null) return [];
  const missed = week.days.filter(({ status }) => status === 'missed');
  const catalog = (id: string) => reads.exercises.getById(id);
  const wanted = todaysMuscles(
    week.days.flatMap(({ rows }) => rows),
    catalog,
  );
  return Promise.all(
    missed.map(async (day): Promise<TodayNews> => {
      const planned = week.planned.days.find(({ dayId }) => dayId === day.template.id)!;
      const [worst] = [...skipCost(planned).byMuscle].sort((a, b) => b[1] - a[1]);
      const inWeek = wanted.find(({ muscle }) => muscle === worst?.[0])?.sets;
      return {
        kind: 'missed_day',
        day: await planDay(reads, day, false),
        freeDays: await freeDaysFor(reads, { weeks: current.weeks, week, day }),
        skipCosts:
          worst === undefined || inWeek === undefined
            ? null
            : { muscle: worst[0], planned: inWeek, left: inWeek - worst[1] },
      };
    }),
  );
}

/** Days of this week the lifter moved or skipped. */
async function changedNews(reads: Reads, { week }: Plan): Promise<TodayNews[]> {
  const { skipped } = await reads.dayChanges();
  const changed = (week?.days ?? []).filter(
    ({ movedTo, status, template }) =>
      status !== 'done' && (movedTo !== null || skipped.has(template.id)),
  );
  return Promise.all(
    changed.map(async (day) => ({
      kind: 'day_changed' as const,
      day: await planDay(reads, day, false),
    })),
  );
}

async function backNews(
  reads: Reads,
  { current, week }: Plan,
  broke: Parameters<typeof readNews>[2],
): Promise<TodayNews[]> {
  const { phase, gapDays } = broke;
  const isBack = phase === 'in_gap' || phase === 'returning';
  if (!isBack || gapDays === null || current === null) return [];
  const { blockId, endsOn } = blockSummary(current.dated);
  const reasons = [await returnNote(reads, broke, week?.days ?? [])];
  return [{ kind: 'back_after_break', daysOff: gapDays, blockId, blockEndsOn: endsOn, reasons }];
}

/**
 * From the last workout of a week until the first one of the next. After that the review is not
 * looked for: working it out is slow, and nobody is asked about it any more.
 */
export async function readTodaysReview(reads: Reads): Promise<PlannerRead<ReviewNews>> {
  const { current, week } = await readPlan(reads);
  const isBegun = week?.days.some(({ status }) => status === 'done') ?? true;
  const isLeft = week?.days.some(({ status }) => status === 'planned' || status === 'today');
  // After the block's last week there is no next one to change.
  const isLast = week !== null && week === current?.weeks.at(-1);
  if (current === null || isLast || (isBegun && isLeft !== false)) return NONE;
  const review = await readReview(reads);
  if (review === null) return NONE;
  const { week: index, changes, isSettled } = review;
  const view: ReviewNews = isSettled
    ? { kind: 'review_done', week: index }
    : { kind: 'review_due', week: index, changes: changes.length };
  return { kind: 'found', view };
}

/** Once a block is over: that it is, or the one that comes next when it has dates. */
async function blockNews(reads: Reads, { blocks, read }: Plan): Promise<TodayNews[]> {
  const ended = read.state === 'upcoming' ? null : await endedBlock(reads);
  if (ended === null) return [];
  const next = blocks.find(({ block }) => block.id === read.nextBlock?.id);
  if (next !== undefined) return [{ kind: 'next_block_set', block: blockSummary(next) }];
  return [{ kind: 'block_finished', block: blockSummary(ended.dated) }];
}
