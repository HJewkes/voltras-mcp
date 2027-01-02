// What the checks know about a lift, kept apart from the rules so the two can disagree.
//
// The movement table covers the lifts the simulator's fixed plan uses. A check given a lift with
// no row reports it rather than passing it; a later slice hands the checks its own full table.

import { resolveAttribution, targetMuscles } from '../../../exercises/muscle-attribution.js';
import type { TitanMuscleGroup } from '../../../exercises/muscle-map.js';
import { HISTORY_ATTRIBUTION, SEED_ATTRIBUTION } from '../../../exercises/seed-attribution.js';
import { barLiftKind } from '../../../exercises/bar-lift.js';
import type { CoachInput, FreeWeight, Movement } from '../../types.js';

export type MovementLookup = (exerciseId: string) => Movement | undefined;

const SIM_MOVEMENTS: Readonly<Record<string, Movement>> = {
  'cable-chest-press': 'press_flat',
  'cable-incline-chest-press': 'press_flat',
  'cable-shoulder-press': 'press_overhead',
  'cable-lateral-raise': 'raise_side',
  'cable-tricep-pushdown': 'elbow_straighten',
  'cable-row': 'row',
  'cable-single-arm-row': 'row',
  'cable-lat-pulldown': 'pull_overhead',
  'cable-bicep-curl': 'elbow_bend',
  'cable-hammer-curl': 'elbow_bend',
  'cable-squat': 'squat',
  'cable-romanian-deadlift': 'hinge',
  'cable-glute-kickback': 'hinge',
  'vts-bench-press': 'press_flat',
  'vts-overhead-press': 'press_overhead',
  'vts-row': 'row',
  'vts-squat': 'squat',
  'vts-romanian-deadlift': 'hinge',
  'barbell-bench-press': 'press_flat',
};

export const simMovementOf: MovementLookup = (exerciseId) =>
  Object.hasOwn(SIM_MOVEMENTS, exerciseId) ? SIM_MOVEMENTS[exerciseId] : undefined;

/** The muscles a planned set counts toward, or none for a lift the catalog does not know. */
export function musclesOf(exerciseId: string): TitanMuscleGroup[] {
  const rows = SEED_ATTRIBUTION[exerciseId] ?? HISTORY_ATTRIBUTION[exerciseId] ?? [];
  return targetMuscles(resolveAttribution(rows));
}

export const isSharedBar = (exerciseId: string): boolean => barLiftKind(exerciseId) !== null;
export const isFreeWeight = (exerciseId: string): boolean => exerciseId in HISTORY_ATTRIBUTION;

/** What the lift needs that the lifter did not say they have, or `null`. */
export function missingGear(exerciseId: string, gear: CoachInput['gear']): string | null {
  if (musclesOf(exerciseId).length === 0) return 'a lift the catalog knows';
  if (gear === null) return null;
  if (isFreeWeight(exerciseId)) {
    const kind = freeWeightOf(exerciseId);
    return gear.freeWeights.includes(kind) ? null : `a ${kind}`;
  }
  if (isSharedBar(exerciseId)) return gear.units === 2 && gear.bar ? null : 'two units and a bar';
  return gear.units >= 1 ? null : 'a unit';
}

function freeWeightOf(exerciseId: string): FreeWeight {
  if (exerciseId.startsWith('safety-squat-bar')) return 'safety_squat_bar';
  if (exerciseId.startsWith('dumbbell')) return 'dumbbell';
  return exerciseId.startsWith('machine') ? 'machine' : 'barbell';
}
