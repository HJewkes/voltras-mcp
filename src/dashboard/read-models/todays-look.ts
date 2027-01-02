// What the start screen shows beside today's list: the muscles it trains, this workout last time,
// and each lift's own last time and load over the weeks. A part the store does not hold is null.
//
// Nothing is worked out in a new way here. The muscles are the plan page's target muscles, the
// totals are the session summary's, and the weekly loads are `history.trend`'s.

import type { TitanMuscleGroup } from '../../exercises/muscle-map.js';
import { log } from '../../logger.js';
import type { LiftUnits } from '../../plan/lift-units.js';
import type { ServerState } from '../../state/server-state.js';
import { rowOrLoggedReps } from '../../store/rep-count.js';
import { setPurposeOf } from '../../store/set-purpose.js';
import {
  type StoredPlannedExercise,
  type StoredSet,
  type StoredWorkoutTemplate,
} from '../../store/types.js';
import { computeHistoryTrend } from '../../tools/metrics-tools.js';
import { titanMusclesFor, type MuscleCatalogLookup } from './muscle-set-scope.js';
import { readExerciseTotals } from './session-totals.js';

export interface TodaysMuscle {
  muscle: TitanMuscleGroup;
  /** Planned sets of the lifts that target it. A lift with two targets counts in both. */
  sets: number;
}

export interface LastTime {
  startedAt: string;
  sets: number;
  reps: number;
  /** Null when no set gives a load. */
  volumeLbs: number | null;
  /** Sets the volume leaves out, because a load is not on record. */
  leftOutSets: number;
}

export interface LiftHistory {
  /** The loads are both units of a bar added. */
  isBarTotal: boolean;
  /** The heaviest working load of each week trained, oldest first. */
  weeks: { startsAt: string; lbs: number }[];
  last: LastTime | null;
}

export interface TodaysLook {
  muscles: TodaysMuscle[];
  lastTime: LastTime | null;
}

/** The weeks of load the trend goes back, as the body page's fit does. */
const TREND_WEEKS = 12;
const WEEK_MS = 7 * 86_400_000;

export async function readTodaysLook(
  state: ServerState,
  template: StoredWorkoutTemplate,
  programId: string,
  rows: readonly StoredPlannedExercise[],
): Promise<TodaysLook> {
  const lastTime = await orNull('last time', () => readLastTime(state, template, programId));
  return { muscles: todaysMuscles(rows, (id) => state.exercises.getById(id)), lastTime };
}

/** `lastRows` are the working sets of the lift's last session. */
export async function readLiftHistory(
  state: ServerState,
  exerciseId: string,
  units: LiftUnits,
  lastRows: readonly StoredSet[],
): Promise<LiftHistory> {
  const weeks = await orNull('a trend', () => readWeeks(state, exerciseId, lastRows));
  const last = await orNull("a lift's last time", () => lastTimeOf(state, lastRows));
  return { isBarTotal: units === 'shared_bar', weeks: weeks ?? [], last };
}

/** One part that cannot be read does not take the list with it. */
async function orNull<T>(part: string, read: () => Promise<T | null>): Promise<T | null> {
  try {
    return await read();
  } catch (err) {
    log.warn(`today's workout: ${part} could not be read`, err);
    return null;
  }
}

/** Most sets first. */
export function todaysMuscles(
  rows: readonly Pick<StoredPlannedExercise, 'exerciseId' | 'targetSets'>[],
  catalog: MuscleCatalogLookup,
): TodaysMuscle[] {
  const sets = new Map<TitanMuscleGroup, number>();
  for (const { exerciseId, targetSets } of rows) {
    for (const muscle of titanMusclesFor(exerciseId, catalog)) {
      sets.set(muscle, (sets.get(muscle) ?? 0) + targetSets);
    }
  }
  return [...sets]
    .map(([muscle, count]) => ({ muscle, sets: count }))
    .sort((a, b) => b.sets - a.sets);
}

/** The newest session of a workout with this name in the same program. */
async function readLastTime(
  state: ServerState,
  { id, name }: StoredWorkoutTemplate,
  programId: string,
): Promise<LastTime | null> {
  const { store } = state;
  let latest: { startedAt: string; sets: StoredSet[] } | null = null;
  for (const block of await store.getTrainingBlocksForProgram(programId)) {
    for (const week of await store.getTrainingWeeksForBlock(block.id)) {
      for (const other of await store.getWorkoutTemplatesForWeek(week.id)) {
        if (other.id === id || nameKey(other.name) !== nameKey(name)) continue;
        const sets = await workingSetsOf(state, other.id);
        const startedAt = startOf(sets);
        if (startedAt === undefined) continue;
        if (latest === null || startedAt > latest.startedAt) latest = { startedAt, sets };
      }
    }
  }
  return latest && lastTimeOf(state, latest.sets);
}

const startOf = (sets: readonly StoredSet[]): string | undefined =>
  sets.map((set) => set.startedAt).sort()[0];

async function lastTimeOf(
  state: ServerState,
  sets: readonly StoredSet[],
): Promise<LastTime | null> {
  const startedAt = startOf(sets);
  return startedAt === undefined ? null : { startedAt, ...(await totalsOf(state, sets)) };
}

export const nameKey = (name: string): string => name.trim().toLowerCase();

/** Two units log a session each, so a workout can have more than one. */
async function workingSetsOf({ store }: ServerState, templateId: string): Promise<StoredSet[]> {
  const links = await store.getAssignmentsForTemplate(templateId);
  const sessionIds = [...new Set(links.map(({ sessionId }) => sessionId))];
  const sets = await Promise.all(sessionIds.map((id) => store.getSetsForSession(id)));
  return sets
    .flat()
    .filter(
      (set) =>
        set.lifter === undefined && setPurposeOf(set) === 'working' && rowOrLoggedReps(set) > 0,
    );
}

async function totalsOf(
  { store }: ServerState,
  sets: readonly StoredSet[],
): Promise<Omit<LastTime, 'startedAt'>> {
  const total = { sets: 0, reps: 0, volumeLbs: null as number | null, leftOutSets: 0 };
  for (const id of new Set(sets.map((set) => set.exerciseId ?? null))) {
    const own = sets.filter((set) => (set.exerciseId ?? null) === id);
    const lift = await readExerciseTotals(store, id, own);
    total.sets += lift.setCount;
    total.reps += lift.totalReps;
    total.leftOutSets += lift.unloadedSetCount + lift.oneUnitMissingCount;
    if (lift.volumeLbs !== null) total.volumeLbs = (total.volumeLbs ?? 0) + lift.volumeLbs;
  }
  return total;
}

async function readWeeks(
  state: ServerState,
  exerciseId: string,
  lastRows: readonly StoredSet[],
): Promise<LiftHistory['weeks']> {
  // `history.trend` calls a lift not done in the window an error, and here it is an empty chart.
  const from = new Date(Date.now() - TREND_WEEKS * WEEK_MS).toISOString();
  if (!lastRows.some(({ startedAt }) => startedAt >= from)) return [];
  const options = { exerciseId, metric: 'topLoad', weeks: TREND_WEEKS } as const;
  const { series } = await computeHistoryTrend(state, options);
  return series.map(({ ts, value }: { ts: string; value: number }) => ({
    startsAt: ts,
    lbs: value,
  }));
}
