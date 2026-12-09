// The load on a bar that two units pull (VW-1107): both cables plus the bar and its carriage.
//
// On a rigid bar the lifter moves both cables (2 × the setting, held by the motors) and the
// bar and carriage (W). Friction adds while lifting and subtracts while lowering, so it is
// reported beside the estimate and never added into it. Bar inertia at the turnaround is
// ignored.
//
// UNKNOWN NEVER YIELDS A NUMBER. A set with no rig, or a rig nobody has weighed, answers
// `unknown` with no load field at all, so no caller can read a 0 or a cable-only figure as
// the bar load. A stated weight is marked stated, never measured.
//
// Pure and read-only. Nothing that arms, releases, unloads, caps or sets a unit's load reads
// this: the estimate describes the bar, it never chooses a weight.

import type { RigMethod, StoredRig, StoredSet } from '../store/types.js';

/** Above this uncertainty (lb) the estimate is a range rather than one number. */
export const BAR_LOAD_RANGE_ABOVE_LBS = 2;

/** The set fields the estimate reads. `weightLbs` is one unit's setting. */
export type BarLoadSet = Pick<StoredSet, 'coupling' | 'rigId' | 'weightLbs'>;

/**
 * Why there is no estimate:
 * - `no_rig`: the set names no rig.
 * - `rig_not_found`: the rig given is not the set's rig, or none was given for it.
 * - `rig_not_weighed`: the set's rig has no mass recorded.
 * - `no_cable_load`: the set has no unit setting.
 */
export type BarLoadUnknownReason = 'no_rig' | 'rig_not_found' | 'rig_not_weighed' | 'no_cable_load';

export type BarLoadEstimate =
  | { kind: 'not_a_bar' }
  | { kind: 'unknown'; reason: BarLoadUnknownReason }
  | BarLoadKnown;

export interface BarLoadKnown {
  kind: 'estimate';
  rigId: string;
  /** Both cables: 2 × the unit setting. */
  cableLbs: number;
  /** Bar and carriage as recorded on the rig. Negative on a counterweighted carriage. */
  rigMassLbs: number;
  /** Cables plus rig, rounded to 1 lb. */
  barLbs: number;
  /** Present when the rig's uncertainty exceeds {@link BAR_LOAD_RANGE_ABOVE_LBS}. */
  range?: { lowLbs: number; highLbs: number };
  /** True only for a rig weighed at the rack; a stated or maker's figure is not measured. */
  measured: boolean;
  method: RigMethod;
  /** Lifting is about this much heavier than lowering. Never added into `barLbs`. */
  frictionLbs?: number;
}

/**
 * The estimated load on the bar for one unit's row of a bar set, with `rig` the rig that row
 * names. Both units on a bar hold the same setting, so the cables are 2 × this row's setting.
 */
export function estimatedBarLoad(set: BarLoadSet, rig: StoredRig | undefined): BarLoadEstimate {
  if (set.coupling !== 'rigid') return { kind: 'not_a_bar' };
  if (set.rigId === undefined) return unknown('no_rig');
  if (rig === undefined || rig.id !== set.rigId) return unknown('rig_not_found');
  if (rig.movingMassLbs === undefined || rig.method === undefined) {
    return unknown('rig_not_weighed');
  }
  if (set.weightLbs === undefined) return unknown('no_cable_load');
  return known(2 * set.weightLbs, rig, rig.movingMassLbs, rig.method);
}

/** The rig fields an estimate reads. */
export type BarLoadRig = Pick<
  StoredRig,
  'id' | 'movingMassLbs' | 'frictionLbs' | 'uncertaintyLbs' | 'method'
>;

/**
 * The estimate for a bar whose two cables hold `cableLbs` together, on `rig`. For a reader that
 * has both units' settings rather than one set's row, such as the wall or a cascade read-back.
 * `rig` undefined means the bar names no rig.
 */
export function estimateFromCables(
  cableLbs: number | null,
  rig: BarLoadRig | undefined,
): BarLoadEstimate {
  if (rig === undefined) return unknown('no_rig');
  if (rig.movingMassLbs === undefined || rig.method === undefined) {
    return unknown('rig_not_weighed');
  }
  if (cableLbs === null) return unknown('no_cable_load');
  return known(cableLbs, rig, rig.movingMassLbs, rig.method);
}

function unknown(reason: BarLoadUnknownReason): BarLoadEstimate {
  return { kind: 'unknown', reason };
}

function known(cableLbs: number, rig: BarLoadRig, mass: number, method: RigMethod): BarLoadKnown {
  const total = cableLbs + mass;
  const uncertainty = rig.uncertaintyLbs;
  return {
    kind: 'estimate',
    rigId: rig.id,
    cableLbs,
    rigMassLbs: mass,
    barLbs: Math.round(total),
    ...(uncertainty !== undefined && uncertainty > BAR_LOAD_RANGE_ABOVE_LBS
      ? {
          range: {
            lowLbs: Math.round(total - uncertainty),
            highLbs: Math.round(total + uncertainty),
          },
        }
      : {}),
    measured: method === 'bar_lift_test',
    method,
    ...(rig.frictionLbs !== undefined ? { frictionLbs: rig.frictionLbs } : {}),
  };
}
