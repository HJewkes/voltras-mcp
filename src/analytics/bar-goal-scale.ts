// Which load scale a stored goal target on a shared-bar lift was set at (VW-1106).
//
// History reads a bar two units share at the total of both settings. A target derived
// before that read one unit's row, so its numbers are about half the total. Targets
// carry no scale of their own, so the target's own start reading decides: the start set
// is found by its measured time, and the target's start compared with that set read both
// ways.
//
// - `as_read`: not a bar lift, or the start matches the total. Read as every lift is.
// - `per_unit`: the start matches one unit's load and not the total. Its progress is read
//   at one unit's load, as when it was set, so it never reads as met or as a new best.
// - `unresolved`: the start set is gone, has no partner row, or both readings fit. It is
//   shown as recorded with no verdict.
//
// Nothing here sets or suggests a load for a unit.

import { estimateE1RMFromReps } from '@voltras/workout-analytics';

import { barLiftKind } from '../exercises/bar-lift.js';
import {
  asBarEfforts,
  readsAsBarRow,
  statedCardCoupling,
  type BarEffortStore,
} from '../store/bar-efforts.js';
import { countedReps } from '../store/rep-count.js';
import { setPurposeOf } from '../store/set-purpose.js';
import {
  LOCAL_USER_ID,
  type SessionStore,
  type StoredGoalTarget,
  type StoredSet,
  type UnitCoupling,
} from '../store/types.js';

export type GoalTargetScale = 'as_read' | 'per_unit' | 'unresolved';

/** A reading within this share of a value is taken to be that value. */
export const SCALE_MATCH_SHARE = 0.05;

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

type ScaledTarget = Pick<
  StoredGoalTarget,
  'metric' | 'exerciseId' | 'startValue' | 'startMeasuredAt' | 'anchorLoad'
>;

const LIFT_METRICS: readonly StoredGoalTarget['metric'][] = [
  'top_load_at_reps',
  'reps_at_load',
  'e1rm_trend',
];

/**
 * The scale a stored target was set at, read from the store. The one place every goal
 * reader that compares a target with the lift's history asks (VW-1106).
 */
export async function goalTargetScaleFor(
  store: BarEffortStore,
  target: ScaledTarget,
): Promise<GoalTargetScale> {
  const exerciseId = target.exerciseId;
  if (exerciseId === undefined || !LIFT_METRICS.includes(target.metric)) return 'as_read';
  const key = { userId: LOCAL_USER_ID, exerciseId };
  const rows = await store.getSetsForExercise(key);
  return goalTargetScale(target, rows, await statedCardCoupling(store, key));
}

/** The scale `target` was set at, from the lift's own rows. Pure. */
export function goalTargetScale(
  target: ScaledTarget,
  rows: readonly StoredSet[],
  card: UnitCoupling | undefined,
): GoalTargetScale {
  const working = rows.filter((row) => setPurposeOf(row) === 'working');
  if (!working.some((row) => readsAsBarRow(row, card))) return 'as_read';
  const readings = startReadings(target, working, card);
  if (readings === 'not_a_bar_start') return 'as_read';
  if (readings === undefined) return 'unresolved';
  const value = target.metric === 'reps_at_load' ? target.anchorLoad : target.startValue;
  if (value === undefined) return 'unresolved';
  const perUnit = near(value, readings.perUnit);
  const total = near(value, readings.total);
  if (total && !perUnit) return 'as_read';
  return perUnit && !total ? 'per_unit' : 'unresolved';
}

interface StartReadings {
  perUnit: number;
  total: number;
}

/** The target's start read both ways, or why it cannot be. */
function startReadings(
  target: ScaledTarget,
  working: readonly StoredSet[],
  card: UnitCoupling | undefined,
): StartReadings | 'not_a_bar_start' | undefined {
  if (target.metric === 'e1rm_trend') return weekE1rmReadings(target, working, card);
  if (target.metric !== 'top_load_at_reps' && target.metric !== 'reps_at_load') {
    return 'not_a_bar_start';
  }
  const start = working.find((row) => row.endedAt === target.startMeasuredAt);
  if (start === undefined) return undefined;
  if (!readsAsBarRow(start, card)) return 'not_a_bar_start';
  const effort = effortHolding(start, working, card);
  if (effort?.weightLbs === undefined || start.weightLbs === undefined) return undefined;
  return { perUnit: start.weightLbs, total: effort.weightLbs };
}

/** The best e1RM in the target's start week, from the unit rows and from the efforts. */
function weekE1rmReadings(
  target: ScaledTarget,
  working: readonly StoredSet[],
  card: UnitCoupling | undefined,
): StartReadings | 'not_a_bar_start' | undefined {
  const from = Date.parse(target.startMeasuredAt);
  const inWeek = working.filter((row) => {
    const at = Date.parse(row.startedAt);
    return at >= from && at < from + WEEK_MS;
  });
  if (inWeek.length === 0) return undefined;
  if (!inWeek.some((row) => readsAsBarRow(row, card))) return 'not_a_bar_start';
  const perUnit = bestE1rm(inWeek);
  const total = bestE1rm(asBarEfforts(inWeek, card).sets);
  return perUnit === undefined || total === undefined ? undefined : { perUnit, total };
}

function effortHolding(
  row: StoredSet,
  working: readonly StoredSet[],
  card: UnitCoupling | undefined,
): StoredSet | undefined {
  if (row.bilateralGroupId === undefined) return undefined;
  const group = working.filter((other) => other.bilateralGroupId === row.bilateralGroupId);
  return asBarEfforts(group, card).sets[0];
}

function bestE1rm(sets: readonly StoredSet[]): number | undefined {
  const values = sets.flatMap((set) => {
    const reps = countedReps(set);
    if (set.weightLbs === undefined || !Number.isFinite(set.weightLbs) || reps <= 0) return [];
    return [estimateE1RMFromReps(set.weightLbs, reps).e1RM];
  });
  return values.length === 0 ? undefined : Math.max(...values);
}

function near(value: number, reading: number): boolean {
  return Math.abs(value - reading) <= SCALE_MATCH_SHARE * Math.abs(reading);
}

export const BAR_TOTAL_NOTE =
  'Loads in this target are the total on the bar, both cables together, as history shows ' +
  'them. Each unit is set to its share: two units at 40 lb is 80 lb.';

/**
 * The note a proposed lift target on a shared bar carries, so its number is never read as
 * one unit's setting (VW-1106). `undefined` for any other lift.
 */
export async function barTotalNoteFor(
  store: Partial<Pick<SessionStore, 'listExerciseSetups'>>,
  metric: string,
  exerciseId: string | null,
): Promise<string | undefined> {
  if (exerciseId === null || !(LIFT_METRICS as readonly string[]).includes(metric)) {
    return undefined;
  }
  const card = await statedCardCoupling(store, { userId: LOCAL_USER_ID, exerciseId });
  const bar = card === 'rigid' || (card === undefined && barLiftKind(exerciseId) !== null);
  return bar ? BAR_TOTAL_NOTE : undefined;
}
