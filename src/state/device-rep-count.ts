// The rep count the lifter sees for a live or just-finished set (VW-1084).
//
// The server's own rep detector counts the settling movement and the rack on lifts that
// start with the cable extended, so where the unit reports its reps the unit's count is
// the headline. Per-rep figures still come from the server's reps: this module only
// counts, it never cuts or reorders reps.

import type { ActiveSet } from './live-state.js';

type DeviceRepFields = Pick<ActiveSet, 'firmwareReps' | 'firmwareTotalRepCount'>;

/**
 * The unit's count for the set: its set total when it sent one, else the highest rep
 * number it reported so far. A repeated rep event cannot raise it and a skipped rep number
 * is followed, not filled in. `undefined` when the unit reported nothing for the set.
 */
export function deviceRepCount(set: DeviceRepFields): number | undefined {
  if (set.firmwareTotalRepCount !== undefined) return set.firmwareTotalRepCount;
  const reps = set.firmwareReps ?? [];
  if (reps.length === 0) return undefined;
  return Math.max(...reps.map((rep) => rep.repNumber));
}

/** The unit's count when it reported one, else the server's own count, exactly as before. */
export function headlineRepCount(set: DeviceRepFields & Pick<ActiveSet, 'reps'>): number {
  return deviceRepCount(set) ?? set.reps.length;
}
