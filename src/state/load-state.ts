// Whether the cable is currently under load.
//
// Lifted out of `tools/device-tools.ts` (VMCP-01.61) so the state layer can
// consult it without importing the tool layer. `deriveLoadState` is pure — a
// function of the SDK client's already-observed fields, no I/O.

import type { GuidedLoadState, VoltraClient } from '@voltras/node-sdk';

import { RELEASE_PENDING_NOTE, isReleaseHeld, type UnloadHold } from './unload-hold.js';

/**
 * `unknown` exists for three cases. VW-998: a guided load whose poll window
 * closed (`timeout`) without the device reporting engagement. The window is
 * the SDK's, not the unit's, so the unit can engage after it and nothing here
 * would see the phase change. VW-1012: the link dropped while the cable may
 * have been loaded. The SDK resets its recording and motor state on every
 * disconnect, so after a reconnect it reads idle whatever the unit still
 * holds. VW-1026: this connection holds no settled report of the motor, as
 * when a new server process meets a unit that was already loaded. Until the
 * device says otherwise the cable may be loaded, and every reader must treat
 * `unknown` as loaded.
 */
export type LoadState = 'loaded' | 'unloaded' | 'unknown';

type MotorState = VoltraClient['motorState'];

/** Why the load is uncertain: a guided-load timeout or failed exit, or a link drop while loaded. */
export type LoadUncertaintyReason =
  | 'guided_load_timeout'
  | 'guided_load_exit_failed'
  | 'late_release_failed'
  | 'disconnect';

/**
 * Set on a slot when its guided load times out or its link drops while it may
 * be loaded; cleared only by device evidence that the cable is released. It
 * lives on the slot, which persists across a reconnect even when its client is
 * replaced. See {@link readSlotLoadState}.
 */
export interface LoadUncertainty {
  reason: LoadUncertaintyReason;
  /** When the poll window closed or the link dropped (epoch ms). */
  since: number;
  /**
   * The motor state that was already on record when the mark was made. Every
   * guided load is preceded by an unload, so an `unloaded` here can date from
   * BEFORE the load and proves nothing; only a value that differs from it is
   * a report the device made since. Reset to `unknown` on disconnect, because
   * the SDK clears the motor state then and any later report is fresh.
   */
  motorStateAtTimeout: MotorState;
  /**
   * The guided-load exit failed, or the link dropped before the load engaged or
   * after an unsettled timeout, so the unit's own flow may still be running and can engage after any release
   * (VW-1180, VW-1193). While set, no release settles the
   * mark; only an exit that goes out lifts it ({@link noteGuidedLoadExitSent}).
   */
  flowMayRun?: true;
}

/**
 * Coarse loaded/unloaded verdict for the coach surface.
 *
 * A connected unit reads `loaded` during a guided load or rowing and whenever
 * the device reports the motor engaged, which includes ordinary
 * weight-training sets; `unloaded` only when the device reports the motor
 * released; `unknown` otherwise (VW-1026). `motorState` is required so no
 * caller can turn missing evidence into `unloaded`. Callers needing a finer
 * answer should inspect `is_recording` + `guided_load.phase` + telemetry force
 * directly.
 *
 * With an `uncertainty` mark, a release counts only when it was reported after
 * the mark was made, and the verdict stays `unknown` while disconnected, when
 * nothing can be read.
 */
export function deriveLoadState(
  isConnected: boolean,
  guidedLoadState: GuidedLoadState,
  isRowingActive: boolean,
  motorState: MotorState,
  uncertainty?: LoadUncertainty,
): LoadState {
  if (!isConnected) return uncertainty === undefined ? 'unloaded' : 'unknown';
  if (guidedLoadState.phase === 'engaging' || guidedLoadState.phase === 'active') return 'loaded';
  if (isRowingActive || motorState === 'engaged') return 'loaded';
  return isCurrentRelease(motorState, uncertainty) ? 'unloaded' : 'unknown';
}

/** A reported release; on a marked slot, only one newer than the mark. */
function isCurrentRelease(
  motorState: MotorState,
  uncertainty: LoadUncertainty | undefined,
): boolean {
  if (motorState !== 'unloaded' || uncertainty?.flowMayRun === true) return false;
  return uncertainty?.motorStateAtTimeout !== 'unloaded';
}

/** The slice of a slot the load verdict reads; structural to avoid an import cycle. */
export interface LoadStateSlot {
  client: Pick<VoltraClient, 'isConnected' | 'guidedLoadState' | 'isRowingActive' | 'motorState'>;
  loadUncertainty?: LoadUncertainty;
  unloadHold?: UnloadHold;
}

/**
 * The slot's load verdict, folding in an unresolved guided-load timeout or
 * drop. A release the device reported since then settles it, so the
 * uncertainty is dropped here rather than lingering into later sets. An
 * `unknown` that comes only from a missing motor report stores no mark: it is
 * derived on each read and ends with the first report (VW-1026).
 */
