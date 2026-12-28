// When a lifter's reported reps in reserve (VW-499) can be stored on a set.
//
// The report anchors the RIR-velocity curve, so it needs a closed working set the device
// recorded. A set logged with no device states its own through `set.log`.

import { UserFacingError } from '../errors.js';
import type { ServerState } from '../state/server-state.js';
import { isLoggedSet } from '../store/rep-count.js';
import { setPurposeOf } from '../store/set-purpose.js';
import type { StoredSet } from '../store/types.js';

function refusal(code: string, message: string): UserFacingError {
  const err = new UserFacingError(message) as UserFacingError & { code: string };
  err.code = code;
  return err;
}

/** Refuse a report on a set still being performed, which has no last rep to count back from. */
export function assertSetNotOpen(state: ServerState, setId: string): void {
  for (const slot of state.slots.values()) {
    if (slot.live.set?.setId !== setId) continue;
    throw refusal('SET_STILL_OPEN', `set ${setId} is still open: report rir after it ends.`);
  }
}

/** Refuse a report on a set the RIR-velocity curve is never fitted on. */
export function assertRirReportable(set: StoredSet): void {
  const purpose = setPurposeOf(set);
  if (purpose !== 'working') {
    throw refusal('INVALID_INPUT', `set ${set.id} is a ${purpose} set: rir is for working sets.`);
  }
  if (isLoggedSet(set)) {
    throw refusal('INVALID_INPUT', `set ${set.id} was logged with no device: pass rir to set.log.`);
  }
  if (set.exerciseId === undefined || set.userId === undefined) {
    throw refusal('INVALID_INPUT', `set ${set.id} names no exercise, so rir has no curve to join.`);
  }
}
