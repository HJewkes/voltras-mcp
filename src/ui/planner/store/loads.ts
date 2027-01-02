// What a stored number of pounds counts (VW-1298). A plan row or a set that does not say is
// `unclear` or null here. It is never read as one or the other: a wrong reading can double what a
// person lifts.

import { BARBELL_STEP_LBS, DUMBBELL_STEP_LBS } from '../../../analytics/rir-effort-gate.js';
import type { Exercise } from '../../../exercises/exercise-service.js';
import type { Load, LoadScale } from '../../../coaching/types.js';
import { barLiftKind } from '../../../exercises/bar-lift.js';
import { defaultLoadBasis } from '../../../exercises/load-basis.js';
import { isFreeWeight, type LiftUnits } from '../../../plan/lift-units.js';
import { eachDumbbell } from '../../../plan/planned-scale.js';
import { isLoggedSet } from '../../../store/rep-count.js';
import type { SetHead, StoredPlannedExercise } from '../../../store/types.js';
import { DEFAULT_STEP_LBS } from '../../../voice/weight-command.js';
import type { PlanLoad, ReadAs, ReadLbs } from '../types.js';

export const EACH_UNIT: ReadAs = { scale: 'each_unit', reads: 'each_unit' };
const BAR_TOTAL: ReadAs = { scale: 'bar_total', reads: 'bar_total' };
const EACH_DUMBBELL: ReadAs = { scale: 'free_weight', reads: 'each_dumbbell' };
const WHOLE_WEIGHT: ReadAs = { scale: 'free_weight', reads: 'whole_weight' };

type WeightRow = Pick<
  StoredPlannedExercise,
  'targetWeightLbs' | 'targetWeightScale' | 'targetLoadBasis' | 'loadReason'
>;

/** Null: nobody said, and more than one meaning fits. */
function readingOf(
  { targetWeightScale: scale, targetLoadBasis: basis }: WeightRow,
  units: LiftUnits,
  exercise: Exercise | undefined,
): ReadAs | null {
  if (isFreeWeight(units) && exercise !== undefined) {
    if (defaultLoadBasis(exercise) !== 'dumbbell_each') return WHOLE_WEIGHT;
    return basis === undefined ? null : EACH_DUMBBELL;
  }
  if (scale !== undefined) return scale === 'bar_total' ? BAR_TOTAL : EACH_UNIT;
  return units === 'one_unit' ? EACH_UNIT : null;
}

/** `isLater`: the row's week has not begun, so its number is an estimate. */
export function plannedLoad(
  row: WeightRow,
  units: LiftUnits,
  { exercise, isLater }: { exercise: Exercise | undefined; isLater: boolean },
): PlanLoad {
  const lbs = eachDumbbell(row).targetWeightLbs;
  if (lbs === undefined) return { kind: 'not_set' };
  const reading = readingOf(row, units, exercise);
  if (reading === null) {
    const asks = units === 'two_dumbbells' ? 'each_or_pair' : 'each_or_total';
    return { kind: 'unclear', lbs, asks };
  }
  if (isLater) return { kind: 'projected', lbs, ...reading };
  const from = row.loadReason?.from;
  return from === undefined
    ? { kind: 'chosen', lbs, ...reading }
    : { kind: 'known', lbs, ...reading, from };
}

/** What a set's load counts. Two units' rows on one bar are already one effort here. */
export function doneLoad(set: SetHead, exercise: Exercise | undefined): ReadLbs | null {
  if (set.weightLbs === undefined) return null;
  const lbs = set.weightLbs;
  if (!isLoggedSet(set)) return { lbs, ...(set.coupling === 'rigid' ? BAR_TOTAL : EACH_UNIT) };
  if (set.loadBasis === 'dumbbell_each') return { lbs, ...EACH_DUMBBELL };
  const isPair = exercise !== undefined && defaultLoadBasis(exercise) === 'dumbbell_each';
  return set.loadBasis === undefined && isPair ? null : { lbs, ...WHOLE_WEIGHT };
}

/** A load from a coaching rule, with what its number counts. */
export function ruleLoad(load: Load, exercise: Exercise | undefined): PlanLoad {
  if (load.kind !== 'known' && load.kind !== 'projected') return load;
  return { ...load, ...ruleReading(load.scale, exercise) } as PlanLoad;
}

export function ruleReading(scale: LoadScale, exercise: Exercise | undefined): ReadAs {
  if (scale === 'bar_total') return BAR_TOTAL;
  if (scale === 'each_unit') return EACH_UNIT;
  const isPair = exercise !== undefined && defaultLoadBasis(exercise) === 'dumbbell_each';
  return isPair ? EACH_DUMBBELL : WHOLE_WEIGHT;
}

/** Whether a load the lifter chose means what this lift's loads mean, and can be set. */
export function fitsLift(
  { lbs, scale, reads }: ReadLbs,
  units: LiftUnits,
  exercise: Exercise | undefined,
): boolean {
  const allowed = scalesOf(units, exercise).map((one) => ruleReading(one, exercise));
  const isMeant = allowed.some((one) => one.scale === scale && one.reads === reads);
  return isMeant && lbs > 0 && lbs <= MOST_LBS && (scale !== 'bar_total' || lbs % 2 === 0);
}

/** The most `set.log` and the plan take. */
const MOST_LBS = 2000;

function scalesOf(units: LiftUnits, exercise: Exercise | undefined): readonly LoadScale[] {
  if (isFreeWeight(units)) return ['free_weight'];
  if (units === 'shared_bar') return ['bar_total'];
  if (units === 'unreadable') return [];
  // Nobody said how its units are joined, so on a bar lift the number may be either.
  const isBar = units === 'not_stated' && exercise !== undefined && barLiftKind(exercise.id);
  return isBar ? ['each_unit', 'bar_total'] : ['each_unit'];
}

/** The step one tap makes: the units' own, twice that on a bar's total, or the smallest plates. */
export function stepFor(units: LiftUnits, exercise: Exercise | undefined): number {
  if (units === 'shared_bar') return 2 * DEFAULT_STEP_LBS;
  if (!isFreeWeight(units) || exercise === undefined) return DEFAULT_STEP_LBS;
  return defaultLoadBasis(exercise) === 'bar_and_plates' ? BARBELL_STEP_LBS : DUMBBELL_STEP_LBS;
}
