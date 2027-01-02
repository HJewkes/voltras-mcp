// What a stored number of pounds counts (VW-1298). A plan row or a set that does not say is
// `unclear` or null here. It is never read as one or the other: a wrong reading can double what a
// person lifts.

import { BARBELL_STEP_LBS, DUMBBELL_STEP_LBS } from '../../../analytics/rir-effort-gate.js';
import type { Exercise } from '../../../exercises/exercise-service.js';
import { defaultLoadBasis } from '../../../exercises/load-basis.js';
import type { LiftUnits } from '../../../plan/lift-units.js';
import { isLoggedSet } from '../../../store/rep-count.js';
import type { SetHead, StoredPlannedExercise } from '../../../store/types.js';
import { DEFAULT_STEP_LBS } from '../../../voice/weight-command.js';
import type { PlanLoad, ReadAs, ReadLbs } from '../types.js';

export const EACH_UNIT: ReadAs = { scale: 'each_unit', reads: 'each_unit' };
const BAR_TOTAL: ReadAs = { scale: 'bar_total', reads: 'bar_total' };
const EACH_DUMBBELL: ReadAs = { scale: 'free_weight', reads: 'each_dumbbell' };
const WHOLE_WEIGHT: ReadAs = { scale: 'free_weight', reads: 'whole_weight' };

type WeightRow = Pick<StoredPlannedExercise, 'targetWeightLbs' | 'targetWeightScale'>;

/** Null: nobody said, and more than one meaning fits. */
function readingOf(
  { targetWeightScale: scale }: WeightRow,
  units: LiftUnits,
  exercise: Exercise | undefined,
): ReadAs | null {
  if (units === 'no_unit' && exercise !== undefined) {
    // A plan row has no word for one dumbbell or the pair.
    return defaultLoadBasis(exercise) === 'dumbbell_each' ? null : WHOLE_WEIGHT;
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
  const lbs = row.targetWeightLbs;
  if (lbs === undefined) return { kind: 'not_set' };
  const reading = readingOf(row, units, exercise);
  if (reading === null) return { kind: 'unclear', lbs };
  return { kind: isLater ? 'projected' : 'chosen', lbs, ...reading };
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

/** The step one tap makes: the units' own, twice that on a bar's total, or the smallest plates. */
export function stepFor(units: LiftUnits, exercise: Exercise | undefined): number {
  if (units === 'shared_bar') return 2 * DEFAULT_STEP_LBS;
  if (units !== 'no_unit' || exercise === undefined) return DEFAULT_STEP_LBS;
  return defaultLoadBasis(exercise) === 'bar_and_plates' ? BARBELL_STEP_LBS : DUMBBELL_STEP_LBS;
}
