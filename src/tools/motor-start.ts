// Starting a unit's motor, and calling the start off when a release comes in between (VW-1198).
//
// The SDK starts a cold motor with two writes and a pause between them, and a guided load with
// two as well. A release that goes out in the gap is confirmed, and then the second write loads
// the cable again with nobody left to release it. So the last check stands in the same tick as
// the write that loads, and a start that was called off after that write is released again.

import type { VoltraClient } from '@voltras/node-sdk';

import { log } from '../logger.js';
import { isDisconnecting } from './device-disconnect.js';
import { UserFacingError } from '../user-facing-error.js';
import {
  GUIDED_LOAD_ACTIVE_PHASES,
  settleUnitUnload,
  unloadLateStart,
} from '../state/device-exit.js';
import { bindUnit, raiseLoadDoubt, type BoundUnit } from '../state/device-load-marks.js';
import { markGuidedLoadExitFailed, markReleaseFailed } from '../state/load-state.js';
import type { ServerState, SlotState } from '../state/server-state.js';
import { assertNoUnloadRunning, releasesOf } from '../state/unload-hold.js';

const startsUnderWay = new WeakMap<object, number>();

/**
 * Hold these units as being started while `work` runs, from before its first wait until its last
 * write has settled. Until then a unit can read unloaded with no set open, and a spoken stop
 * would find nothing to stop.
 */
export async function trackLoadStart<T>(
  clients: readonly object[],
  work: () => Promise<T>,
): Promise<T> {
  const count = (by: 1 | -1): void =>
    clients.forEach((client) => {
      startsUnderWay.set(client, (startsUnderWay.get(client) ?? 0) + by);
    });
  count(1);
  try {
    return await work();
  } finally {
    count(-1);
  }
}

export function isLoadStarting(client: object): boolean {
  return (startsUnderWay.get(client) ?? 0) > 0;
}

/** Units whose setup was followed by a release: the SDK still calls them ready to start. */
const setupUndone = new WeakSet<object>();

/** Throws when the unit was released since this was made, or is being released or disconnected. */
export type ReleaseCheck = () => void;

export function watchForRelease(slot: SlotState): ReleaseCheck {
  const { client, slotId } = slot;
  const before = releasesOf(client);
  return () => {
    assertNoUnloadRunning(slot, slotId);
    if (releasesOf(client) !== before || isDisconnecting(client)) throw startCalledOff(slotId);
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
    // A guided load runs on after a confirmed stop, so only its exit may settle that doubt.
    const flowRuns = GUIDED_LOAD_ACTIVE_PHASES.has(unit.client.guidedLoadState.phase);
    raiseLoadDoubt(state, unit, flowRuns ? markGuidedLoadExitFailed : markReleaseFailed);
    // A stop already held on the slot was queued behind a set's start write, but it does not end
    // a guided load.
    const release = flowRuns ? unloadLateStart(state, unit) : settleUnitUnload(state, unit);
    void release.then(({ outcome }) => {
      log.warn(`the release after that start on slot ${unit.slot.slotId}: ${outcome}`);
    });
    throw err;
  }
}

function startCalledOff(slotId: string): UserFacingError {
  const message =
    `Not started: slot \`${slotId}\` was released or disconnected while the start was still on its way. ` +
    'Read load_state before starting again.';
  return Object.assign(new UserFacingError(message), { code: 'START_CALLED_OFF' });
}
