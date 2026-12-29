// Which catalog lifts put two Voltra units on one rigid bar (VW-1032).
//
// A VTS lift is a guided bar on a rack, pulled down by two units at once. The
// catalog's `Exercise` type (from `@voltras/workout-analytics`) has no field for
// that, so the answer lives here. `over_lifter` means the bar travels above the
// lifter's body, where a bar that stops moving sits on them; `bar` means the two
// units share a bar that hangs in front of the lifter instead.
//
// Past sets keep the cable ids they were recorded under, so they read `null`.

import type { UnitCoupling } from '../store/types.js';

export type BarLiftKind = 'over_lifter' | 'bar';

export const BAR_LIFT_KINDS: Readonly<Record<string, BarLiftKind>> = {
  'vts-bench-press': 'over_lifter',
  'vts-overhead-press': 'over_lifter',
  'vts-squat': 'over_lifter',
  'vts-row': 'bar',
  'vts-romanian-deadlift': 'bar',
};

/** `null` for every lift that is not two units on one bar, and for an absent id. */
export function barLiftKind(exerciseId: string | null | undefined): BarLiftKind | null {
  if (exerciseId === null || exerciseId === undefined) return null;
  return Object.hasOwn(BAR_LIFT_KINDS, exerciseId) ? BAR_LIFT_KINDS[exerciseId]! : null;
}

/**
 * The coupling a closing set keeps. Pure. A one-unit set has no partner, so it keeps none;
 * otherwise the card's answer wins, then the catalog's bar-lift default; else none.
 */
export function couplingAtClose(
  stated: UnitCoupling | undefined,
  exerciseId: string | undefined,
  oneUnit: boolean,
): UnitCoupling | undefined {
  if (oneUnit) return undefined;
  if (stated !== undefined) return stated;
  return barLiftKind(exerciseId) === null ? undefined : 'rigid';
}
