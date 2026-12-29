// Calling off a guided load on the two units of one bar (VW-1180).
//
// Two things must go right on each side: the unload, which the device can
// confirm, and the guided-load exit, which only stops the unit engaging late if
// it went out. They are reported apart, because a confirmed release says nothing
// about a flow that is still running.

import { mapSdkError, UserFacingError } from '../errors.js';
import { log } from '../logger.js';
import {
  releaseSlotMotor,
  sendGuidedLoadExit,
  settleSideUnload,
  type SideUnload,
} from '../state/device-exit.js';
import { reapGuidedLoadScaffold } from '../state/guided-load-reap.js';
import { markGuidedLoadExitFailed, markGuidedLoadTimeout } from '../state/load-state.js';
import { getSlot, type ServerState } from '../state/server-state.js';

/** `sent` means the write went out; the SDK has no report that the unit acted on it. */
export type FlowEnd = 'sent' | 'failed';

export interface CalledOffSide {
  slot: string;
  release: SideUnload['outcome'];
  flow_end: FlowEnd;
  load_state: 'unloaded' | 'unknown';
}

/**
 * Unload every side in the same tick, then end each side's guided-load flow.
 * Never rejects. Sides that may still engage come first, then sides whose
 * release is not confirmed. `untriggered` names sides whose trigger write failed.
 */
export async function callOffPair(
  state: ServerState,
  slotIds: readonly string[],
  untriggered: readonly string[] = [],
): Promise<CalledOffSide[]> {
  const sides = await Promise.all(
    slotIds.map((slotId) => callOffSide(state, slotId, untriggered.includes(slotId))),
  );
  return sides.sort((a, b) => doubtRank(a) - doubtRank(b));
}

/** The unload write is issued before this first yields. */
async function callOffSide(
  state: ServerState,
  slotId: string,
  untriggered: boolean,
): Promise<CalledOffSide> {
  const { outcome: release } = await settleSideUnload(state, slotId, releaseSlotMotor);
  const flowEnd = await endFlow(state, slotId, untriggered, release);
  const slot = getSlot(state, slotId);
  // A mark already standing (a drop mid-load, VW-1012) keeps its own reason.
  if (release !== 'confirmed' && slot.loadUncertainty === undefined) markGuidedLoadTimeout(slot);
  const settled = release === 'confirmed' && flowEnd === 'sent';
  return {
    slot: slotId,
    release,
    flow_end: flowEnd,
    load_state: settled ? 'unloaded' : 'unknown',
  };
}

async function endFlow(
  state: ServerState,
  slotId: string,
  untriggered: boolean,
  release: SideUnload['outcome'],
): Promise<FlowEnd> {
  const slot = getSlot(state, slotId);
  // After a failed trigger write, `exited` can date from an earlier flow and proves nothing.
  const alreadyEnded = slot.client.guidedLoadState.phase === 'exited' && !untriggered;
  if (alreadyEnded && slot.loadUncertainty?.flowMayRun !== true) return 'sent';
  try {
    await sendGuidedLoadExit(slot, release === 'confirmed');
  } catch (err) {
    log.warn(`bilateral.start_guided_load: could not end the flow on slot ${slotId}`, err);
    markGuidedLoadExitFailed(slot);
    return 'failed';
  }
  // Bookkeeping only: a failure here leaves no load risk, so it is not reported as one.
  await reapGuidedLoadScaffold(state, slotId).catch((err: unknown) => {
    log.warn(`bilateral.start_guided_load: could not reap the scaffold on slot ${slotId}`, err);
  });
  return 'sent';
}

function doubtRank(side: CalledOffSide): number {
  if (side.flow_end === 'failed') return 0;
  return side.release === 'confirmed' ? 2 : 1;
}

/** What to tell the lifter, any doubt spelled out per side. */
export function callOffWarning(why: string, sides: readonly CalledOffSide[]): string {
  const head = `Guided load called off: ${why}.`;
  const unreleased = names(sides.filter((side) => side.release !== 'confirmed'));
  const mayEngage = names(sides.filter((side) => side.flow_end === 'failed'));
  if (unreleased === '' && mayEngage === '') {
    return `${head} Both units were unloaded together. Both releases were confirmed.`;
  }
  const parts = [head];
  if (unreleased !== '') {
    parts.push(
      `Not confirmed released: ${unreleased}. Tell the lifter now that this side may still be ` +
        'loaded: keep hold of the bar and rack it.',
    );
  }
  if (mayEngage !== '') {
    parts.push(
      `May still engage: ${mayEngage}. The guided load could not be ended there, so this side ` +
        "may still load the bar. Tell the lifter now: hands off the bar once it is racked, and use the unit's own controls.",
    );
  }
  return `${parts.join(' ')} Then call bilateral.unload.`;
}

/**
 * The error for a watch that threw: the original code, with the per-side facts
 * ahead of the original message. The original is logged rather than set as
 * `cause`, which `mapSdkError` can prefer over this message.
 */
export function callOffError(err: unknown, sides: readonly CalledOffSide[]): UserFacingError {
  log.warn('bilateral.start_guided_load: the watch failed; both sides were called off', err);
  const { code, message } = mapSdkError(err);
  const warning = callOffWarning('the watch on both units stopped early', sides);
  const hold = sides.some((side) => side.load_state === 'unknown')
    ? ' Do not start another guided load until bilateral.unload confirms both sides.'
    : '';
  return Object.assign(new UserFacingError(`${warning}${hold} Cause: ${message}`), { code });
}

function names(sides: readonly CalledOffSide[]): string {
  return sides.map((side) => side.slot).join(', ');
}
