// A unit's load doubt follows the unit, not the slot (VW-1200).
//
// The mark lives on the slot (`loadUncertainty`), but a slot can lose its unit:
// `device.disconnect` deletes a non-primary slot, and another unit can be
// connected to a slot whose own unit dropped. The mark is then kept here by
// device id, and handed to the slot the same unit next connects on. It leaves
// only that way, never by age. A server restart loses it, except for a guided load that
// may still run (`guided-load-marks.ts`).

import type { VoltraClient } from '@voltras/node-sdk';

import { takeUnreadMark } from './guided-load-marks.js';
import type { LoadStateSlot, LoadUncertainty } from './load-state.js';
import type { ServerState, SlotState } from './server-state.js';
import { takeBackUnit } from './set-aside.js';

/**
 * A unit as a write found it: the client the write goes to, and the device it is.
 * Bound before the first wait, because the slot can lose the unit, or take
 * another one, before the write ends.
 */
export interface BoundUnit {
  readonly slot: SlotState;
  readonly client: VoltraClient;
  /** Unset only when the client had no link at the time. */
  readonly deviceId: string | undefined;
}

/** Reads plain fields only: it runs just before an unload write, which nothing may hold up. */
export function bindUnit(slot: SlotState): BoundUnit {
  return { slot, client: slot.client, deviceId: slot.client.connectedDeviceId ?? undefined };
}

/** Whether the slot still has the connection the unit was bound on, so a result may settle it. */
export function isStillBound({ slot, client }: BoundUnit): boolean {
  return slot.client === client;
}

/**
 * The unit as it can be written to now: on the connection it was bound on, on
 * whichever slot holds that, or on a newer connection to the same device. Never
 * another unit, and undefined when no slot holds it. Never throws, so a release
 * can go through here (VW-1217).
 */
export function locateUnit(state: ServerState, unit: BoundUnit): BoundUnit | undefined {
  const slots = [...state.slots.values()];
  const holder =
    slots.find((slot) => slot.client === unit.client) ??
    slots.find(
      ({ client }) =>
        client.isConnected &&
        unit.deviceId !== undefined &&
        client.connectedDeviceId === unit.deviceId,
    );
  return holder === undefined ? undefined : bindUnit(holder);
}

/**
 * Raise a load doubt about the unit wherever it is now: on the slot it was bound
 * on, on the slot it has moved to, or kept under its id when it is on none. The
 * slot it was bound on never takes a doubt about a unit it no longer has.
 */
export function raiseLoadDoubt(
  state: ServerState,
  unit: BoundUnit,
  raise: (holder: LoadStateSlot) => void,
): void {
  const { slot, client } = unit;
  // A slot removed since keeps a copy too, for the caller that reports on it.
  if (isStillBound(unit)) raise(slot);
  if (isStillBound(unit) && state.slots.get(slot.slotId) === slot) return;
  const deviceId = unit.deviceId ?? deviceIdOf(slot);
  if (deviceId === undefined) return;
  const holder = findHolder(state, deviceId);
  if (holder !== undefined) {
    raise(holder);
    return;
  }
  const absent: LoadStateSlot = { client };
  raise(absent);
  if (absent.loadUncertainty !== undefined) stow(state, deviceId, absent.loadUncertainty);
}

/** Whether the unit may still engage, read from wherever its mark is now. */
export function mayUnitEngage(state: ServerState, unit: BoundUnit): boolean {
  return markOf(state, unit)?.flowMayRun === true;
}

/** What to read a unit's load from, once it may have left the slot it was bound on. */
export interface UnitReading {
  source: LoadStateSlot;
  /** The unit is on no slot, so nothing here can write to it. */
  departed: boolean;
}

/** Never reads another unit that has taken the slot since (VW-1217). */
export function readUnit(state: ServerState, unit: BoundUnit): UnitReading {
  const located = locateUnit(state, unit);
  if (located !== undefined) return { source: located.slot, departed: false };
  const mark = markOf(state, unit);
  const source: LoadStateSlot = { client: unit.client };
  if (mark !== undefined) source.loadUncertainty = mark;
  return { source, departed: true };
}

function markOf(state: ServerState, unit: BoundUnit): LoadUncertainty | undefined {
  if (isStillBound(unit)) return unit.slot.loadUncertainty;
  if (unit.deviceId === undefined) return undefined;
  const holder = findHolder(state, unit.deviceId);
  if (holder !== undefined) return holder.loadUncertainty;
  return state.stowedLoadMarks?.get(unit.deviceId);
}

/** The slot connected to the unit, or else the one that last was. */
function findHolder(state: ServerState, deviceId: string): SlotState | undefined {
  const held = [...state.slots.values()].filter((slot) => deviceIdOf(slot) === deviceId);
  return held.find((slot) => slot.client.isConnected) ?? held[0];
}

/** Keep the mark of a unit that is leaving its slot: on another slot connected to it, or under its id. */
export function stowLoadMark(state: ServerState, slot: SlotState): void {
  const deviceId = deviceIdOf(slot);
  const mark = slot.loadUncertainty;
  if (deviceId === undefined || mark === undefined) return;
  const holder = [...state.slots.values()].find(
    (other) => other !== slot && other.client.connectedDeviceId === deviceId,
  );
  if (holder !== undefined) holder.loadUncertainty = mergeMarks(mark, holder.loadUncertainty);
  else stow(state, deviceId, mark);
}

function stow(state: ServerState, deviceId: string, mark: LoadUncertainty): void {
  state.stowedLoadMarks ??= new Map();
  state.stowedLoadMarks.set(deviceId, mergeMarks(mark, state.stowedLoadMarks.get(deviceId)));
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
  takeBackUnit(state, deviceId);
  const previous = deviceIdOf(slot);
  if (previous !== undefined && previous !== deviceId) {
    stowLoadMark(state, slot);
    delete slot.loadUncertainty;
  }
  const carried = [takeStowed(state, deviceId), ...takeFromOtherSlots(state, slot, deviceId)];
  for (const mark of carried) {
    if (mark !== undefined) slot.loadUncertainty = mergeMarks(mark, slot.loadUncertainty);
  }
}

function takeStowed(state: ServerState, deviceId: string): LoadUncertainty | undefined {
  const mark = state.stowedLoadMarks?.get(deviceId);
  state.stowedLoadMarks?.delete(deviceId);
  return mark ?? takeUnreadMark(state, deviceId);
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
