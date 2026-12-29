// A unit's load doubt follows the unit, not the slot (VW-1200).
//
// The mark lives on the slot (`loadUncertainty`), but a slot can lose its unit:
// `device.disconnect` deletes a non-primary slot, and another unit can be
// connected to a slot whose own unit dropped. The mark is then kept here by
// device id, and handed to the slot the same unit next connects on. It leaves
// only that way, never by age. A server restart loses it.

import type { VoltraClient } from '@voltras/node-sdk';

import type { LoadUncertainty } from './load-state.js';
import type { ServerState, SlotState } from './server-state.js';

/** Keep the slot's mark under its unit's id, for a slot that is being removed. */
export function stowLoadMark(state: ServerState, slot: SlotState): void {
  const deviceId = deviceIdOf(slot);
  if (deviceId === undefined || slot.loadUncertainty === undefined) return;
  state.stowedLoadMarks ??= new Map();
  state.stowedLoadMarks.set(
    deviceId,
    mergeMarks(slot.loadUncertainty, state.stowedLoadMarks.get(deviceId)),
  );
  delete slot.loadUncertainty;
}

/**
 * Hand a newly connected unit's mark to its slot, before the slot takes the new
 * client. A mark the slot still carries for another unit is stowed first; one
 * whose unit is not known stays, because it could be this one's.
 */
export function handOverLoadMark(
  state: ServerState,
  slot: SlotState,
  incoming: Pick<VoltraClient, 'connectedDeviceId'>,
): void {
  const deviceId = incoming.connectedDeviceId;
  if (typeof deviceId !== 'string') return;
  const previous = deviceIdOf(slot);
  if (previous !== undefined && previous !== deviceId) stowLoadMark(state, slot);
  const carried = [takeStowed(state, deviceId), ...takeFromOtherSlots(state, slot, deviceId)];
  for (const mark of carried) {
    if (mark !== undefined) slot.loadUncertainty = mergeMarks(mark, slot.loadUncertainty);
  }
}

function takeStowed(state: ServerState, deviceId: string): LoadUncertainty | undefined {
  const mark = state.stowedLoadMarks?.get(deviceId);
  state.stowedLoadMarks?.delete(deviceId);
  return mark;
}

/**
 * The unit's mark on any other slot. An offline slot gives it up: the unit is
 * here now, and nothing could settle it there. A slot still connected to the
 * same unit keeps its own, so both read `unknown`.
 */
function takeFromOtherSlots(
  state: ServerState,
  slot: SlotState,
  deviceId: string,
): (LoadUncertainty | undefined)[] {
  return [...state.slots.values()]
    .filter((other) => other !== slot && deviceIdOf(other) === deviceId)
    .map((other) => {
      const mark = other.loadUncertainty;
      if (!other.client.isConnected) delete other.loadUncertainty;
      return mark;
    });
}

/** One mark from two for the same unit: the first one's reason, and either one's running flow. */
function mergeMarks(mark: LoadUncertainty, other: LoadUncertainty | undefined): LoadUncertainty {
  const flowMayRun = mark.flowMayRun === true || other?.flowMayRun === true;
  return {
    reason: mark.reason,
    since: Math.min(mark.since, other?.since ?? mark.since),
    // The next connection clears the motor state, so any report it brings is fresh.
    motorStateAtTimeout: 'unknown',
    ...(flowMayRun ? { flowMayRun: true } : {}),
  };
}

/** The unit on the slot, or the last one: the client forgets its id once the link is gone. */
function deviceIdOf(slot: SlotState): string | undefined {
  return slot.client.connectedDeviceId ?? slot.live.snapshotDevice().deviceId;
}
