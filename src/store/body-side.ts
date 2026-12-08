// The body side a set's reps came from (VW-1055).
//
// `side` is the side of the UNIT the set ran on, resolved from the device binding at
// write time. A lifter can do one-arm work with either arm on the same unit, so a set
// may also carry `limb`, the arm or leg a caller stated. Every per-side read of the
// lifter's body (volume, asymmetry, per-side baselines and progression) goes through
// here. Anything that controls, releases or identifies a device keeps reading `slot`,
// `deviceId` or `side` and never `limb`.

import type { StoredSide } from './types.js';

export function bodySideOf(set: {
  limb?: StoredSide | undefined;
  side?: StoredSide | undefined;
}): StoredSide | undefined {
  return set.limb ?? set.side;
}

/** `{ side }` for a per-side key (baseline, gate), or `{}` for the pooled key when unknown. */
export function bodySideField(set: {
  limb?: StoredSide | undefined;
  side?: StoredSide | undefined;
}): { side?: StoredSide } {
  const side = bodySideOf(set);
  return side === undefined ? {} : { side };
}
