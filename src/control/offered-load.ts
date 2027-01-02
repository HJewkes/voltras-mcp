// The load a dashboard screen may offer for the lift in hand (VW-1143). Pure: it reads no store
// and writes to no unit.
//
// Every number here is one unit's setting. A wrong one can double what a person lifts, so
// anything that is not known gives no offer, with a reason, and the coach is asked instead.
//
// An offer is never stored. Its id is a digest of every fact it was worked out from, so a tap
// that names an older one no longer matches once any of them changes.

import { UNIT_LADDER } from '../analytics/bar-target.js';
import type { StatedUnits } from '../analytics/setup-cards.js';
import { sha256Hex } from '../host/hash.js';
import { isFreeWeight, type LiftUnits } from '../plan/lift-units.js';
import {
  plannedUnitSetting,
  type NoLoadReason,
  type PlannedLoadRow,
  type PlannedUnitSetting,
} from '../plan/planned-load.js';
import { PRIMARY_SLOT } from '../state/server-state.js';
import type { ReturnCap } from '../tools/plan-tools.js';

/** One unit as the offer sees it. `sessionId` is absent on a unit that is not in the workout. */
export interface OfferUnit {
  slotId: string;
  connected: boolean;
  /** The lifter goes on without it (VW-1301). */
  isSetAside?: boolean;
  deviceId?: string | undefined;
  sessionId?: string | undefined;
  exerciseId?: string | undefined;
  lastSetId?: string | undefined;
  openSetId?: string | undefined;
}

/** The lift in hand and the units, as they are now. */
export interface LiftFacts {
  lift: LiftUnits;
  /** How many units the setup card says, when it says. */
  stated: StatedUnits | undefined;
  /** Whatever changes when a confirmed setup card does. Only the id reads it. */
  cards: readonly unknown[];
  units: readonly OfferUnit[];
}

export interface OfferFacts extends LiftFacts {
  /** New on every server start. */
  bootId: string;
  row: PlannedLoadRow & { id: string; exerciseId: string };
  returnLimit: ReturnCap;
  /** The lifter's own limit, for one unit. */
  limitLbs: number | undefined;
}

type UnitsReason = 'units_not_stated' | 'unit_missing' | 'session_missing' | 'which_unit_unclear';

export type TargetUnits = { slots: string[] } | { reason: UnitsReason };

export type NoOfferReason =
  | NoLoadReason
  | UnitsReason
  | 'scale_not_stored'
  | 'return_held'
  | 'return_load_unknown'
  | 'over_load_limit';

export interface LoadOffer {
  kind: 'offer';
  id: string;
  /** What each unit in `slots` would be set to. */
  perUnitLbs: number;
  /** Both cables together, on a shared bar only. */
  totalLbs?: number;
  basis: 'planned' | 'return_load';
  slots: string[];
}

/** `reason` may also be a code of the workout commands, such as `no_session`. */
export interface NoOffer {
  kind: 'none';
  reason: string;
  message: string;
  /** The units a step down would go to. Left out where the server cannot tell which they are. */
  slots?: string[];
}

export type OfferedLoad = LoadOffer | NoOffer;

const WHY: Readonly<Record<NoOfferReason, string>> = {
  no_weight: 'The plan has no weight for this exercise.',
  scale_unknown: 'The plan does not say if its weight is for each unit or for both together.',
  scale_not_stored: 'The plan does not say if its weight is for each unit or for both together.',
  scale_mismatch: 'The plan was written for another setup of this exercise.',
  lift_unreadable: 'The setup card for this exercise cannot be read.',
  not_on_units: 'This exercise is not done on the units.',
  out_of_range: 'A unit cannot be set to the planned weight.',
  units_not_stated: 'No setup card says how this exercise uses the units.',
  unit_missing: 'A unit this exercise uses is not connected.',
  session_missing: 'A unit this exercise uses is not in this workout.',
  which_unit_unclear: 'It is not clear which unit this exercise uses.',
  return_held: 'The last sessions back from the break say to hold the load.',
  return_load_unknown: 'It has been a while, and no earlier load says how heavy to start.',
  over_load_limit: 'The planned weight is over your load limit.',
};

export function noOffer(reason: NoOfferReason): NoOffer {
  return { kind: 'none', reason, message: `${WHY[reason]} Ask the coach.` };
}

