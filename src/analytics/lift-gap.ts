// The climb back on one lift that was left out for weeks while others were trained (VW-1207).
//
// A break from all training has its own window and ramp, timed by the calendar. A lift left out on
// its own has neither: after one light day back its last session is fresh again, and nothing says
// it is still light. This reads that from the lift's own days, and climbs one step per session,
// however long it takes, until a session reaches the load from before the gap.

import {
  RE_ENTRY_LOAD_STEP_LBS,
  RE_ENTRY_RULES,
  classifyBreak,
  daysBetween,
  rampSteps,
  returnRampWeeks,
  scaleReEntryLoad,
} from './re-entry.js';

/** One local day the lift was worked on, with its heaviest working load. */
export interface LiftDay {
  readonly day: string;
  readonly topLoadLbs: number | undefined;
}

/** A gap no session has made up for yet. */
export interface LiftGap {
  readonly gapDays: number;
  /** The first day back. */
  readonly endsOn: string;
  /** The load from before the gap, or `undefined` when none was recorded. */
  readonly targetLbs: number | undefined;
}

/**
 * The gap still being climbed back from, or `null`. `days` run oldest first. A second gap before
 * the first is made up for keeps the first one's target: its own last load was a light one.
 */
export function openLiftGap(days: readonly LiftDay[]): LiftGap | null {
  let gap: LiftGap | null = null;
  let previous: LiftDay | undefined;
  for (const current of days) {
    if (previous !== undefined) {
      const gapDays = daysBetween(previous.day, current.day);
      if (classifyBreak(gapDays) !== 'none') {
        const targetLbs: number | undefined = gap === null ? previous.topLoadLbs : gap.targetLbs;
        gap = { gapDays, endsOn: current.day, targetLbs };
      }
    }
    if (gap?.targetLbs !== undefined && (current.topLoadLbs ?? 0) >= gap.targetLbs) gap = null;
    previous = current;
  }
  return gap;
}

/** Whether the weeks a climb back from a break of this length takes are over. */
export function climbWeeksPassed({ gapDays, endsOn }: LiftGap, today: string): boolean {
  return daysBetween(endsOn, today) >= returnRampWeeks(gapDays) * 7;
}

/**
 * The most the next session may lift after one at `liftedLbs`: the next step the climb back from
 * a break of this length has, and never further than one such step from what was lifted.
 */
export function nextLiftGapLoad({ gapDays, targetLbs }: LiftGap, liftedLbs: number): number {
  const steps = targetLbs === undefined ? [] : gapSteps(gapDays, targetLbs);
  const widest = Math.max(
    RE_ENTRY_LOAD_STEP_LBS,
    ...steps.slice(1).map((step, index) => step - steps[index]),
  );
  const reach = Math.floor((liftedLbs + widest) / RE_ENTRY_LOAD_STEP_LBS) * RE_ENTRY_LOAD_STEP_LBS;
  const nextStep = steps.find((step) => step > liftedLbs) ?? reach;
  return Math.min(reach, nextStep, targetLbs ?? reach);
}

/** The window load, then each step up. None after a long gap, whose old load is never scaled. */
function gapSteps(gapDays: number, targetLbs: number): number[] {
  const band = classifyBreak(gapDays);
  const factor = band === 'none' ? null : RE_ENTRY_RULES[band].value.loadFactor;
  if (factor === null) return [];
  const windowLbs = scaleReEntryLoad(targetLbs, factor);
  return [windowLbs, ...rampSteps(windowLbs, targetLbs, returnRampWeeks(gapDays))];
}
