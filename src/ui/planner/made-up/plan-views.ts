// What Today and Program read.

import { shortDay } from '../../../coaching/short-day.js';
import type { CoachPriority } from '../../../coaching/types.js';
import type { TitanMuscleGroup } from '../../../exercises/muscle-map.js';
import type { UnitsJoined } from '../../../plan/units-joined.js';
import { addDays, daysBetween, mondayOf } from '../dates.js';
import type {
  BlockView,
  BodyweightNow,
  MuscleToday,
  PlannerRead,
  ProgramView,
  ReviewNews,
  SinceLast,
  TodayLift,
  TodayNews,
  TodayView,
  TodayWorkout,
  WeighIn,
  WorkoutView,
} from '../types.js';
import { HELD, NO_EDITS, type DayEdits } from './answers.js';
import { rowIdOf, unsaidRows } from './basis.js';
import { CHANGES, type PlanRow } from './blocks.js';
import { because } from './reasons.js';
import { carriedLoad } from './draft.js';
import {
  attendanceOf,
  dressDay,
  dressPlanned,
  dressSession,
  dressWeek,
  freeDaysFor,
  gainsOf,
  liftDays,
  summaryOf,
  swapsFor,
} from './dress.js';
import { liftFor, readAsFor, specFor } from './lifts.js';
import { inWeek, liftPoints, minutesOf, muscleSets, setsDone, weighInsUntil } from './log.js';
import {
  WAY_BACK,
  weekWith,
  type Year,
  type YearBlock,
  type YearDay,
  type YearWeek,
} from './year.js';

export const found = <V>(view: V): PlannerRead<V> => ({ kind: 'found', view });
export const NONE = { kind: 'none' } as const;

// --- today's workout, with today's changes ---

const PUT_FIRST: readonly CoachPriority[] = [
  { kind: 'muscle', ref: HELD.ref, level: 'specialize', blocksHeld: HELD.blocks },
];

function shortRows(rows: readonly PlanRow[]) {
  const lifts = rows.map((row) => ({
    row,
    ...{ exerciseId: row.liftId, muscles: specFor(row.liftId).muscles, isBegun: false },
  }));
  return shortDay(lifts, PUT_FIRST);
}

function swappedRow(row: PlanRow, to: string, { log }: Year): PlanRow {
  const load = carriedLoad(log, to);
  const instead = `In for ${liftFor(row.liftId).name}, today only.`;
  const text = load === null ? `${instead} You'll find the weight as you go.` : instead;
  return {
    ...row,
    ...{ liftId: to, reps: specFor(to).reps, load, state: 'settled', rule: 'last_working_sets' },
    since: { kind: 'not_known' },
    reason: because('swapped_today', text),
  };
}

/** What the lifter set for today, against the last time. */
function sinceLastTime(row: PlanRow, { log, today }: Year): SinceLast {
  const last = liftPoints(log, row.liftId)
    .filter(({ on, isEasy }) => on < today && !isEasy)
    .at(-1);
  if (last === undefined || row.load === null) return { kind: 'not_known' };
  const byLbs = row.load - last.top.load;
  if (byLbs !== 0) return { kind: 'load', byLbs };
  const by = row.sets - last.sets.length;
  return by === 0 ? { kind: 'same' } : { kind: 'sets', by };
}

function todayRow(row: PlanRow, rowId: string, edits: DayEdits, year: Year): PlanRow {
  const to = edits.swaps[rowId];
  const base = to === undefined ? row : swappedRow(row, to, year);
  const sets = edits.sets[rowId];
  const chosen = edits.loads[rowId];
  if (sets === undefined && chosen === undefined) return base;
  const load = chosen === undefined ? {} : ({ load: chosen.lbs, state: 'chosen' } as const);
  const edited = { ...base, sets: sets ?? base.sets, ...load };
  return { ...edited, since: sinceLastTime(edited, year) };
}

/** Only its bar lifts are on two units. */
export const joinedFor = (liftId: string, { given }: Year): UnitsJoined | null =>
  readAsFor(liftId).scale === 'bar_total' ? (given.joined[liftId] ?? 'one_bar') : null;

