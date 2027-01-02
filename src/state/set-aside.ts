// Going on without a unit whose link is lost (VW-1301).
//
// A unit that dropped while it may hold a load refuses every new command, on the other unit too. If
// it cannot be connected again, only the lifter can say to go on without it. That changes what may
// be commanded and nothing else: the unit still reads "may be loaded" everywhere, and keeps its
// marks. It ends when that unit is connected again, never by age.

import type { ServerState, SlotState } from './server-state.js';

type Units = Pick<ServerState, 'slots' | 'setAsideUnits'>;

/** Call it only for a tap that names this unit. False when the unit is connected, and then nothing changes. */
export function setAsideUnit(state: Units, deviceId: string): boolean {
  if (connectedSlots(state).some(({ client }) => client.connectedDeviceId === deviceId)) {
    return false;
  }
  state.setAsideUnits ??= new Set();
  state.setAsideUnits.add(deviceId);
  return true;
}

/** The unit is connected again, so a later drop must be answered anew. */
export function takeBackUnit(state: Units, deviceId: string): void {
  state.setAsideUnits?.delete(deviceId);
}

export function isSetAside({ setAsideUnits }: Units, { client, live }: SlotState): boolean {
  if (setAsideUnits === undefined || setAsideUnits.size === 0 || client.isConnected) return false;
  const { deviceId } = live.snapshotDevice();
  return deviceId !== undefined && setAsideUnits.has(deviceId);
}

export interface LeftOutUnit {
  deviceId: string;
  /** The slot it was last on, when it still has one. */
  slot: string | null;
}

/** Every unit the lifter went on without. Each may be loaded, whatever it read last. */
export function leftOutUnits(state: Units): LeftOutUnit[] {
  const slots = [...state.slots.values()];
  return [...(state.setAsideUnits ?? [])].map((deviceId) => {
    const last = slots.find((slot) => slot.live.snapshotDevice().deviceId === deviceId);
    return { deviceId, slot: last?.slotId ?? null };
  });
}

/** The lifter went on with one unit, so a lift that needs two on one bar cannot be done. */
export function isOnOneUnit(state: Units): boolean {
  return (state.setAsideUnits?.size ?? 0) > 0 && connectedSlots(state).length < 2;
}

function connectedSlots({ slots }: Units): SlotState[] {
  return [...slots.values()].filter(({ client }) => client.isConnected);
}
