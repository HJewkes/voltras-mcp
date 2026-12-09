// The body side a set's reps came from (VW-1055).
//
// `side` is the side of the UNIT the set ran on, resolved from the device binding at
// write time. A lifter can do one-arm work with either arm on the same unit, so a set
// may also carry `limb`, the arm or leg a caller stated. Every per-side read of the
// lifter's body (volume, asymmetry, per-side baselines and progression) goes through
// here. Anything that controls, releases or identifies a device keeps reading `slot`,
// `deviceId` or `side` and never `limb`.
//
// `limb: 'both'` is one set worked by both limbs together on one unit. It has no body
// side, so every left/right comparison leaves it out, exactly like a set whose side is
// unknown. Only a per-side VOLUME read counts it, at half its volume on each side, so
// left plus right still adds up to the total.

import type { StoredLimb, StoredSide, UnitCoupling } from './types.js';

interface LimbBearing {
  limb?: StoredLimb | undefined;
  side?: StoredSide | undefined;
}

interface BaselineKeyBearing extends LimbBearing {
  coupling?: UnitCoupling | undefined;
}

export function bodySideOf(set: LimbBearing): StoredSide | undefined {
  if (set.limb === 'both') return undefined;
  return set.limb ?? set.side;
}

/**
 * The side a baseline or gate is keyed on. A unit of a rigid bar has none (VW-1106): both
 * cables move together, so its two rows feed one pooled baseline, never a left and a right.
 */
export function baselineSideOf(set: BaselineKeyBearing): StoredSide | undefined {
  return set.coupling === 'rigid' ? undefined : bodySideOf(set);
}

/** `{ side }` for a per-side key (baseline, gate), or `{}` for the pooled key when unknown. */
export function bodySideField(set: BaselineKeyBearing): { side?: StoredSide } {
  const side = baselineSideOf(set);
  return side === undefined ? {} : { side };
}

/** Whether a set counts toward one side's volume: its own side, or both limbs together. */
export function countsTowardSideVolume(set: LimbBearing, side: StoredSide): boolean {
  return set.limb === 'both' || bodySideOf(set) === side;
}

/**
 * The share of a set's volume a read credits: half of a both-limbs set on a per-side
 * read (`side` given), the whole of anything else.
 */
export function sideVolumeShare(set: LimbBearing, side: StoredSide | undefined): number {
  return side !== undefined && set.limb === 'both' ? 0.5 : 1;
}
