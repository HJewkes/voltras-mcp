// When a stated limb (VW-1055) means something.
//
// A limb names the one arm or leg doing one-limb work. On a two-unit set each unit
// already works its own side, so a single limb for the pair says nothing true about
// either half: it is refused rather than stored on both.

import type { StoredLimb, StoredSet } from '../store/types.js';
import { UserFacingError } from '../errors.js';

const PAIRED_LIMB_REFUSAL =
  'each unit of a two-unit set already works its own side, so one limb for both says ' +
  'nothing true about either. Drop limb, or arm one unit for one-arm or one-leg work.';

function invalidInput(message: string): UserFacingError {
  const err = new UserFacingError(message) as UserFacingError & { code: string };
  err.code = 'INVALID_INPUT';
  return err;
}

/** `set.start`: a limb only for a set on one unit. */
export function assertLimbOnOneUnit(limb: StoredLimb | undefined, armedUnits: number): void {
  if (limb === undefined || armedUnits <= 1) return;
  throw invalidInput(`limb was passed with two units armed: ${PAIRED_LIMB_REFUSAL}`);
}

/** `set.update`: a limb only on a set that is not one side of a two-unit pair. */
export function assertLimbCorrectable(set: StoredSet): void {
  if (set.bilateralGroupId === undefined) return;
  throw invalidInput(`set ${set.id} is one side of a two-unit pair: ${PAIRED_LIMB_REFUSAL}`);
}
