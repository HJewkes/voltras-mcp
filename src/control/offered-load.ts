// The load a dashboard screen may offer for the lift in hand (VW-1143). Pure: it reads no store
// and writes to no unit.
//
// Every number here is one unit's setting. A wrong one can double what a person lifts, so
// anything that is not known gives no offer, with a reason, and the coach is asked instead.
//
// An offer is never stored. Its id is a digest of every fact it was worked out from, so a tap
// that names an older one no longer matches once any of them changes.

import { createHash } from 'node:crypto';

import { UNIT_LADDER } from '../analytics/bar-target.js';
import type { StatedUnits } from '../analytics/setup-cards.js';
import type { LiftUnits } from '../plan/lift-units.js';
import {
  plannedUnitSetting,
  type NoLoadReason,
  type PlannedLoadRow,
  type PlannedUnitSetting,
} from '../plan/planned-load.js';
import { PRIMARY_SLOT } from '../state/server-state.js';

/** One unit as the offer sees it. `sessionId` is absent on a unit that is not in the workout. */
export interface OfferUnit {
  slotId: string;
  connected: boolean;
  /** Connected, in a session, perhaps loaded, or a unit this server has met and lost. */
  known: boolean;
  deviceId?: string | undefined;
  sessionId?: string | undefined;
  exerciseId?: string | undefined;
  lastSetId?: string | undefined;
  openSetId?: string | undefined;
}

/** What a return from a break allows on one unit today. */
export type ReturnLimit =
  | { kind: 'none' }
  | { kind: 'load'; loadLbs: number }
  /** The lifter's own ratings hold the climb back, so its next step is the coach's to judge. */
  | { kind: 'held' }
  /** A return is in force, and no load from before the break says how heavy. */
  | { kind: 'unknown' };

/** The lift in hand and the units, as they are now. */
export interface LiftFacts {
  lift: LiftUnits | 'not_stated';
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
  returnLimit: ReturnLimit;
  /** The lifter's own limit, for one unit. */
  limitLbs: number | undefined;
}

type UnitsReason = 'units_not_stated' | 'unit_missing' | 'session_missing' | 'which_unit_unclear';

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
  units_not_stated: 'Nobody has said how the two units are joined on this exercise.',
  unit_missing: 'A unit this exercise uses is not connected.',
  session_missing: 'A unit this exercise uses is not in this workout.',
  which_unit_unclear: 'It is not clear which unit this exercise uses.',
  return_held: 'The last sessions back from the break say to hold the load.',
  return_load_unknown: 'You are back from a break, and no earlier load says how heavy to start.',
  over_load_limit: 'The planned weight is over your load limit.',
};

export function noOffer(reason: NoOfferReason): NoOffer {
  return { kind: 'none', reason, message: `${WHY[reason]} Ask the coach.` };
}

export function workOutOffer(facts: OfferFacts): OfferedLoad {
  const { row, lift, returnLimit, limitLbs } = facts;
  const planned = plannedUnitSetting(row, lift === 'not_stated' ? 'separate' : lift, UNIT_LADDER);
  if (planned.kind === 'no_load') return noOffer(planned.reason);
  const target = targetUnits(facts);
  if ('reason' in target) return noOffer(target.reason);
  // Whatever the card says now, a number nobody marked may have been meant for both together.
  if (target.slots.length > 1 && row.targetWeightScale === undefined) {
    return noOffer('scale_not_stored');
  }
  if (returnLimit.kind === 'unknown') return noOffer('return_load_unknown');
  if (returnLimit.kind === 'held') return noOffer('return_held');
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
}: Pick<LiftFacts, 'lift' | 'stated' | 'units'>): { slots: string[] } | { reason: UnitsReason } {
  const connected = units.filter((unit) => unit.connected);
  const usesTwo = lift === 'shared_bar' || lift === 'separate' || stated?.units === 2;
  if (lift === 'unreadable' || lift === 'no_unit') return { reason: 'which_unit_unclear' };
  if (lift === 'one_unit') return namedUnit(stated, connected);
  if (usesTwo && connected.length !== 2) return { reason: 'unit_missing' };
  if (lift === 'not_stated' && units.filter((unit) => unit.known).length > 1) {
    return { reason: 'units_not_stated' };
  }
  if (connected.length === 0) return { reason: 'unit_missing' };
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

function lowerOf(
  planned: Extract<PlannedUnitSetting, { kind: 'set' }>,
  returnLimit: Extract<ReturnLimit, { kind: 'none' | 'load' }>,
): Pick<LoadOffer, 'perUnitLbs' | 'basis'> {
  const { perUnitLbs } = planned;
  if (returnLimit.kind === 'none') return { perUnitLbs, basis: 'planned' };
  const { stepLbs } = UNIT_LADDER;
  const returnLbs = Math.floor(returnLimit.loadLbs / stepLbs) * stepLbs;
  // Written so that a return load that is not a number is used, and then refused.
  if (perUnitLbs <= returnLbs) return { perUnitLbs, basis: 'planned' };
  return { perUnitLbs: returnLbs, basis: 'return_load' };
}

/** Rebuilt field by field, so neither key order nor a field nobody lists can change it. */
function offerId({ bootId, row, lift, stated, cards, units, ...rest }: OfferFacts): string {
  const { id, exerciseId, targetWeightLbs, targetWeightScale, externalId } = row;
  const facts = [
    bootId,
    [id, exerciseId, targetWeightLbs, targetWeightScale, externalId],
    [lift, stated?.units, stated?.units === 1 ? stated.unitSlot : null, cards],
    units.map((unit) => [
      [unit.slotId, unit.connected, unit.known, unit.deviceId],
      [unit.sessionId, unit.exerciseId, unit.lastSetId, unit.openSetId],
    ]),
    [rest.returnLimit.kind, rest.returnLimit.kind === 'load' ? rest.returnLimit.loadLbs : null],
    rest.limitLbs,
  ];
  return createHash('sha256').update(JSON.stringify(facts)).digest('hex').slice(0, 32);
}
