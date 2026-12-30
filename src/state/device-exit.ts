// The device exit path: drop the load, end the guided-load flow (VW-200).
//
// Extracted from `device-tools.ts` so the callers that only need to STOP the
// machine — the lease surrender, the voice stop-phrase, an aborted isometric
// assessment — do not have to pull in the whole `device.*` tool surface (and
// its SDK enum imports) to do it. `device-tools.ts` re-exports `unloadSlot`,
// so every existing import site keeps working.

import type { VoltraClient } from '@voltras/node-sdk';

import { log } from '../logger.js';
import {
  bindUnit,
  isStillBound,
  locateUnit,
  mayUnitEngage,
  raiseLoadDoubt,
  type BoundUnit,
} from './device-load-marks.js';
import { reapGuidedLoadScaffold, type GuidedLoadReapOptions } from './guided-load-reap.js';
import {
  flowMayRun,
  markGuidedLoadExitFailed,
  markReleaseFailed,
  noteGuidedLoadExitSent,
  noteMotorCommandResult,
} from './load-state.js';
import { getSlot, type ServerState, type SlotState } from './server-state.js';
import { barPartners } from './slot-pair.js';
import { trackUnitWork } from './unit-work.js';
import { UNLOAD_ANSWER_MS, countRelease, isReleaseHeld, type UnloadHold } from './unload-hold.js';

/** Phases in which the SDK's guided-load state machine is still running. */
export const GUIDED_LOAD_ACTIVE_PHASES = new Set(['armed', 'countdown', 'engaging', 'active']);

/**
 * Unload the named slot and, when it shares a bar with a live partner
 * (`barPartners`), the partner too (VW-1005): an emergency must never leave
 * one side loaded and the other slack. Both writes go out in the same tick,
 * before either read-back, and the partner's outcome never delays or fails
 * the named slot's. An unpaired slot behaves exactly as {@link unloadSingleSlot}.
 *
 * Resolves with the named slot's release, without waiting on a partner, whose
 * outcome is logged; rejects when the named slot's write fails.
 */
export function unloadSlot(state: ServerState, slotId: string): Promise<MotorRelease> {
  const bar = startBarUnload(state, slotId);
  void bar.partners.then(logPartnerSides);
  return bar.named;
}

/** One side of a bar unload. `offline` sides get no write: the link is down. */
export interface SideUnload {
  slotId: string;
  outcome: MotorRelease | 'failed' | 'offline';
  error?: unknown;
}

export interface BarUnload {
  partnerIds: string[];
  named: Promise<MotorRelease>;
  /** Never rejects: each partner's failure is reported in its own entry. */
  partners: Promise<SideUnload[]>;
}

/**
 * Issue the named slot's unload write, then every bar partner's, all before
 * the first await. Partners are resolved first because the unload clears the
 * pending release that may be the only record of the pair.
 */
export function startBarUnload(state: ServerState, slotId: string): BarUnload {
  const partnerIds = barPartners(state, slotId);
  const named = unloadSlotInTime(state, slotId);
  const partners = Promise.all(partnerIds.map((id) => settleSideUnload(state, id)));
  return { partnerIds, named, partners };
}

function releaseOrThrow(side: SideUnload): MotorRelease {
  if (side.outcome === 'failed') throw side.error;
  return side.outcome === 'confirmed' ? 'confirmed' : 'unconfirmed';
}

/**
 * Unload one side for a pair, reporting instead of throwing. The write is issued synchronously.
 * A caller's own `unload` gets no deadline here: that caller has more writes to send after it,
 * and puts one limit on them all.
 */
export function settleSideUnload(
  state: ServerState,
  slotId: string,
  unload?: typeof unloadSingleSlot,
): Promise<SideUnload> {
  const slot = getSlot(state, slotId);
  if (!slot.client.isConnected) {
    delete slot.motorRelease;
    return Promise.resolve({ slotId, outcome: 'offline' });
  }
  if (unload !== undefined) return settleRelease(slotId, unload(state, slotId));
  return unloadSideInTime(state, slotId);
}

