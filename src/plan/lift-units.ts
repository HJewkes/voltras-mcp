// How many units a lift uses and how they are joined, for turning a planned load into a unit
// setting (VW-1176).
//
// Same rule as a closing set (`couplingAtClose`): the card's stated coupling, else the catalog's
// bar default. Two differences, because a load is about to come out of it:
// - a card that cannot be read is `unreadable`, never "not stated". A lift can be a shared bar
//   only because its card says so, and reading it as separate would double a planned total;
// - the last sets are not read. They describe the card as it was then.

import { getStatedCoupling, getStatedUnits } from '../analytics/setup-cards.js';
import { couplingAtClose } from '../exercises/bar-lift.js';
import type { Exercise } from '../exercises/exercise-service.js';
import { defaultLoadBasis } from '../exercises/load-basis.js';
import { isLoggedLift } from '../exercises/logged-lift.js';
import { log } from '../logger.js';
import { LOCAL_USER_ID, type SessionStore, type StoredExerciseSetup } from '../store/types.js';

export type LiftUnits =
  /** Two units pull one bar. */
  | 'shared_bar'
  /** A card says each unit has its own handle. */
  | 'separate'
  /**
   * A cable lift whose card does not say how two units are joined, so it could be a bar nobody
   * described. One unit reads it as `separate`; do not put its number on two units.
   */
  | 'not_stated'
  | 'one_unit'
  /** A free-weight or machine lift: no unit holds its load. */
  | 'no_unit'
  /** As `no_unit`, with a dumbbell in each hand: a weight may be one dumbbell's or the pair's. */
  | 'two_dumbbells'
  /** The card could not be read, or its answers contradict each other. */
  | 'unreadable';

/** No unit holds the lift's load: the lifter says what they lifted. */
export const isFreeWeight = (lift: LiftUnits): lift is 'no_unit' | 'two_dumbbells' =>
  lift === 'no_unit' || lift === 'two_dumbbells';

export interface LiftUnitsSource {
  readonly store: Pick<SessionStore, 'listExerciseSetups'>;
  readonly exercises: {
    getById(id: string): Pick<Exercise, 'id' | 'cableEquivalent' | 'equipment'> | undefined;
  };
}

export async function readLiftUnits(
  source: LiftUnitsSource,
  exerciseId: string,
): Promise<LiftUnits> {
  const exercise = source.exercises.getById(exerciseId);
  if (exercise !== undefined && isLoggedLift(exercise)) {
    return defaultLoadBasis(exercise) === 'dumbbell_each' ? 'two_dumbbells' : 'no_unit';
  }
  try {
    const key = { userId: LOCAL_USER_ID, exerciseId };
    const setups = await source.store.listExerciseSetups(key);
    // One read for both answers, so a card confirmed in between cannot split them.
    const cards = { listExerciseSetups: () => Promise.resolve(setups) };
    if ((await getStatedUnits(cards, key))?.units === 1) {
      return joinedAfterOneUnit(setups) ? 'unreadable' : 'one_unit';
    }
    const coupling = couplingAtClose(await getStatedCoupling(cards, key), exerciseId, false);
    if (coupling === undefined) return 'not_stated';
    return coupling === 'rigid' ? 'shared_bar' : 'separate';
  } catch (err) {
    log.warn('setup card could not be read; no planned load is offered for the lift', err);
    return 'unreadable';
  }
}

/**
 * True when a later card says how two units are joined, over an older one that says one unit.
 * A card may state a coupling with no unit count, so the older count still stands and the two
 * contradict. Nobody has said which is right now.
 */
function joinedAfterOneUnit(setups: readonly StoredExerciseSetup[]): boolean {
  const latest = setups
    .filter((s) => s.confirmedAt !== undefined)
    .filter((s) => s.card?.units !== undefined || s.card?.coupling !== undefined)
    .sort((a, b) => b.confirmedAt!.localeCompare(a.confirmedAt!))[0];
  return latest?.card?.coupling !== undefined;
}