const RECENT_DAYS = 84;
function todayLift(planned: PlanRow, day: YearDay, edits: DayEdits, year: Year): TodayLift {
  const rowId = rowIdOf(day, planned.liftId);
  const row = todayRow(planned, rowId, edits, year);
  const days = liftDays(year.log, row.liftId).filter(({ on }) => on < year.today);
  return {
    ...dressPlanned(row, { rowId, on: day.on }, year),
    insteadOf: row.liftId === planned.liftId ? null : liftFor(planned.liftId),
    swaps: swapsFor(planned.liftId, year),
    joined: joinedFor(row.liftId, year),
    stepLbs: specFor(row.liftId).step,
    last: days.at(-1) ?? null,
    recent: days.filter(({ on }) => on >= addDays(year.today, -RECENT_DAYS)),
    logged: edits.logged[rowId] ?? [],
  };
}

function todayWorkout(day: YearDay, year: Year): TodayWorkout {
  const edits = year.given.days[day.dayId] ?? NO_EDITS;
  const { drops, reason } = shortRows(day.rows);
  const isLeft = (row: PlanRow): boolean => drops.every((drop) => drop.row !== row);
  const rows = edits.isShort ? day.rows.filter(isLeft) : day.rows;
  const lifts = rows.map((row) => todayLift(row, day, edits, year));
  const counted = lifts.map(({ lift, sets }) => ({ liftId: lift.exerciseId, sets }));
  const isDone = edits.isFinished || lifts.every(({ logged, sets }) => logged.length >= sets);
  const last = year.log.filter((one) => one.name === day.name && one.on < year.today).at(-1);
  return {
    ...dressDay(day, year),
    lifts,
    ...(isDone ? { status: 'done' } : {}),
    minutes: minutesOf(counted),
    isShort: edits.isShort,
    shortDrops: drops.map(({ row }) => liftFor(row.liftId)),
    shortReason: reason,
    plannedSets: day.rows.reduce((sum, { sets }) => sum + sets, 0),
    lastTime: last === undefined ? null : dressSession(last),
  };
}

// --- the rest of Today ---

function musclesToday(workout: TodayWorkout | null, year: Year): MuscleToday[] {
  const rows = (workout?.lifts ?? []).map(({ lift, sets }) => ({ liftId: lift.exerciseId, sets }));
  const today = muscleSets(rows);
  const toCome = (weekWith(year.current, year.today)?.days ?? [])
    .filter(({ status }) => status === 'planned')
    .flatMap(({ rows: planned }) => planned);
  const done = setsDone(inWeek(year.log, mondayOf(year.today)));
  const others = muscleSets([...done, ...toCome]);
  const sum = (muscle: TitanMuscleGroup): number =>
    (today.get(muscle) ?? 0) + (others.get(muscle) ?? 0);
  return [...new Set([...today.keys(), ...others.keys()])]
    .map((muscle) => ({ muscle, today: today.get(muscle) ?? 0, week: sum(muscle) }))
    .sort((a, b) => b.today - a.today || b.week - a.week);
}

function missedNews(day: YearDay, week: YearWeek, year: Year): TodayNews {
  const counted = week.days.filter(({ status }) => status !== 'skipped').flatMap((d) => d.rows);
  const all = muscleSets(counted);
  const [worst] = [...muscleSets(day.rows)].sort((a, b) => b[1] - a[1]);
  const planned = worst === undefined ? 0 : (all.get(worst[0]) ?? 0);
  return {
    kind: 'missed_day',
    day: dressDay(day, year),
    freeDays: freeDaysFor(day, week, year.today),
    skipCosts: worst === undefined ? null : { muscle: worst[0], planned, left: planned - worst[1] },
  };
}

function backNews({ log, today, current }: Year): TodayNews {
  const last = log.at(-1)?.on ?? today;
  return {
    kind: 'back_after_break',
    daysOff: daysBetween(last, today),
    blockId: current.blockId,
    blockEndsOn: current.endsOn,
    reasons: [
      WAY_BACK,
      because('return_effort', 'Stop with about 5 reps left in you.'),
      because('climb_next_week', 'Next week climbs halfway back.'),
    ],
  };
}

function endNews({ given, current, blocks }: Year): TodayNews {
  const next = blocks.at(-1);
  if (given.approved === null || next === undefined) {
    return { kind: 'block_finished', block: summaryOf(current) };
  }
  return { kind: 'next_block_set', block: summaryOf(next) };
}