/** {@link unloadSingleSlot} with a limit on its answer (VW-1198), reporting instead of throwing. */
function unloadSideInTime(
  state: ServerState,
  slotId: string,
  landedLate = false,
): Promise<SideUnload> {
  const slot = getSlot(state, slotId);
  return answerInTime<SideUnload>(
    slot,
    {
      exitOwed: needsGuidedLoadExit(slot),
      late: { slotId, outcome: 'unconfirmed' },
      failed: (side) => side.outcome !== 'confirmed',
      landedLate,
    },
    () => settleRelease(slotId, unloadSingleSlot(state, slotId)),
  );
}

/** One slot's unload with a limit on its answer; rejects when the write fails in that time. */
export async function unloadSlotInTime(state: ServerState, slotId: string): Promise<MotorRelease> {
  return releaseOrThrow(await unloadSideInTime(state, slotId));
}

/** What {@link answerInTime} needs to know about the work besides the work. */
export interface TimedRelease<T> {
  /** The work has a guided-load exit to send, which a link drop would lose. */
  exitOwed: boolean;
  /** The answer at the deadline, and at once on a slot that is already held. */
  late: T;
  /** Whether a result that came after the deadline leaves the cable in doubt. */
  failed: (result: T) => boolean;
  /** For a guided load that started after the queued release was decided (VW-1198). */
  landedLate?: boolean;
}

/**
 * Run writes that take the load off a slot, with a limit on the answer (VW-1198). Past the
 * limit the slot is held until all of `work` has settled. A held slot answers `late` at once.
 * `work` is run there only for an exit that nothing queued so far will send; its other writes
 * would only repeat the ones already waiting. `work` starts before this yields.
 */
export async function answerInTime<T>(
  slot: SlotState,
  spec: TimedRelease<T>,
  work: () => Promise<T>,
): Promise<T> {
  const wasHeld = isReleaseHeld(slot);
  const covered = slot.unloadHold?.exitOwed === true || !spec.exitOwed;
  if (wasHeld && covered && spec.landedLate !== true) return spec.late;
  const hold = joinHold(slot, spec.exitOwed);
  const ended = work().then(
    (result) => {
      endHeldWork(slot, hold, spec.failed(result));
      return result;
    },
    (err: unknown) => {
      endHeldWork(slot, hold, true);
      throw err;
    },
  );
  if (wasHeld && spec.landedLate !== true) {
    void ended.catch((err: unknown) => log.warn(`a held release on ${slot.slotId} failed`, err));
    return spec.late;
  }
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<T>((resolve) => {
    timer = setTimeout(() => {
      hold.held = true;
      resolve(spec.late);
    }, UNLOAD_ANSWER_MS);
  });
  // Settled only once `endHeldWork` has run, so whoever waits on it reads the slot after the work.
  const answered = Promise.race([ended, deadline]);
  hold.answered = Promise.allSettled([hold.answered, answered]);
  try {
    return await answered;
  } finally {
    clearTimeout(timer);
  }
}

function joinHold(slot: SlotState, exitOwed: boolean): UnloadHold {
  const hold = (slot.unloadHold ??= {
    running: 0,
    held: false,
    exitOwed: false,
    answered: Promise.resolve(),
  });
  hold.exitOwed ||= exitOwed;
  hold.running += 1;
  return hold;
}

/** A drop took the hold off the slot, so a late result then says nothing about the new link. */
function endHeldWork(slot: SlotState, hold: UnloadHold, failed: boolean): void {
  hold.running -= 1;
  if (slot.unloadHold !== hold) return;
  if (hold.held) {
    log.warn(`the late release on ${slot.slotId} finished${failed ? ', not confirmed' : ''}`);
    if (failed) markReleaseFailed(slot);
  }
  if (hold.running === 0) delete slot.unloadHold;
}

/**
 * {@link settleSideUnload} for a unit bound earlier, wherever it is now. A unit on
 * no slot reads `offline` instead of throwing, so it never stops the write to
 * another side (VW-1217). Reported under the slot it was bound on.
 */
