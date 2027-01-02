// Dresses the year's bare rows for a screen: names, what each load counts, and whether it is
// settled, an estimate or still to find.

import type { LoadSource } from '../../../coaching/types.js';
import { addDays } from '../dates.js';
import type {
  Attendance,
  BlockSummary,
  DoneSet,
  FreeDay,
  LiftDay,
  LiftGain,
  MuscleSets,
  PastWorkout,
  PastWorkoutSummary,
  PlanDay,
  PlanLift,
  PlanLoad,
  PlanWeek,
  SwapOption,
} from '../types.js';
import { oldLoad, rowIdOf } from './basis.js';
import type { PlanRow } from './blocks.js';
import { because } from './reasons.js';
import { carriedLoad, DEFAULT_ANSWERS, usable } from './draft.js';
import { lbsOf, liftFor, specFor } from './lifts.js';
import {
  bestSingle,
  inWeek,
  liftPoints,
  minutesOf,
  muscleSets,
  setsDone,
  type LiftPoint,
  type Session,
  type SessionSet,
} from './log.js';
import type { TitanMuscleGroup } from '../../../exercises/muscle-map.js';
import type { Year, YearBlock, YearDay, YearWeek } from './year.js';

type Log = readonly Session[];

const TOP_SET_RIR = 3;
export const FIND_IT: PlanLoad = { kind: 'find_it', start: null, topSetRir: TOP_SET_RIR };

/** The sets behind a load: the last ones before the day it is for. */
function sourceOf({ liftId, rule, load }: PlanRow, on: string, log: Log): LoadSource {
  const last = liftPoints(log, liftId)
    .filter((point) => point.on < on)
    .at(-1);
  return { rule, on: last?.on ?? on, liftedLbs: last?.top.load ?? load ?? 0 };
}

export function dressLoad(row: PlanRow, on: string, log: Log): PlanLoad {
  const { liftId, load, state } = row;
  if (load === null) return state === 'estimate' ? { kind: 'after_week_one' } : FIND_IT;
  const lbs = lbsOf(liftId, load);
  if (state === 'estimate') return { kind: 'projected', ...lbs };
  if (state === 'chosen') return { kind: 'chosen', ...lbs };
  return { kind: 'known', ...lbs, from: sourceOf(row, on, log) };
}

export function dressRow(row: PlanRow, rowId: string, on: string, log: Log): PlanLift {
  const { liftId, sets, reps, since, reason } = row;
  const [repsLow, repsHigh] = reps;
  const load = dressLoad(row, on, log);
  return { rowId, lift: liftFor(liftId), sets, repsLow, repsHigh, load, since, reason };
}

/** A row of the plan itself, which in an old plan may not say what its weight counts. */
export function dressPlanned(
  row: PlanRow,
  { rowId, on }: { rowId: string; on: string },
  { log, given }: Pick<Year, 'log' | 'given'>,
): PlanLift {
  const dressed = dressRow(row, rowId, on, log);
  return { ...dressed, load: oldLoad(row, rowId, given) ?? dressed.load };
}

export function dressDay(day: YearDay, year: Year): PlanDay {
  const { rows, ...rest } = day;
  const done = year.log.find(({ sessionId }) => sessionId === day.sessionId);
  return {
    ...rest,
    minutes: done?.minutes ?? minutesOf(rows),
    lifts: rows.map((row) =>
      dressPlanned(row, { rowId: rowIdOf(day, row.liftId), on: day.on }, year),
    ),
  };
}
export const dressWeek = (week: YearWeek, year: Year): PlanWeek => ({
  ...week,
  days: week.days.map((day) => dressDay(day, year)),
  muscles: weekMuscles(week, week.startsOn, year).sort(
    (a, b) => (b.planned ?? 0) - (a.planned ?? 0),
  ),
});

/** Sets done and planned for each muscle in the week from `monday`. No plan: `undefined`. */
export function weekMuscles(
  plan: YearWeek | undefined,
  monday: string,
  { log }: Pick<Year, 'log'>,
): MuscleSets[] {
  const days = (plan?.days ?? []).filter(({ status }) => status !== 'skipped');
  const planned = muscleSets(days.flatMap(({ rows }) => rows));
  const done = muscleSets(setsDone(inWeek(log, monday)));
  return [...new Set([...planned.keys(), ...done.keys()])].map((muscle) => ({
    muscle,
    done: done.get(muscle) ?? 0,
    planned: plan === undefined ? null : (planned.get(muscle) ?? 0),
  }));
}
export const mostFirst = (sets: Map<TitanMuscleGroup, number>) =>
  [...sets].map(([muscle, count]) => ({ muscle, sets: count })).sort((a, b) => b.sets - a.sets);
export function summaryOf({ weeks: _weeks, ...block }: YearBlock): BlockSummary {
  return block;
}

