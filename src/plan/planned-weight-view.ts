// How a planned weight is printed (VW-1176): what its number counts, for a screen or a message.
//
// Not `plannedLoad`: that is what a unit is set to. This says only how to read the number the plan
// holds, so it also covers a row that gives no load. A number nobody said the meaning of must
// never print like one that is known.

import { UNIT_LADDER } from '../analytics/bar-target.js';
import type { LiftUnits } from './lift-units.js';
import { plannedUnitSetting, type PlannedLoadRow } from './planned-load.js';

export interface PlannedWeightReading {
  /**
   * `total`: both cables together. `each`: one unit's setting, said out loud on a shared bar.
   * `unclear`: nobody said which. `plain`: the number needs no word beside it.
   */
  counts: 'total' | 'each' | 'unclear' | 'plain';
  /** What each unit is set to, on a shared bar whose total is known and can be set. */
  eachLbs?: number;
}

export function readPlannedWeight(row: PlannedLoadRow, lift: LiftUnits): PlannedWeightReading {
  const setting = plannedUnitSetting(row, lift, UNIT_LADDER);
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

export interface StatedLoad {
  /** One unit's number. */
  perUnitLbs: number;
  /** Both cables together, on a shared bar only. */
  totalLbs?: number;
}

/**
 * The planned weight as a load to name or add to, or `undefined` while nobody has said what its
 * number counts. Unlike a unit's setting, it also covers a lift no unit holds.
 */
export function statedPlannedLoad(row: PlannedLoadRow, lift: LiftUnits): StatedLoad | undefined {
  if (row.targetWeightLbs === undefined) return undefined;
  const { counts, eachLbs } = readPlannedWeight(row, lift);
  if (counts === 'plain') return { perUnitLbs: row.targetWeightLbs };
  if (counts !== 'total' || eachLbs === undefined) return undefined;
  return { perUnitLbs: eachLbs, totalLbs: eachLbs * 2 };
}
