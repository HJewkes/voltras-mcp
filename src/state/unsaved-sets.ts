// Finished sets the store has not taken yet (VW-1306).
//
// A closing set leaves the live state at once, so the next one can start and the cable's release
// waits for nothing. Until its row is written it is held here. A refused write is tried again a few
// times. After that the set stays here, in memory only, and goes in behind the next write that
// works, at the end of the session, or as the server stops.

import { log } from '../logger.js';
import { UserFacingError } from '../user-facing-error.js';
import type { ServerState } from './server-state.js';

/** The waits between tries of a refused write: about half a second in all. */
export const SET_SAVE_RETRY_MS: readonly number[] = [20, 100, 400];

export interface UnsavedSet {
  readonly setId: string;
  readonly sessionId: string;
  readonly slotId: string;
  /** One try. It calls `markSaved` as soon as the row is written, so no later try writes it again. */
  readonly save: () => Promise<void>;
  /** The try under way, so that two callers never write one set side by side. */
  saving?: Promise<void>;
  /** Given by the other unit's close while this set waited. */
  bilateralGroupId?: string;
}

const NOT_SAVED =
  'The set is over, but it could not be saved yet. Its reps are kept in memory, and Voltras saves ' +
  'them with the next set or when the session ends. Keep Voltras running until then.';

export class SetNotSavedError extends UserFacingError {
  readonly code = 'SET_NOT_SAVED';
  constructor(cause: unknown) {
    super(NOT_SAVED, { cause });
    this.name = 'SetNotSavedError';
  }
}

/** Hold `set` until it is saved, and save it. Throws `SetNotSavedError` when it stays held. */
export async function saveClosedSet(state: ServerState, set: UnsavedSet): Promise<void> {
  (state.unsavedSets ??= new Map()).set(set.setId, set);
  try {
    await tryOnce(set, () => saveWithRetries(set.save));
  } catch (err) {
    log.error(`set ${set.setId} on slot ${set.slotId} is not saved yet; it is kept in memory`, err);
    state.channels
      .forSlot(set.slotId)
      .publish(payload({ event_type: 'set_not_saved' }, set, NOT_SAVED));
    throw new SetNotSavedError(err);
  }
}

export function markSaved(state: ServerState, setId: string): void {
  state.unsavedSets?.delete(setId);
}

/**
 * Try every held set once, and return how many are still held. Never throws. Call it behind a write
 * that worked: on a locked file each try blocks the process for seconds. A set whose own save is
 * under way is left to it and not counted, so a stuck save holds up nobody else.
 */
export async function saveHeldSets(state: ServerState): Promise<number> {
  for (const set of heldSets(state)) {
    // Another caller may have started on it while this one saved the set before.
    if (set.saving !== undefined || !state.unsavedSets?.has(set.setId)) continue;
    try {
      await tryOnce(set, set.save);
      announceSaved(state, set);
    } catch (err) {
      log.warn(`set ${set.setId} is still not saved`, err);
      break;
    }
  }
  return heldSets(state).filter(({ saving }) => saving === undefined).length;
}

/** How long a stopping server waits for saves already under way. */
const STOP_WAIT_MS = 1_000;

/** `saveHeldSets` as the server stops: the last chance, so it also waits for saves under way. */
export async function saveHeldSetsAtStop(state: ServerState): Promise<void> {
  const underWay = heldSets(state).flatMap(({ saving }) => (saving === undefined ? [] : [saving]));
  if (underWay.length > 0) {
    const bound = new Promise((resolve) => setTimeout(resolve, STOP_WAIT_MS));
    await Promise.race([Promise.allSettled(underWay), bound]);
  }
  await saveHeldSets(state);
  const left = heldSets(state).length;
  if (left > 0) log.error(`${left} finished set(s) could not be saved and are lost with this stop`);
}

function heldSets(state: ServerState): UnsavedSet[] {
  return [...(state.unsavedSets?.values() ?? [])];
}

async function tryOnce(set: UnsavedSet, save: () => Promise<void>): Promise<void> {
  set.saving = save();
  try {
    await set.saving;
  } finally {
    delete set.saving;
  }
}

/** Only a refusal is tried again here: it answers at once, and a locked file does not. */
async function saveWithRetries(save: () => Promise<void>): Promise<void> {
  for (const waitMs of SET_SAVE_RETRY_MS) {
    try {
      return await save();
    } catch (err) {
      if (!isStoreBusy(err)) throw err;
    }
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
  return save();
}

/** Another caller's transaction held the store, so nothing was read or written. */
export function isStoreBusy(err: unknown): boolean {
  return (err as { code?: unknown } | undefined)?.code === 'STORE_TRANSACTION_BUSY';
}

function announceSaved(state: ServerState, set: UnsavedSet): void {
  const summary = 'The set that could not be saved earlier is saved now.';
  log.info(`set ${set.setId} is saved now`);
  state.channels
    .forSlot(set.slotId)
    .publish(payload({ event_type: 'set_saved_late' }, set, summary));
}

/** The caller writes `event_type: '...'` itself, because the docs generator reads names that way. */
function payload(event: { event_type: string }, set: UnsavedSet, summary: string) {
  return {
    meta: {
      source: 'voltras',
      ...event,
      session_id: set.sessionId,
      set_id: set.setId,
    },
    content: JSON.stringify({ summary }),
  };
}
