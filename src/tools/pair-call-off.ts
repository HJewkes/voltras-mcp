// Calling off a guided load on the two units of one bar (VW-1180).
//
// Two things must go right on each side: the unload, which the device can
// confirm, and the guided-load exit, which only stops the unit engaging late if
// it went out. They are reported apart, because a confirmed release says nothing
// about a flow that is still running.

import { mapSdkError, UserFacingError } from '../errors.js';
import { log } from '../logger.js';
import {
  answerInTime,
  reapAfterExit,
  releaseSlotMotor,
  settleUnitUnload,
  tryGuidedLoadExit,
  type SideUnload,
} from '../state/device-exit.js';
import {
  locateUnit,
  mayUnitEngage,
  raiseLoadDoubt,
  type BoundUnit,
} from '../state/device-load-marks.js';
import { markGuidedLoadTimeout, type LoadStateSlot } from '../state/load-state.js';
import type { ServerState } from '../state/server-state.js';
import { trackUnitWork } from '../state/unit-work.js';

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
 *
 * Takes the units as bound at the start, and one side's fault stays its own: a
 * side that is gone, or whose teardown throws, is reported as not released and
 * never keeps the other side loaded (VW-1217).
 */
export async function callOffPair(
  state: ServerState,
  units: readonly BoundUnit[],
  untriggered: readonly string[] = [],
): Promise<CalledOffSide[]> {
  const sides = await Promise.all(
    units.map((unit) =>
      callOffSide(state, unit, untriggered.includes(unit.slot.slotId)).catch((err: unknown) =>
        faultedSide(unit, err),
      ),
    ),
  );
  return sides.sort((a, b) => doubtRank(a) - doubtRank(b));
}

function faultedSide(unit: BoundUnit, err: unknown): CalledOffSide {
  const { slotId } = unit.slot;
  log.error(`guided load: calling off slot ${slotId} failed; it may still be loaded`, err);
  return { slot: slotId, release: 'failed', flow_end: 'failed', load_state: 'unknown' };
}

/**
 * One side, with a limit on its answer (VW-1202), so a hung unit never delays the other's. The
 * unload write is issued before this first yields. `async`, so a throw stays this side's.
 */
async function callOffSide(
  state: ServerState,
  bound: BoundUnit,
  untriggered: boolean,
): Promise<CalledOffSide> {
  const slotId = bound.slot.slotId;
  const located = locateUnit(state, bound);
  const unit = located ?? bound;
  const callOff = (): Promise<CalledOffSide> =>
    trackUnitWork(unit.client, () => releaseAndEndFlow(state, unit, untriggered));
  // A unit on no slot refuses its writes at once, and its old slot is not its own to hold.
  if (located === undefined) return { ...(await callOff()), slot: slotId };
  const side = await answerInTime<CalledOffSide>(
    unit.slot,
    {
      exitOwed: true,
      late: { slot: slotId, release: 'unconfirmed', flow_end: 'failed', load_state: 'unknown' },
      failed: ({ load_state }) => load_state === 'unknown',
    },
    callOff,
  );
  return { ...side, slot: slotId };
}

async function releaseAndEndFlow(
  state: ServerState,
  unit: BoundUnit,
  untriggered: boolean,
): Promise<CalledOffSide> {
  const { slotId } = unit.slot;
  const { outcome: release } = await settleUnitUnload(state, unit, releaseSlotMotor);
  const flowEnd = await endFlow(state, unit, untriggered, release);
  if (release !== 'confirmed') raiseLoadDoubt(state, unit, markUnlessMarked);
  const settled = release === 'confirmed' && flowEnd === 'sent';
  return {
    slot: slotId,
    release,
    flow_end: flowEnd,
    load_state: settled ? 'unloaded' : 'unknown',
  };
}

/** A mark already standing (a drop mid-load, VW-1012) keeps its own reason. */
function markUnlessMarked(holder: LoadStateSlot): void {
  if (holder.loadUncertainty === undefined) markGuidedLoadTimeout(holder);
}

async function endFlow(
  state: ServerState,
  unit: BoundUnit,
  untriggered: boolean,
  release: SideUnload['outcome'],
): Promise<FlowEnd> {
  // After a failed trigger write, `exited` can date from an earlier flow and proves nothing.
  const alreadyEnded = unit.client.guidedLoadState.phase === 'exited' && !untriggered;
  if (alreadyEnded && !mayUnitEngage(state, unit)) return 'sent';
  if (!(await tryGuidedLoadExit(state, unit, release === 'confirmed'))) return 'failed';
  await reapAfterExit(state, unit.slot.slotId);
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
    parts.push(mayEngageText(mayEngage));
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

/** The warning for sides whose guided load could not be ended. */
export function mayEngageText(slots: string): string {
  return (
    `May still engage: ${slots}. The guided load could not be ended there, so this side ` +
    'may still load the bar. Tell the lifter now: hands off the bar once it is racked, and use ' +
    "the unit's own controls."
  );
}

function names(sides: readonly CalledOffSide[]): string {
  return sides.map((side) => side.slot).join(', ');
}