export async function settleUnitUnload(
  state: ServerState,
  unit: BoundUnit,
  unload?: typeof unloadSingleSlot,
): Promise<SideUnload> {
  const { slotId } = unit.slot;
  const located = locateUnit(state, unit);
  if (located === undefined) return { slotId, outcome: 'offline' };
  return { ...(await settleSideUnload(state, located.slot.slotId, unload)), slotId };
}

/**
 * Release a unit whose guided load started after it was called off. On a held slot too: the release
 * already queued there was decided before the start landed, so it does not end a guided load
 * (VW-1198). Never rejects.
 */
export async function unloadLateStart(state: ServerState, unit: BoundUnit): Promise<SideUnload> {
  const { slotId } = unit.slot;
  const located = locateUnit(state, unit);
  if (located?.client.isConnected !== true) return { slotId, outcome: 'offline' };
  return { ...(await unloadSideInTime(state, located.slot.slotId, true)), slotId };
}

/** A side's release as a report: a rejected write becomes `failed`, never a throw. */
export function settleRelease(slotId: string, release: Promise<MotorRelease>): Promise<SideUnload> {
  return release.then(
    (outcome): SideUnload => ({ slotId, outcome }),
    (error: unknown): SideUnload => ({ slotId, outcome: 'failed', error }),
  );
}

function logPartnerSides(sides: SideUnload[]): void {
  for (const side of sides) {
    const line = `bar partner ${side.slotId} unloaded with its pair: ${side.outcome}`;
    if (side.outcome === 'confirmed') log.info(line);
    else log.warn(line, ...(side.error === undefined ? [] : [side.error]));
  }
}

/**
 * Reusable unload for ONE slot, with no pairing — the primitive behind
 * {@link unloadSlot}, and what callers that already sweep every slot use
 * (the voice stop, the lease surrender, an aborted isometric assessment).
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
 * state (VW-998); an unconfirmed one leaves it standing. While an earlier exit
 * is on record as failed (VW-1180), or the link dropped before the load engaged
 * (VW-1193), the exit is sent here whatever the phase reads, and only then can the
 * release settle the mark. A timed-out flow is ended the same way.
 *
 * A failed exit is not a failed unload (VW-1188): it leaves the mark, and the
 * result reads `unconfirmed` even after a reported release, because the unit may
 * load the cable again. The exit is still tried when the unload write fails.
 *
 * The unload write is issued before this function first yields. Resolves with
 * whether the release is confirmed and stands; rejects when the unload write fails.
 */
export async function unloadSingleSlot(state: ServerState, slotId: string): Promise<MotorRelease> {
  const unit = bindUnit(getSlot(state, slotId));
  return trackUnitWork(unit.client, () => unloadAndEndFlow(state, unit));
}

async function unloadAndEndFlow(state: ServerState, unit: BoundUnit): Promise<MotorRelease> {
  const { slot } = unit;
  const exitOwed = owesEarlierExit(slot);
  const needsExit = needsGuidedLoadExit(slot);
  const { outcome, error } = await settleRelease(slot.slotId, releaseSlotMotor(state, slot.slotId));
  if (needsExit && (await tryGuidedLoadExit(state, unit, outcome === 'confirmed'))) {
    // A set opened since that flow is the lifter's own, so only the scaffold's is closed.
    await reapAfterExit(state, slot.slotId, { onlyGuidedLoadSet: exitOwed });
  }
  if (outcome === 'failed') throw error;
  const stands = isStillBound(unit) && !mayUnitEngage(state, unit);
  return outcome === 'confirmed' && stands ? 'confirmed' : 'unconfirmed';
}

/** Whether an unload of this slot has to end a guided load as well. */
function needsGuidedLoadExit(slot: SlotState): boolean {
  return owesEarlierExit(slot) || GUIDED_LOAD_ACTIVE_PHASES.has(slot.client.guidedLoadState.phase);
}

/** Whether a guided load that is over for the SDK may still be running on the unit. */
function owesEarlierExit(slot: SlotState): boolean {
  return flowMayRun(slot) || timedOut(slot);
}

