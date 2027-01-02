// What a release that reached a second unit still has to do once its writes are out (VW-1326):
// say so, reach a unit that was offline when it comes back, and keep a side that starts after the
// release from ending up as the only loaded one.

import { randomUUID } from 'node:crypto';

import { log } from '../logger.js';
import { UserFacingError } from '../user-facing-error.js';
import { settleSideUnload, type SideUnload } from './device-exit.js';
import { readSlotLoadState } from './load-state.js';
import { isOnOneBar } from './release-reach.js';
import type { ServerState, SlotState } from './server-state.js';
import type { SetStartSubscriber } from './set-start-seam.js';

export interface BarRelease {
  id: string;
  atMs: number;
  sides: { slot: string; verdict: SideUnload['outcome'] }[];
}

/** A release this unit missed because its link was down. */
export interface OwedRelease {
  deviceId: string | undefined;
}

/** How long a page and an answer count a release as the latest news. */
const BAR_RELEASE_NEWS_MS = 6000;

/** Keep what each side of a release reported, for the answer and the page. */
export function noteBarRelease(state: ServerState, sides: readonly SideUnload[]): void {
  state.barRelease = {
    id: randomUUID(),
    atMs: Date.now(),
    sides: sides.map(({ slotId, outcome }) => ({ slot: slotId, verdict: outcome })),
  };
  for (const { slotId, outcome } of sides) {
    if (outcome !== 'confirmed') log.warn(`a release of one bar: ${slotId} is ${outcome}`);
  }
}

/** Owe the release to each unit it could not be written to. Call it once the writes are out. */
export function oweOfflineSides(state: ServerState, slotIds: readonly string[]): void {
  for (const slotId of slotIds) {
    const slot = state.slots.get(slotId);
    if (slot === undefined || slot.client.isConnected) continue;
    slot.releaseOwed = { deviceId: slot.live.snapshotDevice().deviceId };
  }
}

/** The latest release that reached two units, while it is news. */
export function recentBarRelease(
  state: Pick<ServerState, 'barRelease'>,
  nowMs: number = Date.now(),
): BarRelease | undefined {
  const release = state.barRelease;
  return release !== undefined && nowMs - release.atMs < BAR_RELEASE_NEWS_MS ? release : undefined;
}

/** Send a release the unit missed, now that it is back. Called on a connect and on each frame. */
export function deliverOwedRelease(state: ServerState, slot: SlotState): void {
  const owed = slot.releaseOwed;
  if (owed === undefined || !slot.client.isConnected) return;
  delete slot.releaseOwed;
  if (slot.client.connectedDeviceId !== owed.deviceId) return;
  if (readSlotLoadState(slot) !== 'unloaded') releaseLateSide(state, slot);
}

/**
 * A set that opened by itself on the second side of a bar whose first side was released in its
 * own open set: release it too. A set somebody started on purpose ends what was owed before it.
 */
export const releaseLateSideOnStart: SetStartSubscriber = async (state, { slotId }) => {
  const slot = state.slots.get(slotId);
  const openedItself = slot?.live.set?.autoCreatedBy === 'idle_rep';
  if (slot !== undefined && openedItself) {
    deliverOwedRelease(state, slot);
    if (isOtherSideReleased(state, slot) && readSlotLoadState(slot) !== 'unloaded') {
      releaseLateSide(state, slot);
    }
  }
  for (const each of state.slots.values()) delete each.releaseOwed;
};

/** Refuse to load one side of a bar whose other side was released in a set that is still open. */
export function assertBarNotReleased(state: ServerState, slot: SlotState): void {
  if (!isOtherSideReleased(state, slot)) return;
  const message =
    `Not started: the other unit on this bar was released, so slot \`${slot.slotId}\` would be the ` +
    'only loaded side. End the open set, then start both units together.';
  throw Object.assign(new UserFacingError(message), { code: 'START_CALLED_OFF' });
}

function isOtherSideReleased(state: ServerState, slot: SlotState): boolean {
  return [...state.slots.values()].some(
    (other) =>
      other !== slot &&
      other.live.set !== undefined &&
      other.releasedSetId === other.live.set.setId &&
      isOnOneBar(state, slot, other) &&
      readSlotLoadState(other) === 'unloaded',
  );
}

function releaseLateSide(state: ServerState, slot: SlotState): void {
  log.warn(`slot ${slot.slotId} was still loaded after its bar was released; releasing it`);
  void settleSideUnload(state, slot.slotId).then((side) => noteBarRelease(state, [side]));
}
