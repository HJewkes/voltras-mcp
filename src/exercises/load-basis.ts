// What a logged free-weight load measures, by lift (VW-1039).
//
// A barbell load is bar plus plates. A dumbbell lift done with a pair is logged per hand, so
// tonnage counts it twice (`store/tonnage.ts`). A lift done with ONE dumbbell is logged as the
// load of that dumbbell and counts once: doubling a goblet squat would count a second dumbbell
// nobody held, and a one-arm row logged per side is one side's work. A lifter who wants both
// sides of a one-arm lift counted logs each side as its own set.
//
// A machine can be plate-loaded or a stack, and the catalog does not say which, so a machine lift
// has no default basis: the coach passes one when the lifter says.

import type { Exercise } from './exercise-service.js';

import type { LoadBasis } from '../store/types.js';

/** Dumbbell lifts done with one dumbbell, whose logged load is never per hand of a pair. */
export const SINGLE_DUMBBELL_LIFT_IDS: ReadonlySet<string> = new Set([
  'dumbbell-goblet-squat',
  'dumbbell-one-arm-row',
  'dumbbell-overhead-triceps-extension',
]);

/** The load basis a logged set of `exercise` takes when the coach states none. */
export function defaultLoadBasis(
  exercise: Pick<Exercise, 'id' | 'equipment'>,
): LoadBasis | undefined {
  const category = exercise.equipment[0]?.category;
  if (category === 'barbell') return 'bar_and_plates';
  if (category === 'dumbbell' && !SINGLE_DUMBBELL_LIFT_IDS.has(exercise.id)) return 'dumbbell_each';
  return undefined;
}

/** Why `basis` cannot describe a logged set of `exerciseId`, or `undefined` when it can. */
export function loadBasisConflict(exerciseId: string, basis: LoadBasis): string | undefined {
  if (basis !== 'dumbbell_each' || !SINGLE_DUMBBELL_LIFT_IDS.has(exerciseId)) return undefined;
  return (
    `${exerciseId} is done with one dumbbell, so its load is that dumbbell's weight, not one ` +
    'hand of a pair. Log it with no loadBasis.'
  );
}
