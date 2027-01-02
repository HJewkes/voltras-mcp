// The made-up workouts that were done, and what can be worked out from them.

import { addDays, daysBetween, mondayOf } from '../dates.js';
import type { TitanMuscleGroup } from '../../../exercises/muscle-map.js';
import {
  chance,
  CURRENT,
  DAYS,
  nowPlan,
  nowReps,
  PAST_BLOCKS,
  pastPlan,
  type BlockSpec,
  type Known,
  type PlanRow,
} from './blocks.js';
import { specFor, type Reps } from './lifts.js';

export interface SessionSet {
  readonly load: number;
  readonly reps: number;
}
export interface Session {
  readonly sessionId: string;
  readonly on: string;
  readonly name: string;
  readonly blockId: string;
  readonly week: number;
  readonly isEasy: boolean;
  readonly minutes: number;
  readonly lifts: readonly { readonly liftId: string; readonly sets: readonly SessionSet[] }[];
}

const SET_SECONDS = 40;
const LIFT_SECONDS = 120;
/** 40 seconds a set, its rest, and two minutes a lift to set up. */
export function minutesOf(rows: readonly { liftId: string; sets: number }[]): number {
  const seconds = rows.reduce((sum, { liftId, sets }) => {
    const rest = specFor(liftId).reps[1] <= 10 ? 120 : 75;
    return sum + LIFT_SECONDS + sets * (SET_SECONDS + rest);
  }, 0);
  return Math.round(seconds / 60);
}

function madeReps(name: string, set: number, [low, high]: Reps): number {
  return Math.max(low, high - Math.round(set * (0.3 + chance(name) * 0.9)));
}

type RepsFor = (row: PlanRow, on: string) => number[];

function sessionOf(
  block: BlockSpec,
  week: number,
  day: (typeof DAYS)[number],
  rows: readonly PlanRow[],
  repsFor: RepsFor,
): Session {
  const on = addDays(block.start, (week - 1) * 7 + day.weekday);
  return {
    ...{ sessionId: `s-${on}`, on, name: day.name, blockId: block.id, week },
    isEasy: week === block.weeks,
    minutes: minutesOf(rows),
    lifts: rows.map((row) => ({
      liftId: row.liftId,
      sets: repsFor(row, on).map((reps) => ({ load: row.load ?? 0, reps })),
    })),
  };
}

const MISSED_SHARE = 0.035;
const weeksOf = (count: number): number[] => Array.from({ length: count }, (_, i) => i + 1);
const pastReps: RepsFor = ({ liftId, sets, reps }, on) =>
  Array.from({ length: sets }, (_, i) => madeReps(on + liftId, i, reps));

const PAST_LOG: readonly Session[] = PAST_BLOCKS.flatMap((block) =>
  weeksOf(block.weeks).flatMap((week) =>
    DAYS.map((day) => sessionOf(block, week, day, pastPlan(block, week, day.key), pastReps)),
  ),
).filter(({ on }) => chance(on) >= MISSED_SHARE);

/** Every workout done by `today`. */
export function logUntil(today: string, weeksDone: number, known: Known): Session[] {
  const now = weeksOf(weeksDone).flatMap((week) =>
    DAYS.map((day) =>
      sessionOf(CURRENT, week, day, nowPlan(week, day.key, known), (row) => nowReps(row, week)),
    ),
  );
  return [...PAST_LOG, ...now].filter(({ on }) => on <= today);
}

/** The most one rep could lift, worked out from a set (Epley). */
export const bestSingle = ({ load, reps }: SessionSet): number =>
  reps <= 1 ? load : load * (1 + reps / 30);

export interface LiftPoint {
  readonly on: string;
  readonly sessionId: string;
  readonly sets: readonly SessionSet[];
  readonly top: SessionSet;
  readonly isEasy: boolean;
  readonly isRecord: boolean;
}

/** One lift's days, oldest first. An easy day is never a record and never beaten by one. */
export function liftPoints(log: readonly Session[], liftId: string): LiftPoint[] {
  let best = 0;
  return log.flatMap(({ on, sessionId, lifts, isEasy }) => {
    const sets = lifts.find((one) => one.liftId === liftId)?.sets ?? [];
    const [first, ...rest] = sets;
    if (first === undefined) return [];
    const top = rest.reduce((a, b) => (bestSingle(b) > bestSingle(a) ? b : a), first);
    const single = bestSingle(top);
    const isRecord = !isEasy && best > 0 && single > best + 0.01;
    if (!isEasy) best = Math.max(best, single);
    return [{ on, sessionId, sets, top, isEasy, isRecord }];
  });
}

/** Newest first. */
export const liftsDone = (log: readonly Session[]): string[] => [
  ...new Set([...log].reverse().flatMap(({ lifts }) => lifts.map(({ liftId }) => liftId))),
];

/** Sets for each muscle. A lift counts once for each muscle it is for. */
export function muscleSets(
  rows: readonly { readonly liftId: string; readonly sets: number }[],
): Map<TitanMuscleGroup, number> {
  const sum = new Map<TitanMuscleGroup, number>();
  for (const { liftId, sets } of rows) {
    for (const muscle of specFor(liftId).muscles) sum.set(muscle, (sum.get(muscle) ?? 0) + sets);
  }
  return sum;
}
export const setsDone = (log: readonly Session[]): { liftId: string; sets: number }[] =>
  log.flatMap(({ lifts }) => lifts.map(({ liftId, sets }) => ({ liftId, sets: sets.length })));
export const inWeek = (log: readonly Session[], monday: string): Session[] =>
  log.filter(({ on }) => mondayOf(on) === monday);

export interface Weighed {
  readonly on: string;
  readonly lbs: number;
}
const WEIGHED_FROM = '2026-01-12';
/** Two weigh-ins a week, up slowly. */
export function weighInsUntil(today: string): Weighed[] {
  const count = Math.floor(daysBetween(WEIGHED_FROM, today) / 3.5) + 1;
  return Array.from({ length: count }, (_, i) => {
    const on = addDays(WEIGHED_FROM, Math.round(i * 3.5));
    const share = daysBetween(WEIGHED_FROM, on) / 364;
    const wave = Math.sin(share * Math.PI * 5) * 0.7;
    const lbs = 177.6 + share * 6.6 + wave + (chance(on) - 0.5) * 1.6;
    return { on, lbs: Math.round(lbs * 10) / 10 };
  }).filter(({ on }) => on <= today);
}
