// How a finished set's two units were joined (VW-1097), frozen onto the set at close.
//
// A person states it on the setup card; the catalog supplies the default for its bar lifts,
// which are two units on one bar by definition. Nothing is inferred from the units' traces.
// Only the record reads it: arming, release, unload and the stall release never do.

import { getStatedCoupling } from '../analytics/setup-cards.js';
import { barLiftKind } from '../exercises/bar-lift.js';
import { log } from '../logger.js';
import type { ServerState } from '../state/server-state.js';
import { LOCAL_USER_ID, type UnitCoupling } from '../store/types.js';

/**
 * The coupling a closing set keeps. Pure. A one-unit set has no partner, so it keeps none;
 * otherwise the card's answer wins, then the catalog's bar-lift default; else none.
 */
export function couplingAtClose(
  stated: UnitCoupling | undefined,
  exerciseId: string | undefined,
  oneUnit: boolean,
): UnitCoupling | undefined {
  if (oneUnit) return undefined;
  if (stated !== undefined) return stated;
  return barLiftKind(exerciseId) === null ? undefined : 'rigid';
}

/**
 * The card's stated coupling, or `undefined`. A failed read is logged and reads as not
 * stated, so it never stops a set closing.
 */
export async function statedCouplingFor(
  state: ServerState,
  exerciseId: string | undefined,
): Promise<UnitCoupling | undefined> {
  if (exerciseId === undefined) return undefined;
  try {
    return await getStatedCoupling(state.store, { userId: LOCAL_USER_ID, exerciseId });
  } catch (err) {
    log.warn('setup card coupling could not be read; treating it as not stated', err);
    return undefined;
  }
}