export function readSlotLoadState(slot: LoadStateSlot): LoadState {
  observeMotorState(slot);
  // VW-1198: a release that can still land late settles nothing until it has.
  if (isReleaseHeld(slot)) return 'unknown';
  const { client, loadUncertainty } = slot;
  // A trigger on its way can still land behind a release that was confirmed.
  if (client.isConnected && isGuidedLoadTriggerInFlight(client)) return 'unknown';
  const verdict = deriveLoadState(
    client.isConnected,
    client.guidedLoadState,
    client.isRowingActive,
    client.motorState,
    loadUncertainty,
  );
  if (loadUncertainty !== undefined && verdict === 'unloaded') delete slot.loadUncertainty;
  return verdict;
}

/** Whether the unit's guided-load flow may still be running after a failed exit (VW-1180). */
export function flowMayRun(slot: Pick<LoadStateSlot, 'loadUncertainty'>): boolean {
  return slot.loadUncertainty?.flowMayRun === true;
}

/** Record a guided-load timeout: the cable is unknown until the device says otherwise. */
export function markGuidedLoadTimeout(slot: LoadStateSlot, now: number = Date.now()): void {
  slot.loadUncertainty = {
    reason: 'guided_load_timeout',
    since: now,
    motorStateAtTimeout: slot.client.motorState,
    ...(flowMayRun(slot) ? { flowMayRun: true } : {}),
  };
}

/**
 * Record that a guided load was called off but its exit failed. A mark already
 * standing keeps its own reason and evidence.
 */
export function markGuidedLoadExitFailed(slot: LoadStateSlot, now: number = Date.now()): void {
  slot.loadUncertainty ??= {
    reason: 'guided_load_exit_failed',
    since: now,
    motorStateAtTimeout: slot.client.motorState,
  };
  slot.loadUncertainty.flowMayRun = true;
}

/** Record that a release which had outlived its answer then failed (VW-1198). */
export function markReleaseFailed(slot: LoadStateSlot, now: number = Date.now()): void {
  slot.loadUncertainty ??= {
    reason: 'late_release_failed',
    since: now,
    motorStateAtTimeout: slot.client.motorState,
  };
}

/**
 * Record that the link dropped while a guided load was waiting to engage. The
 * unit runs that flow without the link, and the client a reconnect brings knows
 * nothing of it, so only the mark can say an exit is still owed (VW-1193).
 */
export function markGuidedLoadCutOff(slot: LoadStateSlot, now: number = Date.now()): void {
  slot.loadUncertainty ??= { reason: 'disconnect', since: now, motorStateAtTimeout: 'unknown' };
  slot.loadUncertainty.flowMayRun = true;
}

/**
 * The guided-load exit went out, so the flow no longer keeps the mark. The mark
 * itself still needs a release: one confirmed just before the exit, or a newer one.
 */
export function noteGuidedLoadExitSent(slot: LoadStateSlot, releaseConfirmed: boolean): void {
  if (slot.loadUncertainty === undefined) return;
  delete slot.loadUncertainty.flowMayRun;
  if (releaseConfirmed) noteMotorCommandResult(slot);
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
  if (slot.client.motorState === 'unloaded') settleByRelease(slot);
  else observeMotorState(slot);
}

/**
 * Settle the load after a between-sets stop. Only a release the device
 * confirmed after a stop that was actually sent counts: a stop that sent
 * nothing, failed or went unconfirmed leaves the uncertainty standing.
 */
export function noteSetStopResult(slot: LoadStateSlot, releaseConfirmed: boolean): void {
  if (releaseConfirmed) settleByRelease(slot);
}

/** A confirmed release settles the mark, unless a running flow could load the cable again. */
function settleByRelease(slot: LoadStateSlot): void {
  if (!flowMayRun(slot)) delete slot.loadUncertainty;
}

/**
 * Whether the client's own reading says the cable may be under load. Read
 * before a drop: the SDK resets these fields when the link goes, so the
 * bridge samples them while the link is up.
 */
export function clientMayHoldLoad(
  client: Pick<VoltraClient, 'isRecording' | 'motorState' | 'isRowingActive' | 'guidedLoadState'>,
): boolean {
  if (client.isRecording || client.isRowingActive) return true;
  if (client.motorState === 'engaged' || client.motorState === 'pending') return true;
  const phase = client.guidedLoadState.phase;
  return phase === 'engaging' || phase === 'active';
}

/**
 * A disconnect never settles the load: the unit may hold it with no link. A
 * slot that may have been loaded is marked uncertain (VW-1012); one already
 * uncertain stays so. Either way the SDK clears its motor state on the drop,
 * so the first report on the next connection is fresh evidence. After an
 * unsettled guided-load timeout even that report is not enough: the unit may
 * still be running the flow, and the next client will not know it (VW-1193).
 * A slot that held nothing is left alone, so a quiet reconnect raises no warning.
 */
