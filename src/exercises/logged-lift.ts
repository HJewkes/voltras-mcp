// Which lifts the device never measures (VW-1039, VW-1041). A free-weight or machine lift is
// logged with `set.log`; a cable or VTS lift is recorded by the device. An id the catalog does
// not know is neither: nothing treats it as a logged lift.

import type { Exercise } from './exercise-service.js';

/** True for a catalog lift recorded by `set.log`, never by the device. */
export function isLoggedLift(
  exercise: Pick<Exercise, 'id' | 'cableEquivalent'> | undefined,
): boolean {
  if (exercise === undefined) return false;
  return !exercise.cableEquivalent && !exercise.id.startsWith('vts-');
}
