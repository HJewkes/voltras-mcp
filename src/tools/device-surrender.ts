// Hand the device over safely (VMCP-01.61).
//
// Any transfer of the write-lease from one client to another has to leave the
// device in a state the next holder can actually use, and leave the previous
// holder's work persisted. Dropping the cable's load is NOT sufficient:
//
//   - `unloadSingleSlot` unloads and exits guided load but never ends the live set,
//     so the victim's `slot.live.set` stays `status: 'active'`. The new holder's
//     `set.start` then throws `SET_ALREADY_ACTIVE` and the takeover yields a
//     device nobody can lift on.
//   - A stranded active set pins the lease forever (see `isDeviceEngaged`), so
//     the new holder's lease can never idle-expire.
//   - Worst: the previous holder is now lease-denied on `set.end`, so its reps
//     are never written. Silent data loss.
//
// So surrender = FINALIZE the set (which persists it) and unload. Order
// matters: `finalizeSet` reads live device state to stamp the stored row, so
// that read must come before the unload changes it. It also must come before
// the unload's guided-load teardown, which would otherwise reap the set itself
// as a partial.
//
// Both hold without making a release wait on a save (VW-1018). Called without
// a motor stop, `finalizeSet` takes everything it reads from the device before
// its first await: the set is closed, its row built and handed to the store in
// that synchronous prefix. So every held slot's finalize is started first, and
// then every unload write goes out in the same tick, before any read-back and
// before any save settles. Two units on one bar release together, and a slow,
// failing or offline side never delays the other's release. The between-sets
// stop the finalize would have sent is the same motor command the unload
// sends, so dropping it loses nothing.
//
// An offline slot gets no unload write, so it is released only if it held
// nothing (VW-1025). A slot whose link dropped while it may have been loaded
// carries the load-uncertainty mark (VW-1012), and the unit can hold the load
// with no link: that slot reports `unloaded: false` and counts as a failed
// unload, exactly like an unconfirmed release. The mark is read before any
// finalize starts, so nothing this surrender does can change the answer.

import { finalizeSet } from './set-tools.js';
import { setTimeout as delay } from 'node:timers/promises';
import { settleSideUnload, type SideUnload } from '../state/device-exit.js';
import type { StoredSet } from '../store/types.js';
import { cancelSetStart } from '../state/set-start-latch.js';
import { bindUnit, mayUnitEngage, type BoundUnit } from '../state/device-load-marks.js';
import { isDeviceEngaged, type ServerState } from '../state/server-state.js';
import { RELEASE_PENDING_NOTE, isReleaseHeld } from '../state/unload-hold.js';
import { log } from '../logger.js';
import { mapSdkError } from '../errors.js';

/** How long to wait for an in-flight `set.start` to install its set. */
const SET_START_SETTLE_TIMEOUT_MS = 3000;
const SET_START_POLL_MS = 10;

/**
 * Accumulate errors rather than overwrite. A slot that failed to finalize AND
 * failed to unload must report both — reporting only the unload error would
 * hide the data-loss half.
 */
function appendError(outcome: SlotSurrender, message: string): void {
  outcome.error = outcome.error === undefined ? message : `${outcome.error}; ${message}`;
}

/**
 * Block until no slot has a `set.start` mid-flight, or the timeout expires.
 * Bounded: a wedged radio must not make surrender hang forever — proceeding
 * without the set installed is worse than nothing, but hanging is worse still.
 */
async function waitForSetStartsToSettle(state: ServerState): Promise<boolean> {
  const deadline = Date.now() + SET_START_SETTLE_TIMEOUT_MS;
  while (Date.now() < deadline) {
    let pending = false;
    for (const slot of state.slots.values()) {
      if (slot.setStartInFlight === true) pending = true;
    }
    if (!pending) return true;
    await delay(SET_START_POLL_MS);
  }
  log.warn('surrender: a set.start was still in flight after the settle timeout');
  // A start that still lands must not start the motor or open a set: nobody would be left to
  // end it. One whose start write was already queued is released again (`motor-start.ts`).
  for (const slot of state.slots.values()) {
    if (slot.setStartInFlight === true) cancelSetStart(slot);
  }
  return false;
}

/** What happened to one slot during a surrender. */
export interface SlotSurrender {
  slotId: string;
  /** setId of a set finalized (and persisted) on the way out, if any. */
  finalizedSetId: string | null;
  /** False when the cable may still be loaded — the caller must say so. */
  unloaded: boolean;
  /** Present when a step failed; the message is safe to show a user. */
  error?: string;
}

export interface SurrenderResult {
  slots: SlotSurrender[];
  /**
   * False when a `set.start` was STILL in flight when we gave up waiting. It is
   * cancelled then, so it opens no set if it lands later (VW-1198), but the motor
   * may have started: the caller refuses the transfer unless told to accept that.
   */
  setStartsSettled: boolean;
  /**
   * True when at least one slot may still be loaded: a connected slot whose
   * unload failed or went unconfirmed, or an offline slot that may have held a
   * load when its link dropped. An offline slot that held nothing never counts.
   */
  anyUnloadFailed: boolean;
  /** True when every slot that may hold a load still may — the dangerous case. */
  allUnloadsFailed: boolean;
}

/**
 * Finalize any active set and drop the load on every connected slot.
 *
 * Failures are captured per slot rather than thrown: one wedged slot must not
 * stop the others from being made safe. The caller decides what a failure
 * means — {@link SurrenderResult} exists so a forced takeover can tell the user
 * "the cable may still be loaded" instead of assuming it isn't.
 */
