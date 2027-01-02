// A load on a shared bar, turned into what each unit is set to (VW-1112).
//
// On a bar two units pull, the lifter moves both cables and the bar: bar = 2 × setting + W.
// So a load meant for the bar becomes a unit setting of (bar − W) / 2. The units are still set
// per unit, and every check on a unit's load (its own range, the lifter's load limit) runs on
// that per-unit number, never on the bar's.
//
// SAFE BY CONSTRUCTION:
// - rounded DOWN to the unit's step, never under its lightest setting, never over its heaviest;
// - never over `ceilingLbs`, the per-unit setting the caller would use without a bar weight, so
//   a bar weight can only ever lighten a setting, and a mistyped one cannot raise it;
// - a bar nobody weighed gives no conversion at all, never a guess.
//
// Pure: nothing here writes to a unit.

import type { StoredRig } from '../store/types.js';
import { DEVICE_LOAD_STEP_LBS } from './percent-increment.js';

/** The settings a unit can take. */
export interface UnitLadder {
  readonly stepLbs: number;
  readonly minLbs: number;
  readonly maxLbs: number;
}

/**
 * What `device.set_weight` accepts: whole pounds from 5 to 200 (`src/schemas/device.ts`). The
 * SDK lists the same settings, so 1 lb is the real step rather than a fallback.
 */
export const UNIT_LADDER: UnitLadder = { stepLbs: DEVICE_LOAD_STEP_LBS, minLbs: 5, maxLbs: 200 };

/** The rig fields a conversion reads. */
export type BarTargetRig = Pick<StoredRig, 'movingMassLbs' | 'method'>;

export type PerUnitSetting =
  | { kind: 'per_unit'; weightLbs: number }
  | { kind: 'no_conversion'; reason: 'no_rig' | 'rig_not_weighed' };

/**
 * The unit setting for `targetBarLbs` on the bar, or `no_conversion` when the bar's weight is
 * not known. `ceilingLbs` is the setting the caller would use without the bar weight.
 */
export function perUnitForBarTarget(
  targetBarLbs: number,
  rig: BarTargetRig | undefined,
  ladder: UnitLadder,
  ceilingLbs: number,
): PerUnitSetting {
  if (rig === undefined) return { kind: 'no_conversion', reason: 'no_rig' };
  if (rig.movingMassLbs === undefined || rig.method === undefined) {
    return { kind: 'no_conversion', reason: 'rig_not_weighed' };
  }
  const raw = (targetBarLbs - rig.movingMassLbs) / 2;
  const stepped = Math.floor(raw / ladder.stepLbs) * ladder.stepLbs;
  const capped = Math.min(stepped, ladder.maxLbs, ceilingLbs);
  return { kind: 'per_unit', weightLbs: Math.max(ladder.minLbs, capped) };
}
