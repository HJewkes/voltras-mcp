// The rep count a lifter-facing reader takes from a stored set (VW-1038).
//
// A set logged with no device carries no rep rows and no device count, so a
// reader on `reps.length` sees 0 reps and drops it, misses its rep band, or
// counts no volume. A reader that already preferred the device count takes
// `countedReps`; one that counted rep rows takes `rowOrLoggedReps`, so no
// device set reads differently.

import type { StoredSet } from './types.js';

export type RepCountBearing = Pick<StoredSet, 'firmwareRepCount' | 'loggedReps'> & {
  readonly reps: { readonly length: number };
};

/** The device count, else the count the lifter stated, else the rep rows. */
export function countedReps(set: RepCountBearing): number {
  return set.firmwareRepCount ?? set.loggedReps ?? set.reps.length;
}

/**
 * For a reader that counts rep rows: the rows, or the count the lifter stated on a logged
 * set. A device set never carries a stated count, so it reads exactly as it did.
 */
export function rowOrLoggedReps(set: Pick<RepCountBearing, 'loggedReps' | 'reps'>): number {
  return set.loggedReps ?? set.reps.length;
}

/** True for a set the lifter logged with no device: it carries no telemetry. */
export function isLoggedSet(set: Pick<StoredSet, 'capture'>): boolean {
  return set.capture === 'logged';
}
