// How the lifter says two units are joined for a lift (VW-1298): asked once on the load card, and
// changed later from the lift.
//
// The answer is a setup card of its own, so no answer about the rig is touched and none is made up.
// Its id is not one the setup inference makes, and the inference leaves it alone.

import type { SessionStore, SetupCard, UnitCoupling } from '../store/types.js';
import { LOCAL_USER_ID } from '../store/types.js';
import { statedSetupId } from '../store/exercise-setups.js';
import type { LiftUnits } from './lift-units.js';

/** One bar on both units, or a handle on each. */
export type UnitsJoined = 'one_bar' | 'each_side';

const COUPLING: Readonly<Record<UnitsJoined, UnitCoupling>> = {
  one_bar: 'rigid',
  each_side: 'independent',
};

/** Null: the lift uses one unit or none, or nobody has said. */
export function joinedOf(lift: LiftUnits): UnitsJoined | null {
  if (lift === 'shared_bar') return 'one_bar';
  return lift === 'separate' ? 'each_side' : null;
}

export async function saveUnitsJoined(
  store: Pick<SessionStore, 'getExerciseSetup' | 'putExerciseSetup'>,
  exerciseId: string,
  joined: UnitsJoined,
): Promise<void> {
  const key = { userId: LOCAL_USER_ID, exerciseId };
  const id = statedSetupId(key);
  const before = await store.getExerciseSetup(id);
  const now = new Date().toISOString();
  const card: SetupCard = { ...before?.card, units: 2, coupling: COUPLING[joined] };
  await store.putExerciseSetup({
    ...{ id, ...key, detectedAt: before?.detectedAt ?? now },
    ...{ confirmedAt: now, card },
  });
}
