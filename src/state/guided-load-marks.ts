// Which units may still be running a guided load, kept in the store (VW-1201).
//
// The flow runs on the unit, so it outlives this process, and the doubt held in memory does not.
// A mark is stored just before the trigger goes out and removed once the flow has ended for
// certain. After a restart it becomes the same doubt that a link drop leaves on such a unit.

import type { VoltraClient } from '@voltras/node-sdk';

import { log } from '../logger.js';
import type { SessionStore } from '../store/types.js';
import {
  flowMayRun,
  isGuidedLoadPreEngaged,
  isGuidedLoadTriggerInFlight,
  type LoadUncertainty,
} from './load-state.js';
import type { ServerState, SlotState } from './server-state.js';

/** What the last process left behind. */
export interface EarlierMarks {
  stowedLoadMarks: Map<string, LoadUncertainty>;
  /** Set when the marks could not be read: every unit is in doubt until it is listed here. */
  unreadLoadMarks?: Set<string>;
}

export async function readEarlierMarks(store: SessionStore): Promise<EarlierMarks> {
  try {
    const marks = await store.listGuidedLoadMarks();
    return { stowedLoadMarks: new Map(marks.map(({ deviceId, at }) => [deviceId, cutOff(at)])) };
  } catch (err) {
    log.warn('the stored guided-load marks could not be read, so every unit is in doubt', err);
    return { stowedLoadMarks: new Map(), unreadLoadMarks: new Set() };
  }
}

/** The doubt about a unit first seen since the marks could not be read, or `undefined`. */
export function takeUnreadMark(state: ServerState, deviceId: string): LoadUncertainty | undefined {
  const seen = state.unreadLoadMarks;
  if (seen === undefined || seen.has(deviceId)) return undefined;
  seen.add(deviceId);
  return cutOff(new Date().toISOString());
}

function cutOff(at: string): LoadUncertainty {
  const since = Date.parse(at);
  return { reason: 'disconnect', since, motorStateAtTimeout: 'unknown', flowMayRun: true };
}

/** Written before this returns, so the trigger can follow in the same tick. Never throws. */
export function storeGuidedLoadMark(state: ServerState, client: VoltraClient): void {
  const deviceId = client.connectedDeviceId;
  if (typeof deviceId !== 'string') return;
  void inStore(() => state.store.putGuidedLoadMark(deviceId, new Date().toISOString()), 'stored');
}

/**
 * The unit's flow has ended. While the trigger of a next one is still on its way, the mark is that
 * one's, and stays. A mark that stays by mistake costs one unload after a restart.
 */
export function removeGuidedLoadMark(
  state: ServerState,
  client: VoltraClient,
  deviceId: string | null | undefined,
): void {
  if (typeof deviceId !== 'string' || isGuidedLoadTriggerInFlight(client)) return;
  void inStore(() => state.store.removeGuidedLoadMark(deviceId), 'removed');
}

/**
 * A stop the device confirmed ends the flow it follows. Not one that is still waiting to engage,
 * and not one that still owes its exit: the same rules as for the doubt in memory.
 */
export function noteSetReleased(state: ServerState, slot: SlotState): void {
  if (flowMayRun(slot) || isGuidedLoadPreEngaged(slot.client.guidedLoadState?.phase)) return;
  removeGuidedLoadMark(state, slot.client, slot.client.connectedDeviceId);
}

async function inStore(write: () => Promise<void>, done: string): Promise<void> {
  try {
    await write();
  } catch (err) {
    log.warn(`a guided-load mark could not be ${done}`, err);
  }
}
