// A release that has not finished in time (VW-1198).
//
// The SDK sends one unit's writes in turn and with no time limit (`NoblePeripheral.write` on
// the node adapter): a write that hangs keeps every later one waiting, a release included. The
// unload answers after `UNLOAD_ANSWER_MS`, but its release is still queued and can land at any
// time. Until it has finished, the slot is held: its load reads `unknown` and nothing may load
// it or start its motor.
//
// The queue also makes the end of the hold safe: once the unload has settled, so has every
// write queued before it. A link drop ends the hold too, because a reconnect dials a new
// peripheral with an empty queue, and the old one refuses whatever it still holds.

import { UserFacingError } from '../user-facing-error.js';

/**
 * How long an unload may take before it is answered as unconfirmed. Past the 4 s in which the
 * SDK itself waits for the unit's report, so a slow report is still heard.
 */
export const UNLOAD_ANSWER_MS = 5000;

/** The unloads running on one slot. Deleted when the last one settles or the link drops. */
export interface UnloadHold {
  running: number;
  /** One of them passed its deadline. */
  held: boolean;
  /** One of them still has a guided-load exit to send, which a link drop would lose. */
  exitOwed: boolean;
  /** Settles when every one so far has its answer: a result, or the deadline. Never rejects. */
  answered: Promise<unknown>;
}

const releases = new WeakMap<object, number>();

/** Count a release that is about to be written to this client, whoever asked for it. */
export function countRelease(client: object): void {
  releases.set(client, releasesOf(client) + 1);
}

/** How many releases were written to this client so far, finished or not. */
export function releasesOf(client: object): number {
  return releases.get(client) ?? 0;
}

export interface HoldableSlot {
  unloadHold?: UnloadHold;
}

/** Whether a release is still queued on this slot after its answer was given. */
export function isReleaseHeld(slot: HoldableSlot): boolean {
  return slot.unloadHold?.held === true;
}

export const RELEASE_PENDING_NOTE =
  'The release is still waiting behind an earlier command that this unit has not answered, and ' +
  "it can still land late. Rack it and use the unit's own controls. Do not load this unit " +
  'again, from its own screen either, until load_state reads unloaded, or until it has been ' +
  'disconnected and reconnected (device.disconnect, then device.connect).';

export function releasePendingMessage(slotId: string): string {
  return `Refused: slot \`${slotId}\` may still be loaded. ${RELEASE_PENDING_NOTE}`;
}

/** Wait until every unload running on the slot has its answer, those that start meanwhile too. */
export async function unloadsAnswered(slot: HoldableSlot): Promise<void> {
  let waitedFor: Promise<unknown> | undefined;
  // Each answer is waited for once, so this can never spin on one that has already settled.
  while (slot.unloadHold !== undefined && slot.unloadHold.answered !== waitedFor) {
    if (slot.unloadHold.held) return;
    waitedFor = slot.unloadHold.answered;
    await waitedFor;
  }
}

/**
 * Refuse a write that starts the motor while any unload is still running. The call waited for
 * earlier ones before it began, so this one was asked for since, and starting the motor behind
 * it would undo it.
 */
export function assertNoUnloadRunning(slot: HoldableSlot, slotId: string): void {
  if (slot.unloadHold === undefined) return;
  const message = isReleaseHeld(slot)
    ? releasePendingMessage(slotId)
    : `Refused: slot \`${slotId}\` is still releasing its load. Read load_state, then try again.`;
  throw Object.assign(new UserFacingError(message), { code: 'RELEASE_PENDING' });
}
