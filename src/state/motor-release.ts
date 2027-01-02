// The between-sets motor release that waits for the cable to be still (VW-1001).
//
// Ending a set's RECORD and releasing its MOTOR are two steps. `set.end`, the
// inactivity close and the `session.end` cascade close the record at once and
// leave the release here, pending, until live frames show the cable still.
// Dropping the load while the lifter is mid-rep is the hazard this prevents.
//
// Nothing that must act at once goes through here: `device.unload`, the
// spoken stop, the lease surrender and every other emergency path call
// `startBarUnload` directly, and an unload cancels whatever is pending.
//
// A release never outlives its set. A new set on the slot, a disconnect, an
// unload or the device closing its own set clears it, and the fire itself
// re-checks that no set has started since.

import { setTimeout as delay } from 'node:timers/promises';

import {
  CABLE_STILL_HOLD_MS,
  MAX_FRAME_GAP_MS,
  isCableAtRest,
  isFrameStreamStalled,
  noteCableSample,
  type CableSample,
} from './cable-rest.js';
import {
  answerInTime,
  settleSideUnload,
  stopMotorForRest,
  type SetStopOutcome,
  type SideUnload,
} from './device-exit.js';
import { noteSetReleased } from './guided-load-marks.js';
import { noteSetStopResult, readSlotLoadState } from './load-state.js';
import { noteBarRelease, oweOfflineSides } from './bar-release.js';
import { isOnOneBar, releasePartners, unitsOnBar } from './release-reach.js';
import { trackUnitWork } from './unit-work.js';
import type { ServerState, SlotState } from './server-state.js';
import { findPartnerSet } from './slot-pair.js';
import { log } from '../logger.js';

/**
 * Where a deferred release stands. `pending` waits for stillness; `sending` is
 * the stop write in flight; `failed` and `unconfirmed` mean the stop went out
 * but the cable may still be loaded. A confirmed release leaves no record.
 */
export type MotorReleaseStatus = 'pending' | 'sending' | 'failed' | 'unconfirmed';

export interface MotorReleaseRecord {
  status: MotorReleaseStatus;
  setId: string;
  requestedAt: number;
  /** Another slot's open set that is, or may be, on the same bar: the two release together. */
  partner?: { slotId: string; setId: string };
}

/** How `set.end` reports the release: an immediate stop outcome, or still pending. */
export type SetEndRelease = SetStopOutcome | 'pending_until_still';

/**
 * The slot's release record, dropped first if a set has started since: a
 * record that belonged to the previous set must never act on the new one.
 */
export function readMotorRelease(slot: SlotState): MotorReleaseRecord | undefined {
  if (slot.motorRelease === undefined) return undefined;
  if (slot.live.set !== undefined || slot.setStartInFlight === true) {
    clearMotorRelease(slot, 'a new set started');
  }
  return slot.motorRelease;
}

export function clearMotorRelease(slot: SlotState, reason: string): void {
  if (slot.motorRelease === undefined) return;
  log.info(`motor release for set ${slot.motorRelease.setId} cleared: ${reason}`);
  delete slot.motorRelease;
}

/**
 * Clear the record and wait out a stop write already in flight, so a new set
 * never engages while the previous set's release is still on the wire.
 */
export async function settleMotorRelease(slot: SlotState): Promise<void> {
  clearMotorRelease(slot, 'a new set is starting');
  await slot.releaseInFlight;
}

/** Feed one live frame; fires every pending release whose group is now still. */
export function noteCableFrame(
  state: ServerState,
  slot: SlotState,
  sample: CableSample,
  nowMs: number = Date.now(),
): void {
  slot.cableRest = noteCableSample(slot.cableRest ?? {}, sample, nowMs);
  if (slot.motorRelease?.status === 'pending') releaseStillGroup(state, nowMs);
}

