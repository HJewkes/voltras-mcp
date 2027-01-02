// The load a dashboard screen may offer for the lift in hand (VW-1143). Pure: it reads no store
// and writes to no unit.
//
// Every number here is one unit's setting. A wrong one can double what a person lifts, so
// anything that is not known gives no offer, with a reason, and the coach is asked instead.
//
// An offer is never stored. Its id is a digest of every fact it was worked out from, so a tap
// that names an older one no longer matches once any of them changes.
//
// Where the plan has no weight that fits, the lifter may pick the first one (VW-1298), within every
// limit an offer has. Where nobody said how two units are joined, the lifter is asked that first.

import { UNIT_LADDER } from '../analytics/bar-target.js';
import type { StatedUnits } from '../analytics/setup-cards.js';
import { sha256Hex } from '../host/hash.js';
import { isFreeWeight, type LiftUnits } from '../plan/lift-units.js';
import type { UnitsJoined } from '../plan/units-joined.js';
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
  /** The lifter has a bar for two units. It orders the question, and answers nothing. */
  hasBar?: boolean;
  /** The lift a first weight was last set for ({@link liftKey}). */
  firstLoadOn?: string | undefined;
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
  /** How two units are joined is not known, so the lifter is asked. */
  ask?: UnitsQuestion;
  /** The lifter may set a first weight on `slots`. */
  first?: FirstLoad;
}

export interface UnitsQuestion {
  exerciseId: string;
  /** Both answers, the likely one first. */
  options: UnitsJoined[];
}

/** Every number is one unit's setting. */
export interface FirstLoad {
  id: string;
  slots: string[];
  minLbs: number;
  maxLbs: number;
  /** One was set on this lift already. Until then the units hold whatever they held before. */
  isApplied: boolean;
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
  const { row, returnLimit, limitLbs } = facts;
  const lift = liftOnUnits(facts);
  // First, because how the units are joined has to be known before anything else can help.
  if (lift === 'not_stated') return unitsNotStated(facts);
  const planned = plannedUnitSetting(row, lift, UNIT_LADDER);
  if (planned.kind === 'no_load') return orFirstLoad(facts, planned.reason);
  // Even on one unit: the card may have changed since, and 140 may have been meant for a bar.
  if (row.targetWeightScale === undefined) return orFirstLoad(facts, 'scale_not_stored');
  const target = targetUnits(facts);
  if ('reason' in target) return noOffer(target.reason);
  if (returnLimit.kind === 'unknown') return orFirstLoad(facts, 'return_load_unknown');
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

/** The only connected unit, when the others are not part of this workout any more. */
function loneUnit(units: readonly OfferUnit[]): OfferUnit | undefined {
  const [only, ...others] = units.filter((unit) => unit.connected);
  // One whose link just dropped is still on the lift, and may be on the same bar.
  const isAlone = units.every(
    (unit) => unit === only || unit.sessionId === undefined || unit.isSetAside,
  );
  return others.length === 0 && isAlone ? only : undefined;
}

/** With one unit there is nothing to join, so nothing has to be said. */
const liftOnUnits = ({ lift, units }: Pick<LiftFacts, 'lift' | 'units'>): LiftUnits =>
  lift === 'not_stated' && loneUnit(units) !== undefined ? 'one_unit' : lift;

function unitsNotStated({ row, units, hasBar }: OfferFacts): NoOffer {
  const connected = units.filter((unit) => unit.connected);
  if (connected.length !== 2) return noOffer('unit_missing');
  const options: UnitsJoined[] = hasBar ? ['one_bar', 'each_side'] : ['each_side', 'one_bar'];
  return { ...noOffer('units_not_stated'), ask: { exerciseId: row.exerciseId, options } };
}

/** No planned weight can be used, and one the lifter picks from the lowest up needs none. */
const FIRST_LOAD_REASONS: readonly NoOfferReason[] = [
  'no_weight',
  'scale_unknown',
  'scale_not_stored',
  'scale_mismatch',
  'return_load_unknown',
];

function orFirstLoad(facts: OfferFacts, reason: NoOfferReason): NoOffer {
  const none = noOffer(reason);
  const { returnLimit, limitLbs } = facts;
  const target = targetUnits(facts);
  if (!FIRST_LOAD_REASONS.includes(reason) || 'reason' in target) return none;
  const { minLbs, stepLbs } = UNIT_LADDER;
  const limits = [UNIT_LADDER.maxLbs, limitLbs, returnLbs(returnLimit)];
  const lowest = Math.min(...limits.filter((lbs) => lbs !== undefined));
  const maxLbs = Math.floor(lowest / stepLbs) * stepLbs;
  // Written so that a limit that is not a number gives none.
  if (!(maxLbs >= minLbs)) return none;
  const isApplied = facts.firstLoadOn === liftKey(facts);
  const first = { id: offerId(facts), slots: target.slots, minLbs, maxLbs, isApplied };
  return { kind: 'none', reason, message: WHY[reason], first };
}

/** One lift in one workout. */
export const liftKey = ({ row, units }: Pick<OfferFacts, 'row' | 'units'>): string =>
  JSON.stringify([row.exerciseId, units.map(({ sessionId }) => sessionId ?? null)]);

/** The most a lift may open with after a break. Undefined: no break says. */
function returnLbs(limit: ReturnCap): number | undefined {
  if (limit.kind === 'load') return limit.loadLbs;
  return limit.kind === 'held' ? (limit.upToLbs ?? 0) : undefined;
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
  if (lift === 'not_stated') {
    const only = loneUnit(units);
    return only === undefined ? { reason: 'units_not_stated' } : inWorkout([only]);
  }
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
