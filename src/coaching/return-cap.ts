// What a return from a break lets one lift go to: the window, the climb-back ramp and a lift left
// out on its own, each held by the basis session's gates.
//
// Store-free: the reads stay in `src/tools/plan-tools.ts` and `src/tools/return-load.ts`.

import { nextLiftGapLoad } from '../analytics/lift-gap.js';
import { cappedRampLoad, type ReturnStepGate } from '../analytics/re-entry.js';
import { staleBasisReEntry, type LastTime } from '../tools/re-entry-read.js';
import type { LiftGapRead, ReturnLoad, ReturnState } from '../tools/return-load.js';
import type { ProgressionGates } from './progression.js';

export interface BasisAge {
  lastTime: LastTime;
  topLoadLbs: number | undefined;
}

type LoadCap =
  | { kind: 'none' | 'unknown' }
  | { kind: 'load'; loadLbs: number }
  | { kind: 'held'; upToLbs?: number };

export function capFrom(
  read: Exclude<ReturnState, { kind: 'no_load' }>,
  basisAge: BasisAge | null,
  gates: ProgressionGates,
): LoadCap {
  if (basisAge === null) return { kind: 'unknown' };
  const { lastTime, topLoadLbs } = basisAge;
  if (lastTime.stale) {
    const reEntry = staleBasisReEntry(lastTime, topLoadLbs);
    return reEntry === null ? { kind: 'unknown' } : { kind: 'load', loadLbs: reEntry.loadLbs };
  }
  if (read.kind === 'none') return { kind: 'none' };
  if (read.kind === 'window') return { kind: 'load', loadLbs: read.reEntry.loadLbs };
  if (topLoadLbs === undefined) return { kind: 'unknown' };
  const { loadLbs, hold } = decideRampLoad(gates, read, topLoadLbs);
  return hold === null ? { kind: 'load', loadLbs } : { kind: 'held' };
}

/** `cap`, or what an open gap on this one lift allows, whichever is less. */
export function lowerCap(
  cap: LoadCap,
  liftGap: LiftGapRead | null,
  topLoadLbs: number | undefined,
  gates: ProgressionGates,
): LoadCap {
  if (liftGap === null || cap.kind === 'held' || cap.kind === 'unknown') return cap;
  if (topLoadLbs === undefined) return { kind: 'unknown' };
  const { loadLbs, heldLoad } = decideGapLoad(gates, liftGap, topLoadLbs);
  if (cap.kind === 'load' && cap.loadLbs <= loadLbs) return cap;
  return heldLoad ? { kind: 'held', upToLbs: topLoadLbs } : { kind: 'load', loadLbs };
}

export interface RampHold {
  readonly reason: string;
  /** VW-993: the return sessions felt unpleasant, so one working set comes off too. */
  readonly dropSet: boolean;
}

/**
 * The one place a ramp week asks whether it may step up: why it may not, or `null`. The basis
 * session's gates are read first, then the return sessions' own ratings (VW-993).
 */
function rampStepHold(
  { technique, effort }: ProgressionGates,
  stepGate: ReturnStepGate,
): RampHold | null {
  const dropSet = stepGate.kind === 'hold' && stepGate.dropSet;
  if (technique === 'unstable') return { reason: 'technique was unstable', dropSet };
  if (effort === 'hard') return { reason: 'effort was near failure', dropSet };
  return stepGate.kind === 'hold' ? { reason: stepGate.reason, dropSet } : null;
}

/**
 * What a ramp week lets the lifter lift after a session at `topLoadLbs`: the week's load, one
 * step at most above that session, and no step up while something holds it. Read `loadLbs` here
 * and never off the ramp, whose own number is only what the calendar says.
 */
export function decideRampLoad(
  gates: ProgressionGates,
  { ramp, stepGate }: Extract<ReturnLoad, { kind: 'ramp' }>,
  topLoadLbs: number,
): StepDecision {
  return decideStep(gates, stepGate, cappedRampLoad(ramp, topLoadLbs), topLoadLbs);
}

/** The same decision for a lift left out on its own, whose steps no calendar times (VW-1207). */
export function decideGapLoad(
  gates: ProgressionGates,
  { gap, stepGate }: LiftGapRead,
  topLoadLbs: number,
): StepDecision {
  return decideStep(gates, stepGate, nextLiftGapLoad(gap, topLoadLbs), topLoadLbs);
}

interface StepDecision {
  readonly loadLbs: number;
  readonly hold: RampHold | null;
  readonly heldLoad: boolean;
}

function decideStep(
  gates: ProgressionGates,
  stepGate: ReturnStepGate,
  nextLbs: number,
  topLoadLbs: number,
): StepDecision {
  const hold = rampStepHold(gates, stepGate);
  const heldLoad = hold !== null && nextLbs > topLoadLbs;
  return { loadLbs: heldLoad ? topLoadLbs : nextLbs, hold, heldLoad };
}