function newsOf(year: Year): TodayNews[] {
  const { day, given, current, today } = year;
  const week = weekWith(current, today);
  const days = week?.days ?? [];
  const missed = days.filter(({ status }) => status === 'missed');
  const changed = days.filter(({ dayId }) => given.moves[dayId] !== undefined);
  return [
    ...(day === 'back' ? [backNews(year)] : []),
    ...(day === 'end' ? [endNews(year)] : []),
    ...(week === undefined ? [] : missed.map((one) => missedNews(one, week, year))),
    ...changed.map((one): TodayNews => ({ kind: 'day_changed', day: dressDay(one, year) })),
  ];
}

export function reviewNews({ day, given }: Year): PlannerRead<ReviewNews> {
  if (day !== 'rest') return NONE;
  return found(
    given.isWeekSettled
      ? { kind: 'review_done', week: 2 }
      : { kind: 'review_due', week: 2, changes: CHANGES.length },
  );
}

/** The lifter's own weigh-in stands in for a made-up one on the same day. */
export function weighInsOf({ today, given }: Year): WeighIn[] {
  const own = given.weighed.filter(({ on }) => on <= today);
  const rest = weighInsUntil(today).filter(({ on }) => !own.some((one) => one.on === on));
  return [...rest, ...own].sort((a, b) => a.on.localeCompare(b.on));
}

export function bodyweightNow(year: Year): BodyweightNow {
  const { today, given } = year;
  const rows = weighInsOf(year);
  const week = rows.filter(({ on }) => on >= mondayOf(today));
  const sum = week.reduce((total, { lbs }) => total + lbs, 0);
  return {
    today: given.weighed.find(({ on }) => on === today) ?? null,
    last: rows.at(-1) ?? null,
    weekAverageLbs: week.length === 0 ? null : Math.round((sum / week.length) * 10) / 10,
  };
}

const allDays = ({ blocks }: Year): YearDay[] =>
  blocks.flatMap(({ weeks }) => weeks.flatMap(({ days }) => days));

export function todayIn(year: Year): YearDay | undefined {
  return allDays(year).find(({ on, status }) => on === year.today && status === 'today');
}

export function todayView(year: Year): TodayView {
  const { today, current } = year;
  const day = todayIn(year);
  const workout = day === undefined ? null : todayWorkout(day, year);
  const week = weekWith(current, today);
  const next = allDays(year)
    .filter(({ on, status }) => on > today && status === 'planned')
    .sort((a, b) => a.on.localeCompare(b.on))[0];
  return {
    today,
    news: newsOf(year),
    workout,
    muscles: musclesToday(workout, year),
    week: week === undefined ? null : dressWeek(week, year),
    next: next === undefined ? null : dressDay(next, year),
    bodyweight: bodyweightNow(year),
  };
}

// --- Program ---

export const programView = ({ today, blocks }: Year): ProgramView => ({
  today,
  blocks: blocks.map(summaryOf),
});

export function blockView(blockId: string, year: Year): PlannerRead<BlockView> {
  const block = year.blocks.find((one) => one.blockId === blockId);
  if (block === undefined) return NONE;
  return found({
    today: year.today,
    block: summaryOf(block),
    weeks: block.weeks.map((week) => dressWeek(week, year)),
    result: block.status === 'done' ? resultOf(block, year) : null,
  });
}
export const resultOf = (block: YearBlock, { log }: Year) => ({
  attendance: attendanceOf(
    log,
    block.weeks.flatMap(({ days }) => days),
    block,
  ),
  gains: gainsOf(block, log),
});

/** Where a planned day sits. */
export function placeOf(dayId: string, { blocks }: Year) {
  for (const block of blocks) {
    for (const week of block.weeks) {
      const day = week.days.find((one) => one.dayId === dayId);
      if (day !== undefined) return { block, week, day };
    }
  }
  return null;
}

export function workoutView(dayId: string, year: Year): PlannerRead<WorkoutView> {
  const place = placeOf(dayId, year);
  if (place === null) return NONE;
  const { block, week, day } = place;
  const done = year.log.find(({ sessionId }) => sessionId === day.sessionId);
  return found({
    today: year.today,
    block: summaryOf(block),
    week: dressWeek(week, year),
    day: dressDay(day, year),
    done: done === undefined ? null : dressSession(done),
    freeDays: day.status === 'done' ? [] : freeDaysFor(day, week, year.today),
    unsaid: unsaidRows(year),
  });
}
