// The load a tonnage reader multiplies by reps (VW-1039).
//
// A dumbbell set is logged per hand (`load_basis = 'dumbbell_each'`), so a pair of 50s is stored
// as 50. Tonnage is the work both hands did, so it counts that load twice. Nothing else does:
// the load shown to the lifter, the progression load and the estimated max all read `weightLbs`
// as stored, because a dumbbell lift's strength is per hand.
//
// A lift done with one dumbbell (goblet squat, one-arm row) is never stored as `dumbbell_each`:
// `set.log` refuses that basis for it (`exercises/load-basis.ts`), so its load counts once. A
// device set carries no load basis and reads exactly as before.

import type { StoredSet } from './types.js';

type TonnageBearing = Pick<StoredSet, 'weightLbs' | 'loadBasis'>;

/** How many times a set's stored load counts toward tonnage: 2 for a dumbbell pair, else 1. */
export function tonnageFactor(set: Pick<StoredSet, 'loadBasis'>): number {
  return set.loadBasis === 'dumbbell_each' ? 2 : 1;
}

/** The set's stored load as tonnage counts it, or `undefined` when it has no recorded load. */
export function tonnageLoadLbs(set: TonnageBearing): number | undefined {
  return set.weightLbs === undefined ? undefined : set.weightLbs * tonnageFactor(set);
}
