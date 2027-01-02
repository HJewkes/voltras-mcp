// Close the link to one unit without ever waiting on it (VW-1228).
//
// `device.disconnect` is the way out for a unit whose Bluetooth write hangs. The SDK's own
// disconnect first stops a running workout, and that write queues behind the hung one, so it
// never ends. So the writes a healthy unit gets are sent here, under one limit, and when they
// are late the link is dropped through the adapter. The SDK then handles it as a lost link:
// nothing is left to write, and its manager lets go of the client.
//
// A client is never left inside a disconnect that cannot end: the manager would hand the same
// dead client to the next connect.

import { TrainingMode, type VoltraClient } from '@voltras/node-sdk';

import { log } from '../logger.js';
import type { ServerState, SlotState } from '../state/server-state.js';
import { isStillBound, raiseLoadDoubt, type BoundUnit } from '../state/device-load-marks.js';
import { noteSlotDisconnect } from '../state/load-state.js';
import { trackUnitWork } from '../state/unit-work.js';
import { countRelease, isReleaseHeld } from '../state/unload-hold.js';
import { UserFacingError } from '../user-facing-error.js';

/** For the return to Idle and the motor stop together. */
export const DISCONNECT_WRITES_MS = 2000;
/** For the link itself, once nothing is left to write. */
export const LINK_CLOSE_MS = 5000;

const running = new WeakMap<object, Promise<unknown>>();

/**
 * Run one disconnect of a unit (VW-1232). A call that comes while it runs gets the same answer: a second
 * teardown could reach a connection made in the meantime. Held as unit work, so no swap moves
 * the unit while it runs.
 */
export function disconnectOnce<T>(client: VoltraClient, disconnect: () => Promise<T>): Promise<T> {
  const current = running.get(client) as Promise<T> | undefined;
  if (current !== undefined) return current;
  // It stops the motor, so a start that is under way must not go on after it.
  countRelease(client);
  const mine = trackUnitWork(client, disconnect).finally(() => running.delete(client));
  running.set(client, mine);
  return mine;
}

/** Whether a disconnect of this client has begun and not ended. */
export function isDisconnecting(client: object): boolean {
  return running.has(client);
}

/** Whether the slot is still there with the unit the disconnect began on. */
export function isStillOnSlot(state: ServerState, unit: BoundUnit): boolean {
  return state.slots.get(unit.slot.slotId) === unit.slot && isStillBound(unit);
}

/** Keep the doubt with the unit, also when it was connected again before its old link closed. */
export function noteLinkClosed(state: ServerState, unit: BoundUnit, mayHoldLoad: boolean): void {
  if (isStillOnSlot(state, unit)) {
    noteSlotDisconnect(unit.slot, mayHoldLoad);
    return;
  }
  if (!mayHoldLoad) return;
  // Only the doubt: a release held on the new connection is not this link's to end.
  raiseLoadDoubt(state, unit, (holder) => {
    holder.loadUncertainty ??= {
      reason: 'disconnect',
      since: Date.now(),
      motorStateAtTimeout: 'unknown',
    };
  });
}

/**
 * Send the unit to Idle and stop its motor, with a limit. False when that failed or did not end
 * in time, or on a held slot, where any write would queue behind the hung one (VW-1198).
 */
export async function leaveIdle(slot: SlotState): Promise<boolean> {
  if (isReleaseHeld(slot)) return false;
  let taken = false;
  const writes = returnToIdle(slot.client).then(
    () => (taken = true),
    (err: unknown) => {
      log.info('device.disconnect: could not return the unit to Idle; closing the link', err);
    },
  );
  await endsWithin(writes, DISCONNECT_WRITES_MS);
  return taken;
}

/**
 * Close the link, with no write to wait for. Resolves with the SDK's own error, if any: the slot
 * can still be torn down. Rejects only when the link did not close in time.
 */
export async function closeLink(
  state: ServerState,
  { slot: { slotId }, client }: BoundUnit,
  deviceId: string,
  leftIdle: boolean,
): Promise<unknown> {
  if (!leftIdle || isWorkoutOpen(client)) await dropLink(slotId, client);
  // The manager finds a client by device: by now that can be a new connection to the same unit.
  const tracked = state.manager.getClient(deviceId);
  if (tracked !== undefined && tracked !== client) return null;
  let error: unknown = null;
  const closing = state.manager.disconnect(deviceId).catch((err: unknown) => {
    error = err;
  });
  if (!(await endsWithin(closing, LINK_CLOSE_MS))) throw linkStillOpen(slotId);
  return error;
}

/** The unit leaves its workout, shows its home screen and stops its motor. */
async function returnToIdle(client: VoltraClient): Promise<void> {
  await client.setMode(TrainingMode.Idle);
  if (isWorkoutOpen(client)) await client.stopRecording();
}

/** Whether the SDK's own disconnect would write a stop first, and wait for it. */
function isWorkoutOpen(client: VoltraClient): boolean {
  return ['preparing', 'ready', 'active', 'stopping'].includes(client.recordingState);
}

async function dropLink(slotId: string, client: VoltraClient): Promise<void> {
  const adapter = client.getAdapter();
  if (adapter === null) return;
  const dropped = adapter.disconnect().catch((err: unknown) => {
    log.info('device.disconnect: could not drop the link through the adapter', err);
  });
  const ended = await endsWithin(dropped, LINK_CLOSE_MS);
  // The link can be gone although the call that closed it never ends.
  if (!ended && client.isConnected) throw linkStillOpen(slotId);
}

/** Whether `work` ended within `ms`. It may still end later, and must not reject then. */
export async function endsWithin(work: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  const ended = await Promise.race([work.then(() => true), limit]);
  clearTimeout(timer);
  return ended;
}

function linkStillOpen(slotId: string): UserFacingError {
  return Object.assign(
    new UserFacingError(
      `The link to the unit on slot \`${slotId}\` did not close in time, so it is still ` +
        "connected and may be loaded. Rack it and use the unit's own controls. Then call " +
        'device.disconnect again, or switch the unit off and on.',
    ),
    { code: 'DISCONNECT_TIMEOUT' },
  );
}
