// The Today page, read from the store (VW-1298).

import { addDays, mondayOf } from '../../../plan/block-calendar.js';
import { resolveCurrentBlock, type CurrentBlockRead } from '../../../plan/current-block.js';
import { skipCost } from '../../../coaching/week-days.js';
import { buildMuscleWeekView } from '../../../dashboard/read-models/muscle-week.js';
import { nameKey, todaysMuscles } from '../../../dashboard/read-models/todays-look.js';
import { localMidnightIso } from '../../../analytics/training-days.js';
import { findNextWorkout } from '../../../tools/plan-tools.js';
import type {
  MuscleToday,
  PastWorkout,
  PlanDay,
  PlannerRead,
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
  readEasy,
  type DatedBlock,
  type StoredDay,
  type StoredWeek,
} from './plan.js';
import { freeDaysFor, readWeeks } from './program.js';
import type { Reads } from './reads.js';
import { pastWorkout, withUnplanned } from './workouts.js';

const RECENT_DAYS = 84;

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
  const breakOn = await readBreaks(reads);
  const { current, week } = plan;
  const view: TodayView = {
    today: reads.today,
    news: await readNews(reads, plan, breakOn(reads.today)),
    workout: day === null ? null : await todayWorkout(reads, day, plan.isEasy),
    muscles: await musclesToday(reads, day),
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
  const next = await findNextWorkout(reads, reads.today);
  if (!('template' in next)) return null;
  return { ...(await readDay(reads, next, null)), status: 'today' };
}

async function todayWorkout(reads: Reads, day: StoredDay, isEasy: IsEasy): Promise<TodayWorkout> {
  const planned = await planDay(reads, day, false);
  const lifts = await Promise.all(
    planned.lifts.map(async (lift): Promise<TodayLift> => {
      const { exerciseId } = lift.lift;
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
        insteadOf: null,
        // Choosing one needs the lifter's gear and the movements they avoid, and neither is stored.
        swaps: [],
        stepLbs: stepFor(await reads.units(exerciseId), reads.exercises.getById(exerciseId)),
        last: days.at(-1) ?? null,
        recent: days.filter(({ on }) => on >= from),
        logged: [],
      };
    }),
  );
  return {
    ...planned,
    lifts,
    isShort: false,
    // No coaching rule says which lifts a short day leaves out.
    shortDrops: [],
    plannedSets: day.rows.reduce((sum, { targetSets }) => sum + targetSets, 0),
    lastTime: await lastTimeOf(reads, day, isEasy),
  };
}

/** The newest workout with this name in the same program, before today. */
async function lastTimeOf(
  reads: Reads,
  { template, block }: StoredDay,
  isEasy: IsEasy,
): Promise<PastWorkout | null> {
  const { store } = reads;
  let latest: StoredDay | null = null;
  for (const other of await store.getTrainingBlocksForProgram(block.programId)) {
    for (const week of await store.getTrainingWeeksForBlock(other.id)) {
      for (const one of await store.getWorkoutTemplatesForWeek(week.id)) {
        if (one.id === template.id || nameKey(one.name) !== nameKey(template.name)) continue;
        const day = await readDay(reads, { template: one, block: other }, null);
        if (day.on === null || day.on >= reads.today) continue;
        if (latest === null || day.on > latest.on!) latest = day;
      }
    }
  }
  if (latest === null) return null;
  const on = latest.on!;
  const sessions = await withUnplanned(reads, latest.sessions, on);
  return pastWorkout(reads, { on, name: latest.template.name, sessions }, isEasy);
}

/** Today's planned sets, and the week's done sets with today's still to come. */
async function musclesToday(reads: Reads, day: StoredDay | null): Promise<MuscleToday[]> {
  const catalog = (id: string) => reads.exercises.getById(id);
  const planned = day === null ? [] : todaysMuscles(day.rows, catalog);
  const from = localMidnightIso(mondayOf(reads.today));
  const inWeek = [...(await reads.trainingSessions()).values()].filter(
    ({ startedAt }) => startedAt >= from,
  );
  const sets = (await Promise.all(inWeek.map(({ id }) => reads.setsOfSession(id)))).flat();
  const done = buildMuscleWeekView({ sets, catalog, now: new Date(reads.nowIso) }).muscles;
  const isAhead = day !== null && day.sessions.length === 0;
  return done
    .map(({ muscle, sets: before }) => {
      const today = planned.find((one) => one.muscle === muscle)?.sets ?? 0;
      return { muscle, today, week: before + (isAhead ? today : 0) };
    })
    .filter(({ today, week }) => today > 0 || week > 0)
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
  return [...(await missedNews(reads, plan)), ...backNews(plan, broke), ...blockNews(plan)];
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

function backNews(
  { current }: Plan,
  { phase, gapDays, reasoning }: Parameters<typeof readNews>[2],
): TodayNews[] {
  const isBack = phase === 'in_gap' || phase === 'returning';
  if (!isBack || gapDays === null || current === null) return [];
  const { blockId, endsOn } = blockSummary(current.dated);
  const reasons = [returnNote(reasoning)];
  return [{ kind: 'back_after_break', daysOff: gapDays, blockId, blockEndsOn: endsOn, reasons }];
}

/** Between blocks: the one that ended, or the one that comes next once it has dates. */
function blockNews({ blocks, read }: Plan): TodayNews[] {
  if (read.state !== 'gap') return [];
  const named = (id: string | undefined) => blocks.find(({ block }) => block.id === id);
  const next = named(read.nextBlock?.id);
  if (next !== undefined) return [{ kind: 'next_block_set', block: blockSummary(next) }];
  const ended = named(read.block?.id);
  return ended === undefined ? [] : [{ kind: 'block_finished', block: blockSummary(ended) }];
}
