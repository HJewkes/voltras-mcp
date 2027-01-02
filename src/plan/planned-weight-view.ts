// How a planned weight is printed (VW-1176): what its number counts, for a screen or a message.
//
// Not `plannedLoad`: that is what a unit is set to. This says only how to read the number the plan
// holds, so it also covers a row that gives no load. A number nobody said the meaning of must
// never print like one that is known.
//
// The one place that reads what a dumbbell lift's number counts (VW-1298). Sets are logged at one
// dumbbell's weight, so a pair's weight is halved here before anything is compared with them.

import { UNIT_LADDER } from '../analytics/bar-target.js';
import type { PlannedWeight } from '../coaching/types.js';
import type { PlannedWeightScale } from '../store/types.js';
import { isFreeWeight, type LiftUnits } from './lift-units.js';
import { plannedUnitSetting, type PlannedLoadRow } from './planned-load.js';
import { eachDumbbell } from './planned-scale.js';

export interface PlannedWeightReading {
  /**
   * `total`: both cables together. `each`: one unit's setting, said out loud on a shared bar.
   * `unclear`: nobody said which. `plain`: the number needs no word beside it.
   *
   * With a dumbbell in each hand, `each_dumbbell`, `pair`, or `each_or_pair` while nobody said.
   */
  counts: 'total' | 'each' | 'unclear' | 'plain' | 'each_dumbbell' | 'pair' | 'each_or_pair';
  /** What each unit is set to, on a shared bar whose total is known and can be set; or one of a pair. */
  eachLbs?: number;
}

export function readPlannedWeight(row: PlannedLoadRow, lift: LiftUnits): PlannedWeightReading {
  if (isFreeWeight(lift)) return readFreeWeight(row, lift);
  const setting = plannedUnitSetting(row, lift, UNIT_LADDER);
  if (row.targetLoadBasis !== undefined) return { counts: 'unclear' };
  if (row.targetWeightScale === 'bar_total') {
    return { counts: 'total', ...(setting.kind === 'set' ? { eachLbs: setting.perUnitLbs } : {}) };
  }
  if (row.targetWeightScale === 'each_unit') {
    return { counts: lift === 'shared_bar' ? 'each' : 'plain' };
  }
  const unsaid = lift === 'separate' || lift === 'unreadable';
  const noScale = setting.kind === 'no_load' && setting.reason === 'scale_unknown';
  return { counts: unsaid || noScale ? 'unclear' : 'plain' };
}

function readFreeWeight(
  row: PlannedLoadRow,
  lift: 'no_unit' | 'two_dumbbells',
): PlannedWeightReading {
  // Both cables of a bar together is no dumbbell's weight and no barbell's.
  if (row.targetWeightScale === 'bar_total') return { counts: 'total' };
  if (row.targetLoadBasis === 'dumbbell_each') return { counts: 'each_dumbbell' };
  if (row.targetLoadBasis === undefined) {
    return { counts: lift === 'two_dumbbells' ? 'each_or_pair' : 'plain' };
  }
  const eachLbs = eachDumbbell(row).targetWeightLbs;
  return { counts: 'pair', ...(eachLbs === undefined ? {} : { eachLbs }) };
}

export interface StatedLoad {
  /** One unit's number, or one dumbbell's. */
  perUnitLbs: number;
  /** Both cables together, on a shared bar only. */
  totalLbs?: number;
  /** `perUnitLbs` is one dumbbell of two. */
  perHand?: true;
}

/**
 * The planned weight as a load to name or add to, or `undefined` while nobody has said what its
 * number counts. Unlike a unit's setting, it also covers a lift no unit holds.
 */
export function statedPlannedLoad(row: PlannedLoadRow, lift: LiftUnits): StatedLoad | undefined {
  if (row.targetWeightLbs === undefined) return undefined;
  const { counts, eachLbs } = readPlannedWeight(row, lift);
  if (counts === 'plain') return { perUnitLbs: row.targetWeightLbs };
  if (counts === 'each_dumbbell') return { perUnitLbs: row.targetWeightLbs, perHand: true };
  if (eachLbs === undefined) return undefined;
  if (counts === 'pair') return { perUnitLbs: eachLbs, perHand: true };
  return counts === 'total' ? { perUnitLbs: eachLbs, totalLbs: eachLbs * 2 } : undefined;
}

/** The planned weight as the coaching rules read it. No scale: nobody said what it counts. */
export function coachedWeight(row: PlannedLoadRow, lift: LiftUnits): PlannedWeight | null {
  const lbs = eachDumbbell(row).targetWeightLbs;
  if (lbs === undefined) return null;
  if (!isFreeWeight(lift)) return { lbs, scale: unitScale(row, lift) };
  return { lbs, scale: statedPlannedLoad(row, lift) === undefined ? null : 'free_weight' };
}

/** What the row's number counts, by the same reading `plannedUnitSetting` makes. */
function unitScale(
  { targetWeightScale, targetLoadBasis, externalId }: PlannedLoadRow,
  lift: LiftUnits,
): PlannedWeightScale | null {
  if (targetLoadBasis !== undefined) return null;
  if (targetWeightScale !== undefined) return targetWeightScale;
  if (lift === 'one_unit') return 'each_unit';
  const isOneUnits = lift === 'separate' || lift === 'not_stated';
  return isOneUnits && externalId === undefined ? 'each_unit' : null;
}