/**
 * Leave the slot's release pending until the cable is still, then send it.
 * Resolves with the stop outcome when the cable is already at rest, and with
 * `pending_until_still` otherwise; it never waits for the lifter.
 *
 * A unit that is offline or not recording streams no frames, so a wait on
 * stillness could never end: it would pin the lease and report a loaded cable
 * on a unit that is gone. Those take the pre-VW-1001 path, which cannot drop a
 * held load: the SDK's `endSet` writes nothing unless its own recording state
 * is active, so here it resolves as `not_recording` without touching the motor.
 */
export function requestReleaseWhenStill(
  state: ServerState,
  slot: SlotState,
  endedSet: { setId: string; startedAt: string },
  nowMs: number = Date.now(),
): Promise<SetEndRelease> {
  if (!slot.client.isConnected || !slot.client.isRecording) {
    return stopSlotMotorForRest(state, slot);
  }
  const partner =
    findPartnerSet(state, slot.slotId, endedSet.startedAt) ?? openSetOnBar(state, slot.slotId);
  slot.motorRelease = {
    status: 'pending',
    setId: endedSet.setId,
    requestedAt: nowMs,
    ...(partner !== undefined ? { partner } : {}),
  };
  const fired = releaseStillGroup(state, nowMs);
  return fired.get(slot.slotId) ?? Promise.resolve('pending_until_still');
}

function openSetOnBar(state: ServerState, slotId: string): MotorReleaseRecord['partner'] {
  for (const id of releasePartners(state, slotId)) {
    const set = state.slots.get(id)?.live.set;
    if (set !== undefined) return { slotId: id, setId: set.setId };
  }
  return undefined;
}

/**
 * Units on the slot's bar that no set end will release (VW-1326): none of their reps were seen,
 * or a link drop lost the recording, so their own stop would write nothing.
 */
function loadedWithNoSet(state: ServerState, slotId: string): SlotState[] {
  return releasePartners(state, slotId)
    .map((id) => state.slots.get(id)!)
    .filter(
      (slot) =>
        slot.live.set === undefined &&
        slot.setStartInFlight !== true &&
        slot.releaseInFlight === undefined &&
        readMotorRelease(slot)?.status !== 'pending' &&
        readSlotLoadState(slot) !== 'unloaded',
    );
}

/**
 * Whether a unit with no set keeps its bar loaded for now. A silent one cannot show movement, and
 * the bar was just seen still. An offline one cannot be released, so a bar known to be one waits.
 */
function holdsBar(state: ServerState, loaded: SlotState, ended: SlotState, nowMs: number): boolean {
  if (!loaded.client.isConnected) return isOnOneBar(state, loaded, ended);
  return isMoving(loaded, nowMs);
}

function isMoving(slot: SlotState, nowMs: number): boolean {
  return !isFrameStreamStalled(slot.cableRest, nowMs) && !isCableAtRest(slot.cableRest, nowMs);
}

/** A second side whose set opened, or is starting, only after this one ended holds the bar. */
function isBarInUse(state: ServerState, slot: SlotState): boolean {
  return unitsOnBar(state, slot.slotId).some(
    (other) => other.live.set !== undefined || other.setStartInFlight === true,
  );
}

/**
 * Every slot with a pending release forms one group, plus any partner whose
 * paired set is still running. The group releases together and only when
 * every member is still: two units on one bar must never be left with one
 * side loaded and the other slack.
 */
function releaseStillGroup(
  state: ServerState,
  nowMs: number,
): Map<string, Promise<SetStopOutcome>> {
  const pending = [...state.slots.values()].filter(
    (slot) => readMotorRelease(slot)?.status === 'pending',
  );
  const fired = new Map<string, Promise<SetStopOutcome>>();
  if (pending.length === 0) return fired;
  if (!pending.every((slot) => isReadyToRelease(state, slot, nowMs))) return fired;
  const alsoLoaded = new Set<SlotState>();
  for (const slot of pending) {
    for (const loaded of loadedWithNoSet(state, slot.slotId)) {
      if (holdsBar(state, loaded, slot, nowMs)) return fired;
      alsoLoaded.add(loaded);
    }
  }
  for (const slot of pending) fired.set(slot.slotId, fireRelease(state, slot));
  if (alsoLoaded.size > 0) alsoRelease(state, [...alsoLoaded], fired);
  return fired;
}