export async function surrenderDevice(state: ServerState): Promise<SurrenderResult> {
  // Let any in-flight `set.start` finish installing its set before we finalize.
  // `set.start` engages the motor and only calls `live.startSet` after the BLE
  // round-trip, clearing `setStartInFlight` after THAT. Surrendering inside
  // that window would finalize nothing (there is no set yet), and the caller's
  // continuation would then install an active set on a device it no longer
  // owns — re-orphaning exactly what surrender exists to prevent.
  const setStartsSettled = await waitForSetStartsToSettle(state);

  // Every finalize first, then every unload write in this same tick: see the
  // header for why neither loop may await.
  const slotIds = [...state.slots.keys()];
  // Bound now: a disconnect during the waits below can take a unit off its slot.
  const units = [...state.slots.values()].map(bindUnit);
  const heldOffline = new Set(slotIds.filter((slotId) => mayHoldLoadOffline(state, slotId)));
  const saves = slotIds.map((slotId) => startFinalize(state, slotId));
  const sides = slotIds.map((slotId) => settleSideUnload(state, slotId));
  const [saved, released] = await Promise.all([Promise.all(saves), Promise.all(sides)]);

  const slots = released.map((side, i) =>
    toSlotSurrender(state, units[i]!, saved[i]!, side, heldOffline),
  );
  const unloadFailures = slots.filter((slot) => !slot.unloaded).length;
  const mayHoldLoad = released.filter((side) => isReleaseOutstanding(side, heldOffline)).length;
  return {
    slots,
    setStartsSettled,
    anyUnloadFailed: unloadFailures > 0,
    allUnloadsFailed: mayHoldLoad > 0 && unloadFailures === mayHoldLoad,
  };
}

/**
 * Whether letting go of the lease must surrender first: the device is engaged,
 * or an offline unit may still hold a load (VW-1027). The offline half stays
 * out of {@link isDeviceEngaged}, which also pins the lease: a unit that never
 * comes back must not hold a lease forever.
 */
export function needsSurrender(state: ServerState): boolean {
  if (isDeviceEngaged(state)) return true;
  return [...state.slots.keys()].some((slotId) => mayHoldLoadOffline(state, slotId));
}

/** Warn about every slot a surrender could not show released; nobody reads the result. */
export function logUnreleasedSlots(result: SurrenderResult, context: string): void {
  for (const slot of result.slots) {
    if (slot.unloaded) continue;
    log.warn(`${context}: slot ${slot.slotId} may still be loaded: ${slot.error ?? 'unknown'}`);
  }
}

/** An offline slot whose link dropped while it may have been loaded (VW-1012). */
function mayHoldLoadOffline(state: ServerState, slotId: string): boolean {
  const slot = state.slots.get(slotId);
  return slot !== undefined && !slot.client.isConnected && slot.loadUncertainty !== undefined;
}

/** Whether the side needed a release: every connected side, and an offline one that may be loaded. */
function isReleaseOutstanding(side: SideUnload, heldOffline: ReadonlySet<string>): boolean {
  return side.outcome !== 'offline' || heldOffline.has(side.slotId);
}

const OFFLINE_MAY_BE_LOADED =
  'the unit is offline and its connection dropped while the cable may have been loaded, ' +
  "so it may still hold the load; release it with the unit's own controls before lifting";

const MAY_STILL_ENGAGE =
  'the guided load could not be ended, so the unit may still engage; keep hands off once it is racked and ' +
  "use the unit's own controls before lifting";

/** One slot's save: the finalized set's id, or why it could not be saved. */
type SaveOutcome = { setId: string | null } | { error: unknown };

/**
 * Start the slot's finalize without a motor stop, so its synchronous prefix
 * reads the device before any unload is written. Never rejects or throws: a
 * save that fails must not stop the unload writes that follow it.
 */
function startFinalize(state: ServerState, slotId: string): Promise<SaveOutcome> {
  const onError = (error: unknown): SaveOutcome => {
    log.error(`surrender: could not finalize set on slot ${slotId}`, error);
    return { error };
  };
  try {
    return finalizeSet(state, slotId, { cause: 'tool', disengageMotor: false }).then(
      (stored: StoredSet | undefined): SaveOutcome => ({ setId: stored?.id ?? null }),
      onError,
    );
  } catch (error) {
    return Promise.resolve(onError(error));
  }
}

/** Fold one slot's save and release into its report, the save's error first. */
function toSlotSurrender(
  state: ServerState,
  unit: BoundUnit,
  save: SaveOutcome,
  side: SideUnload,
  heldOffline: ReadonlySet<string>,
): SlotSurrender {
  const outcome: SlotSurrender = {
    slotId: side.slotId,
    finalizedSetId: 'setId' in save ? save.setId : null,
    unloaded: side.outcome === 'confirmed' || !isReleaseOutstanding(side, heldOffline),
  };
  if ('error' in save) {
    appendError(outcome, `failed to finalize the active set: ${mapSdkError(save.error).message}`);
  }
  const mayEngage = mayUnitEngage(state, unit);
  if (side.outcome === 'unconfirmed') {
    // A side can be both held and still able to engage, so both notes are kept.
    if (isReleaseHeld(unit.slot)) {
      appendError(outcome, RELEASE_PENDING_NOTE);
    } else if (!mayEngage) {
      appendError(outcome, 'the unload was sent but the device did not confirm the release');
    }
  } else if (side.outcome === 'offline' && heldOffline.has(side.slotId)) {
    appendError(outcome, OFFLINE_MAY_BE_LOADED);
  } else if (side.outcome === 'failed') {
    appendError(outcome, `failed to unload: ${mapSdkError(side.error).message}`);
    log.error(`surrender: could not unload slot ${side.slotId}`, side.error);
  }
  if (mayEngage && !outcome.unloaded) appendError(outcome, MAY_STILL_ENGAGE);
  return outcome;
}