export function workOutOffer(facts: OfferFacts): OfferedLoad {
  const { row, lift, returnLimit, limitLbs } = facts;
  // First, because a setup card is what the lifter has to add before anything else can help.
  if (lift === 'not_stated') return noOffer('units_not_stated');
  const planned = plannedUnitSetting(row, lift, UNIT_LADDER);
  if (planned.kind === 'no_load') return noOffer(planned.reason);
  // Even on one unit: the card may have changed since, and 140 may have been meant for a bar.
  if (row.targetWeightScale === undefined) return noOffer('scale_not_stored');
  const target = targetUnits(facts);
  if ('reason' in target) return noOffer(target.reason);
  if (returnLimit.kind === 'unknown') return noOffer('return_load_unknown');
  if (returnLimit.kind === 'held' && !(planned.perUnitLbs <= (returnLimit.upToLbs ?? -1))) {
    return noOffer('return_held');
  }
  const { perUnitLbs, basis } = lowerOf(planned, returnLimit);
  if (!(perUnitLbs >= UNIT_LADDER.minLbs)) return noOffer('out_of_range');
  if (limitLbs !== undefined && perUnitLbs > limitLbs) return noOffer('over_load_limit');
  return {
    kind: 'offer',
    id: offerId(facts),
    perUnitLbs,
    ...(lift === 'shared_bar' ? { totalLbs: perUnitLbs * 2 } : {}),
    basis,
    slots: target.slots,
  };
}

/**
 * The units a load for this lift goes to. Two units are named together or not at all: one side
 * set without the other loads a bar unevenly.
 */
export function targetUnits({
  lift,
  stated,
  units,
}: Pick<LiftFacts, 'lift' | 'stated' | 'units'>): TargetUnits {
  const connected = units.filter((unit) => unit.connected);
  if (lift === 'not_stated') return { reason: 'units_not_stated' };
  if (lift === 'unreadable' || isFreeWeight(lift)) return { reason: 'which_unit_unclear' };
  if (lift === 'one_unit') return namedUnit(stated, connected);
  // With a handle on each unit, the one that is left can go on alone. A bar never can.
  const isOneLeft =
    lift === 'separate' && connected.length === 1 && units.some(({ isSetAside }) => isSetAside);
  if (connected.length !== 2 && !isOneLeft) return { reason: 'unit_missing' };
  return inWorkout(connected);
}

/** The card names the unit. A rig with only the default slot has no side, so it is that one. */
function namedUnit(
  stated: StatedUnits | undefined,
  connected: readonly OfferUnit[],
): { slots: string[] } | { reason: UnitsReason } {
  if (stated?.units !== 1) return { reason: 'which_unit_unclear' };
  const [only, ...others] = connected;
  const isLonePrimary = others.length === 0 && only?.slotId === PRIMARY_SLOT;
  const named = isLonePrimary ? only : connected.find(({ slotId }) => slotId === stated.unitSlot);
  return named === undefined ? { reason: 'unit_missing' } : inWorkout([named]);
}

function inWorkout(
  units: readonly OfferUnit[],
): { slots: string[] } | { reason: 'session_missing' } {
  if (units.some(({ sessionId }) => sessionId === undefined)) return { reason: 'session_missing' };
  return { slots: units.map(({ slotId }) => slotId) };
}

/** The planned setting, or the load on the way back from a break where that is less. */
export function lowerOf(
  planned: Extract<PlannedUnitSetting, { kind: 'set' }>,
  returnLimit: Exclude<ReturnCap, { kind: 'unknown' }>,
): Pick<LoadOffer, 'perUnitLbs' | 'basis'> {
  const { perUnitLbs } = planned;
  if (returnLimit.kind !== 'load') return { perUnitLbs, basis: 'planned' };
  const { stepLbs } = UNIT_LADDER;
  const returnLbs = Math.floor(returnLimit.loadLbs / stepLbs) * stepLbs;
  // Written so that a return load that is not a number is used, and then refused.
  if (perUnitLbs <= returnLbs) return { perUnitLbs, basis: 'planned' };
  return { perUnitLbs: returnLbs, basis: 'return_load' };
}

/** Rebuilt field by field, so neither key order nor a field nobody lists can change it. */
function offerId({ bootId, row, lift, stated, cards, units, ...rest }: OfferFacts): string {
  const { id, exerciseId, targetWeightLbs, targetWeightScale, targetLoadBasis, externalId } = row;
  const facts = [
    bootId,
    [id, exerciseId, targetWeightLbs, targetWeightScale, targetLoadBasis, externalId],
    [lift, stated?.units, stated?.units === 1 ? stated.unitSlot : null, cards],
    units.map((unit) => [
      [unit.slotId, unit.connected, unit.deviceId],
      [unit.sessionId, unit.exerciseId, unit.lastSetId, unit.openSetId],
    ]),
    [
      rest.returnLimit.kind,
      rest.returnLimit.kind === 'load' ? rest.returnLimit.loadLbs : null,
      rest.returnLimit.kind === 'held' ? rest.returnLimit.upToLbs : null,
      rest.returnLimit.basisSessionId,
    ],
    rest.limitLbs,
  ];
  return sha256Hex(JSON.stringify(facts)).slice(0, 32);
}
