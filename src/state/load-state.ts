// Whether the cable is currently under load.
//
// Lifted out of `tools/device-tools.ts` (VMCP-01.61) so the state layer can
// consult it without importing the tool layer. `deriveLoadState` is pure — a
// function of the SDK client's already-observed fields, no I/O.

import type { GuidedLoadState, VoltraClient } from '@voltras/node-sdk';

/**
 * `unknown` exists for one case (VW-998): a guided load whose poll window
 * closed (`timeout`) without the device reporting engagement. The window is
 * the SDK's, not the unit's, so the unit can engage after it and nothing here
 * would see the phase change. Until the device says otherwise the cable may
 * be loaded, and every reader must treat `unknown` as loaded.
 */
export type LoadState = 'loaded' | 'unloaded' | 'unknown';

type MotorState = VoltraClient['motorState'];

/**
 * Set on a slot when its guided load times out; cleared only by device
 * evidence that the cable is released. See {@link readSlotLoadState}.
 */
export interface LoadUncertainty {
  /** When the poll window closed (epoch ms). */
  since: number;
  /**
   * The motor state that was already on record when the window closed. Every
   * guided load is preceded by an unload, so an `unloaded` here can date from
   * BEFORE the load and proves nothing; only a value that differs from it is
   * a report the device made since. Reset to `unknown` on disconnect, because
   * the SDK clears the motor state then and any later report is fresh.
   */
  motorStateAtTimeout: MotorState;
}

/** What `deriveLoadState` needs to know about an unresolved timeout. */
export interface TimeoutEvidence {
  uncertainty: LoadUncertainty;
  motorState: MotorState;
}

/**
 * Coarse loaded/unloaded verdict for the coach surface.
 *
 * Deliberately coarse: `unloaded` reads during ordinary weight-training reps,
 * because the cable is genuinely slack across rests and short pauses and the
 * coach surface should treat those as unloaded. The `loaded` branch covers
 * guided-load and rowing, where the cable is continuously hot. Callers needing
 * a finer answer should inspect `is_recording` + `guided_load.phase` +
 * telemetry force directly.
 *
 * With `timeout` evidence the verdict is `loaded` when the device reports the
 * motor engaged, `unloaded` only on a release reported after the timeout, and
 * `unknown` otherwise — including while disconnected, when nothing can be read.
 */
export function deriveLoadState(
  isConnected: boolean,
  guidedLoadState: GuidedLoadState,
  isRowingActive: boolean,
  timeout?: TimeoutEvidence,
): LoadState {
  const observed = observedLoadState(isConnected, guidedLoadState, isRowingActive);
  if (timeout === undefined || observed === 'loaded') return observed;
  if (!isConnected) return 'unknown';
  if (timeout.motorState === 'engaged') return 'loaded';
  return isFreshRelease(timeout) ? 'unloaded' : 'unknown';
}

function observedLoadState(
  isConnected: boolean,
  guidedLoadState: GuidedLoadState,
  isRowingActive: boolean,
): 'loaded' | 'unloaded' {
  if (!isConnected) return 'unloaded';
  if (guidedLoadState.phase === 'engaging' || guidedLoadState.phase === 'active') return 'loaded';
  if (isRowingActive) return 'loaded';
  return 'unloaded';
}

function isFreshRelease(timeout: TimeoutEvidence): boolean {
  return (
    timeout.motorState === 'unloaded' && timeout.uncertainty.motorStateAtTimeout !== 'unloaded'
  );
}

/** The slice of a slot the load verdict reads; structural to avoid an import cycle. */
export interface LoadStateSlot {
  client: Pick<VoltraClient, 'isConnected' | 'guidedLoadState' | 'isRowingActive' | 'motorState'>;
  loadUncertainty?: LoadUncertainty;
}

/**
 * The slot's load verdict, folding in an unresolved guided-load timeout. A
 * release the device reported since the timeout settles it, so the
 * uncertainty is dropped here rather than lingering into later sets.
 */
export function readSlotLoadState(slot: LoadStateSlot): LoadState {
  observeMotorState(slot);
  const { client, loadUncertainty } = slot;
  const timeout =
    loadUncertainty === undefined
      ? undefined
      : { uncertainty: loadUncertainty, motorState: client.motorState };
  const verdict = deriveLoadState(
    client.isConnected,
    client.guidedLoadState,
    client.isRowingActive,
    timeout,
  );
  if (loadUncertainty !== undefined && verdict === 'unloaded') delete slot.loadUncertainty;
  return verdict;
}

/** Record a guided-load timeout: the cable is unknown until the device says otherwise. */
export function markGuidedLoadTimeout(slot: LoadStateSlot, now: number = Date.now()): void {
  slot.loadUncertainty = { since: now, motorStateAtTimeout: slot.client.motorState };
}

/**
 * Record a motor state seen since the timeout. Anything but `unloaded` means
 * the value on record has been replaced, so the next `unloaded` the SDK holds
 * can only come from a newer device report. Called on every read and on each
 * telemetry frame, so an engagement during loaded reps is seen before the
 * device's own release replaces it.
 */
export function observeMotorState(slot: LoadStateSlot): void {
  const motorState = slot.client.motorState;
  if (slot.loadUncertainty === undefined || motorState === 'unloaded') return;
  slot.loadUncertainty.motorStateAtTimeout = motorState;
}

/**
 * Settle the timeout after a motor command that waits for the device's report
 * (`unloadDevice`). The SDK sets `unloaded` then only on a report newer than
 * the write, so it is evidence even when the pre-timeout value was the same.
 * An unconfirmed command leaves the SDK at `unknown`, which is recorded so a
 * release reported after the read-back returned still settles it.
 */
export function noteMotorCommandResult(slot: LoadStateSlot): void {
  if (slot.client.motorState === 'unloaded') delete slot.loadUncertainty;
  else observeMotorState(slot);
}

/**
 * A disconnect does not settle the timeout — the unit may hold the load with
 * no link — but the SDK clears its motor state, so the first report on the
 * next connection is fresh evidence either way.
 */
export function forgetMotorStateOnDisconnect(slot: LoadStateSlot): void {
  if (slot.loadUncertainty !== undefined) slot.loadUncertainty.motorStateAtTimeout = 'unknown';
}

/** The guidance every surface gives while the load state is `unknown`. */
export const LOAD_UNKNOWN_NOTE =
  'A guided load timed out without the device reporting engagement, and the unit may have ' +
  'engaged after the window closed: the cable may be loaded. Call device.unload (or say ' +
  '"stop") to release it; load_state reads unloaded again once the device reports the release.';