export function noteSlotDisconnect(
  slot: LoadStateSlot,
  mayHoldLoad: boolean,
  now: number = Date.now(),
): void {
  const releaseHeld = isReleaseHeld(slot);
  // VW-1198: the exit queued behind the release died with the link.
  if (slot.unloadHold?.exitOwed === true) markGuidedLoadCutOff(slot, now);
  delete slot.unloadHold;
  if (slot.loadUncertainty !== undefined) {
    slot.loadUncertainty.motorStateAtTimeout = 'unknown';
    if (slot.loadUncertainty.reason === 'guided_load_timeout') {
      slot.loadUncertainty.flowMayRun = true;
    }
    return;
  }
  if (!mayHoldLoad && !releaseHeld) return;
  slot.loadUncertainty = { reason: 'disconnect', since: now, motorStateAtTimeout: 'unknown' };
}

const RELEASE_GUIDANCE =
  'Call device.unload (or say "stop"), or use the unit\'s own controls, to release it; ' +
  'load_state reads unloaded again once the device reports the release.';

const LOAD_UNKNOWN_CAUSE: Record<LoadUncertaintyReason | 'no_motor_report', string> = {
  no_motor_report:
    'This connection has no settled report of the motor state, so the cable may be loaded. ' +
    "Look at the cable and the unit's own screen.",
  guided_load_timeout:
    'A guided load timed out without the device reporting engagement, and the unit may have ' +
    'engaged after the window closed: the cable may be loaded.',
  guided_load_exit_failed:
    'A guided load was called off but the command to end it failed, and the unit may have ' +
    'engaged since: the cable may be loaded.',
  late_release_failed:
    'A release that took too long then failed, so the cable may still be loaded.',
  disconnect:
    'The connection dropped while the cable may have been loaded, and the unit can hold the ' +
    'load with no link. Since the reconnect the device has not reported a release, so the ' +
    'cable may still be loaded.',
};

const FLOW_CUT_OFF_CAUSE =
  'The connection dropped before a guided load had been ended, so the unit may still engage. ';

const FLOW_TIMED_OUT_CAUSE =
  'A guided load timed out and has not been ended, so the unit may still engage. ';

const FLOW_NOT_ENDED_CAUSE =
  'A guided load was called off but the command to end it failed, so the unit may still engage. ';

const FLOW_MAY_RUN_GUIDANCE =
  "Keep hands off the bar or handle once it is racked, use the unit's own controls, then call " +
  'bilateral.unload or device.unload (reconnect the unit first if its link dropped). load_state ' +
  'reads unloaded again only once that has ended the guided load and the device reports the release.';

function flowMayRunCause(reason: LoadUncertaintyReason | 'no_motor_report'): string {
  if (reason === 'disconnect') return FLOW_CUT_OFF_CAUSE;
  return reason === 'guided_load_timeout' ? FLOW_TIMED_OUT_CAUSE : FLOW_NOT_ENDED_CAUSE;
}

/** The guidance every surface gives while the load state is `unknown`. */
export function loadUnknownNote(slot: LoadStateSlot): string {
  if (isReleaseHeld(slot)) return RELEASE_PENDING_NOTE;
  const reason = slot.loadUncertainty?.reason ?? 'no_motor_report';
  if (flowMayRun(slot)) return flowMayRunCause(reason) + FLOW_MAY_RUN_GUIDANCE;
  return `${LOAD_UNKNOWN_CAUSE[reason]} ${RELEASE_GUIDANCE}`;
}

/**
 * Guided-load phases that precede the settled `active` (engaged) state. Base
 * weight and chains are still ramping through the firmware safety sequence
 * during these phases, so a settings-update cascade can transiently echo the PRIOR
 * value before the target lands. `active` is excluded — by then the setting
 * has settled and a coerced echo is genuine. See `observeSettingsUpdateCoercions`
 * in the event bridge.
 */
const GUIDED_LOAD_PRE_ENGAGED_PHASES: ReadonlySet<string> = new Set([
  'armed',
  'countdown',
  'engaging',
]);

export function isGuidedLoadPreEngaged(phase: string | undefined): boolean {
  return phase !== undefined && GUIDED_LOAD_PRE_ENGAGED_PHASES.has(phase);
}

/** Clients with a guided-load trigger on the wire: held per client, so a swap or a new link is safe. */
const triggersInFlight = new WeakSet<object>();

/**
 * Run the guided-load trigger. The client reads `armed` only once the write has
 * ended, but the unit may have acted on it already, so a drop inside this window
 * leaves a flow that may be running (VW-1205).
 */
export async function trackGuidedLoadTrigger(
  client: object,
  trigger: () => Promise<void>,
): Promise<void> {
  triggersInFlight.add(client);
  try {
    await trigger();
  } finally {
    triggersInFlight.delete(client);
  }
}

export function isGuidedLoadTriggerInFlight(client: object): boolean {
  return triggersInFlight.has(client);
}
