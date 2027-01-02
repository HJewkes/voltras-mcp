// The one place a planned load becomes a unit's setting (VW-1176).
//
// A planned number on a shared bar is both cables together, without the bar's own weight. On any
// other lift it is one unit's setting. The row's stored scale says which it was written as, and
// the lift's card says what the lift is now. When the two do not agree, or either is not known,
// there is no load: a wrong reading can double what a person lifts.
//
// - Rounded DOWN to the unit's step, always.
// - Outside the unit's range is no load, never the nearest setting: raising 8 in total to the
//   lightest setting on each unit would put 10 on the bar.
// - The lifter's load limit is per unit, so a caller checks it against `perUnitLbs`.
//
// Not `perUnitForBarTarget`: that takes the load the lifter moves, the bar's weight included.
//
// Pure: nothing here reads a store or writes to a unit.

import type { UnitLadder } from '../analytics/bar-target.js';
import type { StoredPlannedExercise, TargetLoadBasis } from '../store/types.js';
import { isFreeWeight, type LiftUnits } from './lift-units.js';

/**
 * A planned weight with everything that says what it counts: a stored row, or a part of one that
 * names its basis even where nobody said one. A pair's weight read without it is taken for one
 * dumbbell's: double.
 */
export type PlannedLoadRow = StoredPlannedExercise | PlannedLoadFields;

interface PlannedLoadFields extends Pick<
  StoredPlannedExercise,
  'targetWeightLbs' | 'targetWeightScale' | 'externalId'
> {
  targetLoadBasis: TargetLoadBasis | undefined;
}

export type NoLoadReason =
  | 'no_weight'
  | 'scale_unknown'
  | 'scale_mismatch'
  | 'lift_unreadable'
  | 'not_on_units'
  | 'out_of_range';

export type PlannedUnitSetting =
  | {
      kind: 'set';
      perUnitLbs: number;
      /** Both units together, on a shared bar only. */
      totalLbs?: number;
      /** What rounding down left off the planned number: 45 planned sets 44, so 1. */
      leftOffLbs: number;
    }
  | { kind: 'no_load'; reason: NoLoadReason };

export function plannedUnitSetting(
  row: PlannedLoadRow,
  lift: LiftUnits,
  ladder: UnitLadder,
): PlannedUnitSetting {
  const planned = row.targetWeightLbs;
  if (planned === undefined) return noLoad('no_weight');
  if (lift === 'unreadable') return noLoad('lift_unreadable');
  if (isFreeWeight(lift)) return noLoad('not_on_units');
  const mismatch = scaleProblem(row, lift);
  if (mismatch !== undefined) return noLoad(mismatch);
  const units = lift === 'shared_bar' ? 2 : 1;
  const perUnitLbs = Math.floor(planned / units / ladder.stepLbs) * ladder.stepLbs;
  // Written so that a number that is not finite fails it too.
  if (!(perUnitLbs >= ladder.minLbs && perUnitLbs <= ladder.maxLbs)) return noLoad('out_of_range');
  const setLbs = perUnitLbs * units;
  return {
    kind: 'set',
    perUnitLbs,
    ...(lift === 'shared_bar' ? { totalLbs: setLbs } : {}),
    leftOffLbs: planned - setLbs,
  };
}

type LiftOnUnits = Exclude<LiftUnits, 'no_unit' | 'two_dumbbells' | 'unreadable'>;

/** Why the row's scale cannot be read on this lift, or `undefined` when it can. */
function scaleProblem(
  row: PlannedLoadRow,
  lift: LiftOnUnits,
): 'scale_unknown' | 'scale_mismatch' | undefined {
  // Written for dumbbells, so it says nothing of a unit.
  if (row.targetLoadBasis !== undefined) return 'scale_mismatch';
  if (row.targetWeightScale === undefined) return unknownScaleProblem(row, lift);
  const fits = lift === 'shared_bar' ? 'bar_total' : 'each_unit';
  return row.targetWeightScale === fits ? undefined : 'scale_mismatch';
}

/**
 * A row with no scale. One unit has one meaning, and a row written here for separate units was
 * always one unit's number. A trainer's imported figure for two handles may be their sum.
 */
function unknownScaleProblem(row: PlannedLoadRow, lift: LiftOnUnits): 'scale_unknown' | undefined {
  if (lift === 'one_unit') return undefined;
  if (lift !== 'shared_bar' && row.externalId === undefined) return undefined;
  return 'scale_unknown';
}

function noLoad(reason: NoLoadReason): PlannedUnitSetting {
  return { kind: 'no_load', reason };
}
