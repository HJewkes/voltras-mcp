// The rig a finished set was done on (VW-1107), frozen onto the set at close.
//
// A person names it on the setup card; nothing picks one. The rig row holds the weight, so
// re-measuring that rig restates the set and a new rig leaves it alone. Only the record reads
// it: arming, release, unload, the load cap and every load sent to a unit never do.

import { getStatedRigId } from '../analytics/setup-cards.js';
import { log } from '../logger.js';
import type { ServerState } from '../state/server-state.js';
import { LOCAL_USER_ID, type StoredSet } from '../store/types.js';

/**
 * The set with the rig its exercise's card names, or unchanged when none does. A failed read
 * is logged and reads as no rig, so it never stops a set closing.
 */
export async function withRigAtClose(state: ServerState, set: StoredSet): Promise<StoredSet> {
  if (set.exerciseId === undefined) return set;
  try {
    const rigId = await getStatedRigId(state.store, {
      userId: LOCAL_USER_ID,
      exerciseId: set.exerciseId,
    });
    return rigId === undefined ? set : { ...set, rigId };
  } catch (err) {
    log.warn('setup card rig could not be read; the set keeps no rig', err);
    return set;
  }
}
