// Which other units a release must also reach (VW-1326).
//
// Two units on one bar release together, whenever each side was first seen: a second side seen
// late, never, or only before a link drop holds the same bar. So the lift's setup decides, not
// the start times. When nothing says how the units are joined they count as joined: an extra
// release is harmless and a missed one leaves a bar loaded on one side.
//
// Releases only. What a load command may act on is `held-bar.ts`.

import { barLiftKind } from '../exercises/bar-lift.js';
import { readLiftUnits } from '../plan/lift-units.js';
import { readStaleLiveSession } from './idle-session-close.js';
import { readSlotLoadState } from './load-state.js';
import type { ServerState, SlotState } from './server-state.js';
import type { SetStartSubscriber } from './set-start-seam.js';
import { barPartners } from './slot-pair.js';

/** What a lift's setup says about its units. Absent from the map: not known. */
export type LiftJoin = 'bar' | 'apart';

/** What is being read for one lift; `join` is missing until the read ends. */
export interface LiftJoinEntry {
  join?: LiftJoin;
}

/**
 * Read the lift's setup card into memory, because a release cannot wait for the store. The old
 * answer goes first, so a card that is being read, or cannot be, counts as not known.
 */
export async function refreshLiftJoin(
  state: ServerState,
  exerciseId: string | undefined,
): Promise<void> {
  if (exerciseId === undefined) return;
  const joins = (state.liftJoins ??= new Map());
  const entry: LiftJoinEntry = {};
  joins.set(exerciseId, entry);
  const units = await readLiftUnits(state, exerciseId);
  if (units === 'shared_bar') entry.join = 'bar';
  if (units === 'separate' || units === 'one_unit') entry.join = 'apart';
}

export const refreshLiftJoinOnStart: SetStartSubscriber = (state, event) =>
  refreshLiftJoin(state, liftOf(state.slots.get(event.slotId)));

/** Every other slot a release of this one goes to as well. Sets started together still pair. */
export function releasePartners(state: ServerState, slotId: string): string[] {
  const onBar = unitsOnBar(state, slotId).map((slot) => slot.slotId);
  return [...new Set([...barPartners(state, slotId), ...onBar])];
}

/** The other slots whose unit is, or may be, on one bar with this slot's. */
export function unitsOnBar(state: ServerState, slotId: string): SlotState[] {
  const slot = state.slots.get(slotId);
  if (slot === undefined) return [];
  return [...state.slots.values()].filter(
    (other) => other !== slot && hasUnit(other) && mayShareBar(state, slot, other),
  );
}

/** Whether the setup or the catalog says the two units are on one bar. */
export function isOnOneBar(state: ServerState, a: SlotState, b: SlotState): boolean {
  return joinOf(state, a) === 'bar' || joinOf(state, b) === 'bar';
}

function mayShareBar(state: ServerState, slot: SlotState, other: SlotState): boolean {
  if (isOnOneBar(state, slot, other)) return true;
  if (joinOf(state, slot) === 'apart' || joinOf(state, other) === 'apart') return false;
  return !areTwoPeople(state, slot, other);
}

function joinOf(state: ServerState, slot: SlotState): LiftJoin | undefined {
  const exerciseId = liftOf(slot);
  if (exerciseId === undefined) return undefined;
  const stated = state.liftJoins?.get(exerciseId)?.join;
  return stated ?? (barLiftKind(exerciseId) === null ? undefined : 'bar');
}

function liftOf(slot: SlotState | undefined): string | undefined {
  return slot?.live.set?.exerciseId ?? slot?.live.session?.exerciseId;
}

/**
 * Only when each unit was given its own name in this workout. A bar released on one side is worse
 * than a second person's load dropping, so a missing name, or one left from before, proves nothing.
 */
function areTwoPeople(state: ServerState, a: SlotState, b: SlotState): boolean {
  const [first, second] = [nameToday(state, a), nameToday(state, b)];
  return first !== undefined && second !== undefined && first !== second;
}

function nameToday(state: ServerState, slot: SlotState): string | undefined {
  const { session, set } = slot.live;
  if (session === undefined) return undefined;
  if (readStaleLiveSession(state, slot.slotId, new Date()) !== undefined) return undefined;
  return set?.lifter ?? session.lifter;
}

/** A slot no unit has used would only add a false "not released". */
function hasUnit(slot: SlotState): boolean {
  return slot.client.isConnected || readSlotLoadState(slot) !== 'unloaded';
}
