import { hasOpenSet, type Snapshot } from '../adapter';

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
} & ({ kind: 'apply'; offerId: string } | { kind: 'step'; deltaLbs: 5 | -5; shownLbs: number });

export interface LoadView {
  units: LoadUnits;
  slots: string[];
  lift: string;
  plannedLbs: number | null;
  /** What every unit says it is set to. Null when one has not said, or when two differ. */
  nowLbs: number | null;
  /** Why there is no planned load, in the server's words. */
  noOffer: string | null;
  apply: LoadTarget | null;
  lighter: LoadTarget | null;
  heavier: LoadTarget | null;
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
  const slots = offer?.kind === 'offer' ? offer.slots : null;
  const connected = snapshot.devices.filter(({ device }) => device.connected === true);
  const used = slots === null ? connected : connected.filter((d) => slots.includes(d.slotId));
  // One unit of a pair says nothing about the load of both, so no number and no button.
  const isPairBroken = lacksUnit(snapshot, used.length);
  const units = unitsOf(snapshot, isPairBroken ? 2 : used.length);
  const shared = { units, slots: used.map(({ slotId }) => slotId), lift: liftOf(snapshot) };
  const nowLbs = isPairBroken ? null : sameWeight(used.map(({ device }) => device.weightLbs));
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
      offer?.kind === 'offer' && !isPairBroken
        ? { kind: 'apply', ...shared, toLbs: offer.perUnitLbs, offerId: offer.id }
        : null,
    lighter: step(-STEP_LBS as -5),
    heavier: step(STEP_LBS),
  };
}

/**
 * The button on "Not confirmed", worked out from what is on screen now. A step may go again on its
 * own lift, while every unit holds one load. Anything else is the load planned for this lift, or
 * no button at all: a load meant for the last lift must never reach this one.
 */
export function retryLoad(unconfirmed: LoadTarget, view: LoadView): LoadTarget | null {
  const canStepAgain =
    unconfirmed.kind === 'step' && unconfirmed.lift === view.lift && view.nowLbs !== null;
  return canStepAgain ? { ...unconfirmed, slots: view.slots } : view.apply;
}

/**
 * Whether a unit of a pair is not connected. The server then offers no load, but it works the
 * offer out a moment after it lists the units, so an offer may still name the one that is gone.
 */
function lacksUnit({ offeredLoad, unitCoupling }: Snapshot, count: number): boolean {
  if (offeredLoad?.kind === 'offer') return count < offeredLoad.slots.length;
  return unitCoupling === 'rigid' && count < 2;
}

function unitsOf({ unitCoupling }: Snapshot, count: number): LoadUnits {
  if (count < 2) return 'one';
  return unitCoupling === 'rigid' ? 'bar' : 'each';
}

function sameWeight(weights: readonly (number | null | undefined)[]): number | null {
  const [first, ...others] = new Set(weights);
  return others.length === 0 ? (first ?? null) : null;
}