export const dressSet = (liftId: string, { load, reps }: SessionSet): DoneSet => ({
  reps,
  load: load === 0 ? null : lbsOf(liftId, load),
  repsLeft: null,
});
export const dressPoint = (liftId: string, point: LiftPoint): LiftDay => ({
  on: point.on,
  sessionId: point.sessionId,
  sets: point.sets.map((set) => dressSet(liftId, set)),
  top: point.top.load === 0 ? null : dressSet(liftId, point.top),
  bestSingle: singleOf(liftId, point),
  isEasy: point.isEasy,
  isRecord: point.isRecord,
});
const singleOf = (liftId: string, { top }: LiftPoint) =>
  top.load === 0 ? null : lbsOf(liftId, Math.round(bestSingle(top)));
export const liftDays = (log: Log, liftId: string): LiftDay[] =>
  liftPoints(log, liftId).map((point) => dressPoint(liftId, point));

function partOf(name: string): PastWorkoutSummary['part'] {
  if (name.startsWith('Upper')) return 'upper';
  if (name.startsWith('Lower')) return 'lower';
  return name.startsWith('Whole body') ? 'full' : null;
}
export const sessionSummary = (session: Session): PastWorkoutSummary => {
  const { sessionId, on, name, minutes, isEasy, lifts } = session;
  const sets = lifts.reduce((sum, one) => sum + one.sets.length, 0);
  return { sessionId, on, name, part: partOf(name), minutes, isEasy, sets };
};
function workOf({ lifts }: Session): Pick<PastWorkout, 'reps' | 'liftedLbs'> {
  const sets = lifts.flatMap(({ liftId, sets: done }) => {
    const each = specFor(liftId).kind === 'pair' ? 2 : 1;
    return done.map(({ load, reps }) => ({ reps, load, lbs: load * reps * each }));
  });
  const reps = sets.reduce((sum, one) => sum + one.reps, 0);
  const isKnown = sets.every(({ load }) => load > 0);
  return { reps, liftedLbs: isKnown ? sets.reduce((sum, one) => sum + one.lbs, 0) : null };
}
export const dressSession = (session: Session): PastWorkout => ({
  ...sessionSummary(session),
  ...workOf(session),
  lifts: session.lifts.map(({ liftId, sets }) => ({
    lift: liftFor(liftId),
    sets: sets.map((set) => dressSet(liftId, set)),
  })),
});

export function attendanceOf(
  log: Log,
  days: readonly YearDay[],
  range: { startsOn: string; endsOn: string },
): Attendance {
  const done = log.filter(({ on }) => on >= range.startsOn && on <= range.endsOn);
  const sets = done.reduce((sum, one) => sum + sessionSummary(one).sets, 0);
  return { done: done.length, planned: days.length, sets };
}

/** What a block gave each lift in it, the big lifts first. Easy days are left out. */
export function gainsOf({ startsOn, endsOn, weeks }: YearBlock, log: Log): LiftGain[] {
  const ids = [
    ...new Set(weeks.flatMap(({ days }) => days.flatMap(({ rows }) => rows.map((r) => r.liftId)))),
  ];
  return ids
    .sort((a, b) => specFor(a).reps[1] - specFor(b).reps[1])
    .map((id) => {
      const points = liftPoints(log, id).filter(
        ({ on, isEasy }) => !isEasy && on >= startsOn && on <= endsOn,
      );
      const best = [...points].sort((a, b) => bestSingle(b.top) - bestSingle(a.top))[0];
      const dressed = (point: LiftPoint | undefined): DoneSet | null =>
        point === undefined ? null : dressSet(id, point.top);
      return { lift: liftFor(id), first: dressed(points[0]), best: dressed(best), reason: null };
    });
}

export function swapsFor(liftId: string, year: Year): SwapOption[] {
  const answers = year.given.block ?? DEFAULT_ANSWERS;
  return specFor(liftId)
    .swaps.filter(([id]) => usable(id, answers) === id)
    .map(([id, why]) => ({
      lift: liftFor(id),
      reason: because('swap_fits', why),
      load: swapLoad(id, year.log),
    }));
}
function swapLoad(id: string, log: Log): PlanLoad {
  const lbs = carriedLoad(log, id);
  const last = liftPoints(log, id).at(-1);
  if (lbs === null || last === undefined) return FIND_IT;
  const from = { rule: 'last_working_sets', on: last.on, liftedLbs: last.top.load } as const;
  return { kind: 'known', ...lbsOf(id, lbs), from };
}

const musclesOf = ({ rows }: YearDay): Set<string> => new Set(muscleSets(rows).keys());

/** Days of the week with nothing on them, from today on. One beside the same muscles goes last. */
export function freeDaysFor(day: YearDay, week: YearWeek, today: string): FreeDay[] {
  const others = week.days.filter((one) => one.dayId !== day.dayId && one.status !== 'skipped');
  const mine = musclesOf(day);
  const neighbour = (on: string): string | null =>
    others.find(
      (one) =>
        (one.on === addDays(on, 1) || one.on === addDays(on, -1)) &&
        [...musclesOf(one)].some((muscle) => mine.has(muscle)),
    )?.name ?? null;
  return Array.from({ length: 7 }, (_, i) => addDays(week.startsOn, i))
    .filter((on) => on >= today && !others.some((one) => one.on === on))
    .filter((on) => day.status === 'skipped' || on !== day.on)
    .map((on) => ({ on, nextTo: neighbour(on) }))
    .sort((a, b) => Number(a.nextTo !== null) - Number(b.nextTo !== null));
}
