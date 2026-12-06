// The device exit path: drop the load, end the guided-load flow (VW-200).
//
// Extracted from `device-tools.ts` so the callers that only need to STOP the
// machine — the lease surrender, the voice stop-phrase, an aborted isometric
// assessment — do not have to pull in the whole `device.*` tool surface (and
// its SDK enum imports) to do it. `device-tools.ts` re-exports `unloadSlot`,
// so every existing import site keeps working.

import type { VoltraClient } from '@voltras/node-sdk';

import { log } from '../logger.js';
import { reapGuidedLoadScaffold } from './guided-load-reap.js';
import { noteMotorCommandResult } from './load-state.js';
import { getSlot, type ServerState } from './server-state.js';

/** Phases in which the SDK's guided-load state machine is still running. */
export const GUIDED_LOAD_ACTIVE_PHASES = new Set(['armed', 'countdown', 'engaging', 'active']);

/**
 * Reusable unload for a slot — single source of truth shared by the
 * `device.unload` tool AND the VMCP-02.78 voice safety fast-path (which must
 * unload WITHOUT the MCP/LLM round-trip, so it cannot go through the tool).
 *
 * VMCP-02.41: capture whether we are tearing down an active guided-load flow
 * BEFORE the unload. `unloadDevice()` never touches the SDK's guided-load
 * state machine, so `guidedLoadState.phase` — and the `load_state` /
 * `guided_load.phase` that get_state derives from it — would stay stale at
 * `active` / `loaded` after the unload. When unload is the teardown for an
 * active flow, drive the SDK through `exitGuidedLoad()` too: that transitions
 * the phase to `exited`, fires onGuidedLoadState so the bridge publishes the
 * terminal `guided_load_state` channel event (outcome: 'ended'), and lets us
 * reap the auto-created scaffold.
 *
 * Unload runs first and is the one whose release the device confirms. Since
 * SDK 0.15.0 the exit releases the motor as well, but it waits for no report,
 * so it cannot stand in for the confirmed unload; after it, the exit's own
 * release is a redundant write to a slack cable.
 *
 * A reported release also settles a timed-out guided load's `unknown` load
 * state (VW-998); an unconfirmed one leaves it standing.
 *
 * Resolves with whether the device reported the release. Rejects when the
 * unload write itself fails.
 */
export async function unloadSlot(state: ServerState, slotId: string): Promise<MotorRelease> {
  const slot = getSlot(state, slotId);
  // Unload acts now; a between-sets release still waiting on the lifter is moot (VW-1001).
  delete slot.motorRelease;
  const wasGuidedLoadActive = GUIDED_LOAD_ACTIVE_PHASES.has(slot.client.guidedLoadState.phase);
  await slot.client.unloadDevice();
  const release = readRelease(slot.client);
  noteMotorCommandResult(slot);
  if (wasGuidedLoadActive) {
    await slot.client.exitGuidedLoad();
    await reapGuidedLoadScaffold(state, slotId);
  }
  return release;
}

/** Whether the device reported a motor release after a stop, or left it unknown. */
export type MotorRelease = 'confirmed' | 'unconfirmed';

/** How a between-sets motor stop went: `not_recording` means there was nothing to stop. */
export type SetStopOutcome = MotorRelease | 'failed' | 'not_recording';

function readRelease(client: VoltraClient): MotorRelease {
  return client.motorState === 'unloaded' ? 'confirmed' : 'unconfirmed';
}

/**
 * Disengage the motor between sets. Never rejects: a set being closed must
 * still be persisted when the stop write fails, so the failure is returned.
 */
export async function stopMotorForRest(client: VoltraClient): Promise<SetStopOutcome> {
  const wasRecording = client.isRecording;
  try {
    await client.endSet();
  } catch (err) {
    log.warn('set stop write failed; the motor state is unknown', err);
    return 'failed';
  }
  return wasRecording ? readRelease(client) : 'not_recording';
}

/**
 * End an in-flight guided-load flow — the same `exitGuidedLoad` + scaffold reap
 * `device.exit_guided_load` performs, minus the tool's "you are not in guided
 * load" refusal. A no-op once the phase has left the active set, so it is safe
 * to call after another session's surrender already tore the flow down.
 */
export async function stopGuidedLoadPoll(state: ServerState, slotId: string): Promise<void> {
  const slot = getSlot(state, slotId);
  if (!GUIDED_LOAD_ACTIVE_PHASES.has(slot.client.guidedLoadState.phase)) return;
  await slot.client.exitGuidedLoad();
  await reapGuidedLoadScaffold(state, slotId);
}
