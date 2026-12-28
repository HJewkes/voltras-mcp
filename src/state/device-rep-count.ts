// The rep count the lifter sees for a live or just-finished set (VW-1084).
//
// The server's own rep detector counts the settling movement and the rack on lifts that
// start with the cable extended, so where the unit reports its reps the unit's count is
// the headline. Per-rep figures still come from the server's reps: this module only
// counts, it never cuts or reorders reps.

import type { ActiveSet } from './live-state.js';

/** Which count a pushed rep number came from: the unit's own, or the server's. */
export type RepCountSource = 'device' | 'server';

/**
 * How many reps the server may finish in a set with no rep event from the unit before the
 * set counts on the server instead (VW-1088). Three covers two settling movements and one
 * real rep the unit should have reported. Counted in reps, not seconds, so a pause between
 * settling in and rep 1 cannot trip it. SOFTWARE DEFAULT, not a measured value: it stands
 * until the bench rep check (VW-16).
 */
export const DEVICE_SILENT_AFTER_SERVER_REPS = 3;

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
