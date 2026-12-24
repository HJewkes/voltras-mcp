// How the load on a bar two units share reads (VW-1112): one wording for the wall, the
// report, `set.end`, the cascade read-back and the load-limit refusal.
//
// The unit setting is what the units are set to, so a sentence says it first and gives the
// total only with "on the bar". A weighed bar reads `≈ 94 lb on the bar`; a figure nobody
// measured at the rack says where it came from; a bar nobody weighed reads
// `bar weight not measured` and never carries a number.
//
// Pure and read-only: nothing that sets, caps or releases a unit's load reads this.

import type { BarLoadEstimate, BarLoadKnown, BarLoadUnknownReason } from './bar-load.js';
import type { RigMethod } from '../store/types.js';

export const BAR_WEIGHT_NOT_MEASURED = 'bar weight not measured';

const SETTING_NOT_REPORTED = 'bar load unknown: a unit setting was not reported';

/** `≈ 94`, or `≈ 92-96` when the rig's uncertainty calls for a range. */
export function approxBarFigure(
  estimate: BarLoadKnown,
  format: (lbs: number) => string = String,
): string {
  const { range } = estimate;
  return range === undefined
    ? `≈ ${format(estimate.barLbs)}`
    : `≈ ${format(range.lowLbs)}-${format(range.highLbs)}`;
}

/** Empty for a weighed rig, else where the figure came from: ` (stated)`, ` (maker's figure)`. */
export function barSourceNote(estimate: Pick<BarLoadKnown, 'measured' | 'method'>): string {
  if (estimate.measured) return '';
  return estimate.method === 'maker' ? " (maker's figure)" : ' (stated)';
}

/** The words for an estimate nobody can give: never a number. */
export function unknownBarText(reason: BarLoadUnknownReason): string {
  return reason === 'no_cable_load' ? SETTING_NOT_REPORTED : BAR_WEIGHT_NOT_MEASURED;
}

/** `≈ 94 lb on the bar`, `≈ 94 lb on the bar (stated)`, `bar weight not measured`; none off a bar. */
export function barLoadPhrase(estimate: BarLoadEstimate): string | undefined {
  if (estimate.kind === 'not_a_bar') return undefined;
  if (estimate.kind === 'unknown') return unknownBarText(estimate.reason);
  return `${approxBarFigure(estimate)} lb on the bar${barSourceNote(estimate)}`;
}

/** The bar load as a tool result carries it. Number fields are absent when the load is unknown. */
export interface BarLoadView {
  text: string;
  bar_lbs?: number;
  range_lbs?: { low: number; high: number };
  measured?: boolean;
  method?: RigMethod;
  cable_lbs?: number;
  rig_mass_lbs?: number;
  /** Lifting feels about this much heavier than lowering. Never added into `bar_lbs`. */
  friction_lbs?: number;
  unknown_reason?: BarLoadUnknownReason;
}

/** The view for a tool result, or undefined when the set is not on a shared bar. */
export function barLoadView(estimate: BarLoadEstimate): BarLoadView | undefined {
  const text = barLoadPhrase(estimate);
  if (text === undefined || estimate.kind === 'not_a_bar') return undefined;
  if (estimate.kind === 'unknown') return { text, unknown_reason: estimate.reason };
  return {
    text,
    bar_lbs: estimate.barLbs,
    ...(estimate.range !== undefined
      ? { range_lbs: { low: estimate.range.lowLbs, high: estimate.range.highLbs } }
      : {}),
    measured: estimate.measured,
    method: estimate.method,
    cable_lbs: estimate.cableLbs,
    rig_mass_lbs: estimate.rigMassLbs,
    ...(estimate.frictionLbs !== undefined ? { friction_lbs: estimate.frictionLbs } : {}),
  };
}