/** Unload the units with no set in the same tick; each answer then waits for both. */
function alsoRelease(
  state: ServerState,
  loaded: readonly SlotState[],
  fired: Map<string, Promise<SetStopOutcome>>,
): void {
  const others = loaded.map(({ slotId }) => settleSideUnload(state, slotId));
  oweOfflineSides(
    state,
    loaded.map(({ slotId }) => slotId),
  );
  const stops = [...fired].map(async ([slotId, stop]): Promise<SideUnload> => {
    const outcome = await stop;
    return { slotId, outcome: outcome === 'not_recording' ? 'unconfirmed' : outcome };
  });
  const noted = Promise.all([...stops, ...others]).then((sides) => noteBarRelease(state, sides));
  for (const [slotId, stop] of fired) {
    fired.set(
      slotId,
      Promise.all([stop, noted]).then(([outcome]) => outcome),
    );
  }
}

function isReadyToRelease(state: ServerState, slot: SlotState, nowMs: number): boolean {
  if (!isCableAtRest(slot.cableRest, nowMs) || isBarInUse(state, slot)) return false;
  const partner = slot.motorRelease?.partner;
  if (partner === undefined) return true;
  const partnerSlot = state.slots.get(partner.slotId);
  // A partner that is gone or offline cannot be seen, so neither side releases.
  if (partnerSlot === undefined || !partnerSlot.client.isConnected) return false;
  if (partnerSlot.live.set?.setId === partner.setId) return false;
  return isCableAtRest(partnerSlot.cableRest, nowMs);
}

function fireRelease(state: ServerState, slot: SlotState): Promise<SetStopOutcome> {
  const record = slot.motorRelease;
  if (record === undefined) return Promise.resolve('not_recording');
  record.status = 'sending';
  const outcome = stopSlotMotorForRest(state, slot).then((result) => {
    settleFiredRecord(slot, record, result);
    return result;
  });
  const inFlight = outcome.then(() => undefined);
  slot.releaseInFlight = inFlight;
  void inFlight.then(() => {
    if (slot.releaseInFlight === inFlight) delete slot.releaseInFlight;
  });
  return outcome;
}

/**
 * The between-sets stop for a slot. A release the device confirms after it
 * also settles an uncertain load (VW-998, VW-1012). The answer has a limit (VW-1202): the set
 * is not stored until it comes.
 */
export async function stopSlotMotorForRest(
  state: ServerState,
  slot: SlotState,
): Promise<SetStopOutcome> {
  const { client } = slot;
  return answerInTime<SetStopOutcome>(
    slot,
    {
      exitOwed: false,
      late: 'unconfirmed',
      failed: (outcome) => outcome === 'failed' || outcome === 'unconfirmed',
    },
    async () => {
      const outcome = await trackUnitWork(client, () => stopMotorForRest(client));
      if (slot.client !== client) return outcome;
      noteSetStopResult(slot, outcome === 'confirmed');
      if (outcome === 'confirmed') noteSetReleased(state, slot);
      // The record was settled as unconfirmed when the limit passed.
      if (outcome === 'confirmed' && slot.motorRelease?.status === 'unconfirmed') {
        clearMotorRelease(slot, 'the stop was confirmed late');
      }
      return outcome;
    },
  );
}

/** Keep a record only while the cable may still be loaded; a cleared record stays cleared. */
function settleFiredRecord(
  slot: SlotState,
  record: MotorReleaseRecord,
  result: SetStopOutcome,
): void {
  log.info(`motor release for set ${record.setId} sent once the cable was still: ${result}`);
  if (slot.motorRelease !== record) return;
  if (result === 'failed' || result === 'unconfirmed') record.status = result;
  else delete slot.motorRelease;
}

