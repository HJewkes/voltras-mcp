import type { Snapshot } from '../../dashboard/spa/adapter';
import type { LoadTarget } from './load-view';

/** One unit that a load may or may not have reached. */
export interface DoubtedUnit {
  slot: string;
  /** Which unit it is, since two units can swap slots. */
  deviceId?: string;
  /**
   * When the server was done with the tap, by its own clock. Absent while nobody can say that the
   * tap will write nothing more, and then only an answer to a tap ends the doubt.
   */
  endedAt?: number;
}

/** The load nobody could confirm, and the units it is about. `slots` is where those are now. */
export type LoadDoubt = LoadTarget & { doubted: DoubtedUnit[] };

type Units = Snapshot['devices'];

/** The units a tap goes to, as they are when it is sent. */
export function unitsOfTap({ slots }: LoadTarget, devices: Units): DoubtedUnit[] {
  return slots.map((slot) => {
    const deviceId = devices.find(({ slotId }) => slotId === slot)?.device.deviceId;
    return deviceId === undefined ? { slot } : { slot, deviceId };
  });
}

/** The new doubt, with every unit an older one was about. */
export function joinDoubt(
  target: LoadTarget,
  units: readonly DoubtedUnit[],
  older: LoadDoubt | null,
  endedAt?: number,
): LoadDoubt {
  const before = older?.doubted ?? [];
  const added = units.map((unit) => {
    // An older tap that may still write is not over because a newer one is.
    const isOver = before.every((old) => !isSameUnit(old, unit) || old.endedAt !== undefined);
    return endedAt !== undefined && isOver ? { ...unit, endedAt } : unit;
  });
  const others = before.filter((old) => !added.some((unit) => isSameUnit(old, unit)));
  return about(target, [...added, ...others]);
}

/** What is left of a doubt once the units in these slots have answered a tap. */
export function withoutSlots(doubt: LoadDoubt | null, heard: readonly string[]): LoadDoubt | null {
  if (doubt === null) return null;
  return orNull(
    doubt,
    doubt.doubted.filter(({ slot }) => !heard.includes(slot)),
  );
}

/**
 * Follow each unit to the slot it is in now, and drop those that had a load set and read back since
 * the tap was over, whoever asked for it.
 */
export function hearUnits(doubt: LoadDoubt, devices: Units): LoadDoubt | null {
  const left = doubt.doubted.flatMap((unit) => {
    const entry = findUnit(unit, devices);
    if (entry === undefined) return [unit];
    const { loadConfirmedAt } = entry;
    const isHeard =
      unit.endedAt !== undefined && loadConfirmedAt !== undefined && loadConfirmedAt > unit.endedAt;
    return isHeard ? [] : [{ ...unit, slot: entry.slotId }];
  });
  return orNull(doubt, left);
}

/**
 * The doubt, or null while the lift on screen uses none of its units (VW-1143). It is kept either
 * way, and is back with the next lift that does. Units nobody can name count as used.
 */
export function doubtForLift(doubt: LoadDoubt | null, snapshot: Snapshot | null): LoadDoubt | null {
  const ofLift = snapshot?.offeredLoad?.slots;
  if (doubt === null || ofLift === undefined) return doubt;
  // A set can run on a unit that the setup card does not name.
  const inSet = snapshot!.devices.filter(({ sets }) => sets?.active != null);
  const used = [...ofLift, ...inSet.map(({ slotId }) => slotId)];
  return doubt.slots.some((slot) => used.includes(slot)) ? doubt : null;
}

/** A unit that moved can still be listed on its old slot, offline. */
function findUnit({ deviceId }: DoubtedUnit, devices: Units): Units[number] | undefined {
  if (deviceId === undefined) return undefined;
  const entries = devices.filter(({ device }) => device.deviceId === deviceId);
  return entries.find(({ device }) => device.connected === true) ?? entries[0];
}

function isSameUnit(a: DoubtedUnit, b: DoubtedUnit): boolean {
  if (a.deviceId === undefined || b.deviceId === undefined) return a.slot === b.slot;
  return a.deviceId === b.deviceId;
}

const orNull = (target: LoadTarget, doubted: DoubtedUnit[]): LoadDoubt | null =>
  doubted.length === 0 ? null : about(target, doubted);

function about(target: LoadTarget, doubted: DoubtedUnit[]): LoadDoubt {
  return { ...target, doubted, slots: [...new Set(doubted.map(({ slot }) => slot))] };
}
