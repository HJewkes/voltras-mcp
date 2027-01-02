// How a planned load compares with the last time the lift was done. Its own file so the phone app can
// read it: `todays-workout.ts` reaches the live server.

import type { LiftUnits } from '../../plan/lift-units.js';
import type { PlannedLoadRow } from '../../plan/planned-load.js';
import { statedPlannedLoad } from '../../plan/planned-weight-view.js';
import type { SessionSummaryPreviousSet } from './session-summary-view.js';

/** Planned load less last time's, or undefined when either is not known or the setup differs. */
export function loadChange(
  row: PlannedLoadRow,
  lift: LiftUnits,
  last: readonly SessionSummaryPreviousSet[],
): number | undefined {
  const planned = statedPlannedLoad(row, lift);
  if (planned === undefined || !isSameSetup(last, lift, planned.totalLbs !== undefined)) {
    return undefined;
  }
  // One dumbbell's weight is compared only with sets that say they counted one.
  if (last.some(({ isPerHand }) => isPerHand !== planned.perHand)) return undefined;
  const lastLbs = topLoad(last);
  return lastLbs === undefined ? undefined : (planned.totalLbs ?? planned.perUnitLbs) - lastLbs;
}

/** 80 on one unit and 40 on each of two are the same work, and must never read as "down 40". */
function isSameSetup(
  last: readonly SessionSummaryPreviousSet[],
  lift: LiftUnits,
  isTotal: boolean,
): boolean {
  if (last.some(({ isBarTotal }) => isBarTotal !== isTotal)) return false;
  const sides = new Set(last.flatMap(({ side }) => (side === null ? [] : [side]))).size;
  if (lift === 'separate') return sides === 2;
  return lift !== 'one_unit' || sides < 2;
}

/** The heaviest working load. Unknown when a set has none, or when the two sides differ. */
function topLoad(sets: readonly SessionSummaryPreviousSet[]): number | undefined {
  const tops = new Map<string | null, number>();
  for (const { side, weightLbs } of sets) {
    if (weightLbs === null) return undefined;
    tops.set(side, Math.max(weightLbs, tops.get(side) ?? weightLbs));
  }
  const [top, ...others] = new Set(tops.values());
  return others.length === 0 ? top : undefined;
}
