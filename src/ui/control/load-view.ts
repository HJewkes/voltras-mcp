import type { FirstLoad, UnitsQuestion } from '../../control/offered-load.js';
import { hasOpenSet, type Snapshot } from '../../dashboard/spa/adapter';

export const STEP_LBS = 5;
/** The server's own limits on a step (`src/control/apply-load.ts`). It checks them again. */
const OVER_PLAN_LBS = 10;
const LIGHTEST_LBS = 5;

/** `each` is two separate handles, and `bar` two units on one bar, where a total means something. */
export type LoadUnits = 'one' | 'each' | 'bar';

/** One load a tap asks for. Every number is one unit's setting. */
export type LoadTarget = {
  units: LoadUnits;
  /** The units it goes to. */
  slots: string[];
  /** The session and lift it was drawn for. It is never sent for another ({@link liftOf}). */
  lift: string;
  toLbs: number;
} & (
  | { kind: 'apply'; offerId: string }
  | { kind: 'step'; deltaLbs: 5 | -5; shownLbs: number }
  | { kind: 'first'; firstId: string }
);

export interface LoadView {
  units: LoadUnits;
  slots: string[];
  lift: string;
  plannedLbs: number | null;
  /**
   * What every unit of this lift is set to. Null when one has not said, when two differ, or when
   * the server cannot tell which units the lift uses.
   */
  nowLbs: number | null;
  /** Why there is no planned load, in the server's words. */
  noOffer: string | null;
  apply: LoadTarget | null;
  lighter: LoadTarget | null;
  heavier: LoadTarget | null;
  /** Nobody said how this lift's two units are joined, so the card asks that and nothing else. */
  ask: UnitsQuestion | null;
  /** The plan has no weight that fits, so the lifter picks the first one between these. */
  first: FirstLoad | null;
}

/** The session and lift on screen, as the server tells them apart. */
export function liftOf(snapshot: Snapshot | null): string {
  const { sessionId = null, exercise = null } = snapshot?.freshness ?? {};
  return JSON.stringify([sessionId, exercise]);
}

/** What the load card shows and may send, or null where there is no card (VW-1143). */
export function readLoadView(snapshot: Snapshot | null): LoadView | null {
  if (snapshot === null || snapshot.control !== 'load') return null;
  if (snapshot.session === null || hasOpenSet(snapshot)) return null;
  const offer = snapshot.offeredLoad ?? null;
  const connected = snapshot.devices.filter(({ device }) => device.connected === true);
  // The server works the offer out a moment after it lists the units, so it may name one that is
  // gone. One unit of a pair says nothing about the load of both: no number and no button.
  const slots = offer?.slots ?? null;
  const used = connected.filter(({ slotId }) => slots?.includes(slotId));
  const isUnclear = slots === null || used.length < slots.length;
  const units = unitsOf(snapshot, slots?.length ?? connected.length);
  const shared = { units, slots: used.map(({ slotId }) => slotId), lift: liftOf(snapshot) };
  const nowLbs = isUnclear ? null : sameWeight(used.map(({ device }) => device.weightLbs));
  const plannedLbs = offer?.kind === 'offer' ? offer.perUnitLbs : null;
  const step = (deltaLbs: 5 | -5): LoadTarget | null => {
    if (nowLbs === null) return null;
    const toLbs = nowLbs + deltaLbs;
    // Heavier needs a plan to be measured against. Lighter never does.
    const isAllowed =
      deltaLbs < 0
        ? toLbs >= LIGHTEST_LBS
        : plannedLbs !== null && toLbs <= plannedLbs + OVER_PLAN_LBS;
    return isAllowed ? { kind: 'step', ...shared, toLbs, deltaLbs, shownLbs: nowLbs } : null;
  };
  return {
    ...shared,
    plannedLbs,
    nowLbs,
    noOffer: offer?.kind === 'none' ? offer.message : null,
    apply:
      offer?.kind === 'offer' && !isUnclear
        ? { kind: 'apply', ...shared, toLbs: offer.perUnitLbs, offerId: offer.id }
        : null,
    lighter: step(-STEP_LBS as -5),
    heavier: step(STEP_LBS),
    ask: (offer?.kind === 'none' && offer.ask) || null,
    first: (offer?.kind === 'none' && !isUnclear && offer.first) || null,
  };
}

/**
 * Where the lifter picks the lift's first weight: `to_find` until one is set. Until then neither
 * the plan nor what the units happen to hold says what to lift.
 */
export function readFirstWeight(snapshot: Snapshot | null): 'to_find' | 'applied' | null {
  const offer = snapshot?.offeredLoad;
  if (readLoadView(snapshot) === null || offer?.kind !== 'none') return null;
  if (offer.ask !== undefined) return 'to_find';
  if (offer.first === undefined) return null;
  return offer.first.isApplied ? 'applied' : 'to_find';
}

/** A first weight the lifter picked. Null where the card has none to pick, or not that one. */
export function firstTarget({ first, ...view }: LoadView, toLbs: number): LoadTarget | null {
  if (first === null || toLbs < first.minLbs || toLbs > first.maxLbs) return null;
  const { units, slots, lift } = view;
  return { kind: 'first', units, slots, lift, toLbs, firstId: first.id };
}

/**
 * The button on "Not confirmed": only ever one of the card's own buttons as they are now, so every
 * limit the card keeps holds here too. The same step, if the card still offers it on the same lift.
 * Otherwise the load planned for this lift, or no button. A first weight goes the same way.
 */
export function retryLoad(unconfirmed: LoadTarget, view: LoadView): LoadTarget | null {
  if (unconfirmed.kind === 'step' && unconfirmed.lift === view.lift) {
    const step = unconfirmed.deltaLbs > 0 ? view.heavier : view.lighter;
    if (step?.toLbs === unconfirmed.toLbs) return step;
  }
  if (unconfirmed.kind === 'first' && unconfirmed.lift === view.lift) {
    return firstTarget(view, unconfirmed.toLbs) ?? view.apply;
  }
  return view.apply;
}

function unitsOf({ unitCoupling }: Snapshot, count: number): LoadUnits {
  if (count < 2) return 'one';
  return unitCoupling === 'rigid' ? 'bar' : 'each';
}

function sameWeight(weights: readonly (number | null | undefined)[]): number | null {
  const [first, ...others] = new Set(weights);
  return others.length === 0 ? (first ?? null) : null;
}
