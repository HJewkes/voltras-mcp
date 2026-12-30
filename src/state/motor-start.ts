// Starting a unit's motor, and calling the start off when a release comes in between (VW-1198).
//
// The SDK starts a cold motor with two writes and a pause between them, and a guided load with
// two as well. A release that goes out in the gap is confirmed, and then the second write loads
// the cable again with nobody left to release it. So the last check stands in the same tick as
// the write that loads, and a start that was called off after that write is released again.

import type { VoltraClient } from '@voltras/node-sdk';

import { log } from '../logger.js';
import { UserFacingError } from '../user-facing-error.js';
import { settleUnitUnload } from './device-exit.js';
import { bindUnit, raiseLoadDoubt, type BoundUnit } from './device-load-marks.js';
import { markReleaseFailed } from './load-state.js';
import type { ServerState, SlotState } from './server-state.js';
import { assertNoUnloadRunning, releasesOf } from './unload-hold.js';

/** Units whose setup was followed by a release: the SDK still calls them ready to start. */
const setupUndone = new WeakSet<object>();

/** Throws when the slot's unit was released, or is being released, since this was made. */
export type ReleaseCheck = () => void;

export function watchForRelease(slot: SlotState): ReleaseCheck {
  const { client, slotId } = slot;
  const before = releasesOf(client);
  return () => {
    assertNoUnloadRunning(slot, slotId);
    if (releasesOf(client) !== before) throw startCalledOff(slotId);
  };
}

/** Start the motor for a set. `mayStart` throws when the start must not go on. */
export async function startMotor(
  state: ServerState,
  slot: SlotState,
  mayStart: () => void,
): Promise<void> {
  mayStart();
  const unit = bindUnit(slot);
  await setUp(unit.client);
  try {
    mayStart();
  } catch (err) {
    setupUndone.add(unit.client);
    throw err;
  }
  // No wait between the check above and this: from `ready` it is one write.
  await unit.client.startRecording();
  releaseIfCalledOff(state, unit, mayStart);
}

async function setUp(client: VoltraClient): Promise<void> {
  if (client.recordingState === 'ready' && !setupUndone.has(client)) return;
  await client.prepareRecording();
  setupUndone.delete(client);
}

/** Run `mayStart` after the write that loads. When it throws, release that unit again first. */
export function releaseIfCalledOff(
  state: ServerState,
  unit: BoundUnit,
  mayStart: () => void,
): void {
  try {
    mayStart();
  } catch (err) {
    log.warn(`a start on slot ${unit.slot.slotId} went out after it was called off; releasing it`);
    raiseLoadDoubt(state, unit, markReleaseFailed);
    void settleUnitUnload(state, unit).then(({ outcome }) => {
      log.warn(`the release after that start on slot ${unit.slot.slotId}: ${outcome}`);
    });
    throw err;
  }
}

function startCalledOff(slotId: string): UserFacingError {
  const message =
    `Not started: slot \`${slotId}\` was released while the start was still on its way. ` +
    'Read load_state before starting again.';
  return Object.assign(new UserFacingError(message), { code: 'START_CALLED_OFF' });
}