const HOLD_SECONDS = CABLE_STILL_HOLD_MS / 1000;

const RELEASE_NOTES: Record<MotorReleaseStatus, string> = {
  pending:
    `The set is saved, but the motor is not released yet: the cable stays loaded until live ` +
    `frames show it still for ${HOLD_SECONDS} s. To drop the load now, call device.unload or ` +
    "use the unit's own controls.",
  sending: 'The cable was still and the release is being sent.',
  failed:
    'The release could not be sent, so the motor may still be engaged. Call device.unload ' +
    "or use the unit's own controls.",
  unconfirmed:
    'The release was sent but the device did not confirm it. Check the cable; device.unload ' +
    'retries the release.',
};

const STALLED_NOTE =
  ' No movement data is arriving, so the server cannot see whether the lifter has stopped ' +
  'and will not release on its own until it can.';

/** The other slots this release waits on, so a one-sided hold is never silent. */
function waitingOn(state: ServerState, slot: SlotState): string[] {
  const others = [...state.slots.values()]
    .filter((other) => other !== slot && readMotorRelease(other)?.status === 'pending')
    .map((other) => other.slotId);
  const partner = slot.motorRelease?.partner?.slotId;
  if (partner !== undefined && !others.includes(partner)) others.push(partner);
  for (const { slotId } of loadedWithNoSet(state, slot.slotId)) {
    if (!others.includes(slotId)) others.push(slotId);
  }
  return others;
}

/** Frames that queued up during a save are all read within this long. Our choice. */
const QUEUED_FRAMES_MS = 100;
const FRAME_POLL_MS = 20;

/**
 * Whether the stream has stopped, for an answer that follows a save (VW-1312). A save blocks the
 * process, so after a slow one the newest frame is old whether or not the unit is still sending.
 * Only then does this wait, up to {@link MAX_FRAME_GAP_MS}, for a frame sent after the save:
 * the queued ones cannot tell a live stream from one that stopped during the save.
 */
export async function isStreamStalledAfterSave(slot: SlotState): Promise<boolean> {
  const savedAt = Date.now();
  if (!isFrameStreamStalled(slot.cableRest, savedAt)) return false;
  const requestedAt = readMotorRelease(slot)?.requestedAt;
  if (requestedAt === undefined || isFrameStreamStalled(slot.cableRest, requestedAt)) return true;
  while (Date.now() - savedAt < MAX_FRAME_GAP_MS) {
    await delay(FRAME_POLL_MS);
    const lastFrameAt = slot.cableRest?.lastFrameAt ?? 0;
    if (lastFrameAt > savedAt + QUEUED_FRAMES_MS) return false;
  }
  return true;
}

/** Plain-language account of a slot's release, or undefined when none is outstanding. */
export function describeMotorRelease(
  state: ServerState,
  slot: SlotState,
  nowMs: number = Date.now(),
  stalled: boolean = isFrameStreamStalled(slot.cableRest, nowMs),
): Record<string, unknown> | undefined {
  const record = readMotorRelease(slot);
  if (record === undefined) return undefined;
  const others = record.status === 'pending' ? waitingOn(state, slot) : [];
  const together =
    others.length > 0 ? ` It releases together with ${others.join(', ')}, once all are still.` : '';
  const stalledNote = record.status === 'pending' && stalled ? STALLED_NOTE : '';
  return {
    status: record.status === 'pending' ? 'pending_until_still' : record.status,
    set_id: record.setId,
    requested_at: new Date(record.requestedAt).toISOString(),
    frame_stream: stalled ? 'stalled' : 'live',
    ...(others.length > 0 ? { releases_with: others } : {}),
    note: RELEASE_NOTES[record.status] + together + stalledNote,
  };
}