/**
 * Whether the slot's last guided load ended on the SDK's poll window, which ends
 * nothing on the unit (VW-1193). The mark still says so after a reconnect has
 * brought a client whose phase is back at `idle`.
 */
function timedOut(slot: SlotState): boolean {
  return (
    slot.client.guidedLoadState.phase === 'timeout' ||
    slot.loadUncertainty?.reason === 'guided_load_timeout'
  );
}

/**
 * The unload write and its read-back alone, with no guided-load teardown: for a
 * caller that ends the flow itself and reports the two apart. The write is
 * issued before this first yields.
 */
export async function releaseSlotMotor(state: ServerState, slotId: string): Promise<MotorRelease> {
  const slot = getSlot(state, slotId);
  // Unload acts now; a between-sets release still waiting on the lifter is moot (VW-1001).
  delete slot.motorRelease;
  const { client } = slot;
  countRelease(client);
  await trackUnitWork(client, () => client.unloadDevice());
  if (slot.client === client) noteMotorCommandResult(slot);
  return readRelease(client);
}

/**
 * Write the guided-load exit and lift any mark an earlier failed exit left; a
 * failed write marks the unit as one that may still engage, then rejects.
 * Resolving means the write went out: the SDK waits for no report from the
 * unit. `releaseConfirmed` says the device confirmed an unload just before.
 *
 * The exit goes only to the client the unit was bound on. When that link is gone
 * the SDK rejects without writing, and the doubt is raised on the unit wherever
 * it is now, never on another unit that took the slot.
 */
export async function sendGuidedLoadExit(
  state: ServerState,
  unit: BoundUnit,
  releaseConfirmed = false,
): Promise<void> {
  await trackUnitWork(unit.client, async () => {
    countRelease(unit.client);
    try {
      await unit.client.exitGuidedLoad();
    } catch (err) {
      raiseLoadDoubt(state, unit, markGuidedLoadExitFailed);
      throw err;
    }
    if (isStillBound(unit)) noteGuidedLoadExitSent(unit.slot, releaseConfirmed);
  });
}

/**
 * End the slot's guided load and close what the bridge opened for it, with a limit on the
 * answer (VW-1202). Rejects when the exit fails in that time.
 */
export function endGuidedLoadInTime(state: ServerState, slotId: string): Promise<'sent' | 'late'> {
  const slot = getSlot(state, slotId);
  return answerInTime<'sent' | 'late'>(
    slot,
    { exitOwed: true, late: 'late', failed: () => false },
    async () => {
      await sendGuidedLoadExit(state, bindUnit(slot));
      await reapGuidedLoadScaffold(state, slotId);
      return 'sent';
    },
  );
}

/** {@link sendGuidedLoadExit} for a caller with more to report: resolves with whether it went out. */
export async function tryGuidedLoadExit(
  state: ServerState,
  unit: BoundUnit,
  releaseConfirmed = false,
): Promise<boolean> {
  try {
    await sendGuidedLoadExit(state, unit, releaseConfirmed);
    return true;
  } catch (err) {
    log.warn(`could not end the guided load on slot ${unit.slot.slotId}; it may still engage`, err);
    return false;
  }
}

/** Bookkeeping after an exit: a failure leaves no load risk, so it is only logged. */
export async function reapAfterExit(
  state: ServerState,
  slotId: string,
  opts: GuidedLoadReapOptions = {},
): Promise<void> {
  await reapGuidedLoadScaffold(state, slotId, opts).catch((err: unknown) => {
    log.warn(`could not reap the guided-load scaffold on slot ${slotId}`, err);
  });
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
 * Named by client, not slot: the flow outlives the call that started it, and a
 * `slot.swap` can have moved the unit since (VW-1216).
 */
export async function stopGuidedLoadPoll(state: ServerState, client: VoltraClient): Promise<void> {
  const slot = [...state.slots.values()].find((held) => held.client === client);
  if (slot === undefined || !GUIDED_LOAD_ACTIVE_PHASES.has(client.guidedLoadState.phase)) return;
  await sendGuidedLoadExit(state, bindUnit(slot));
  await reapGuidedLoadScaffold(state, slot.slotId);
}
