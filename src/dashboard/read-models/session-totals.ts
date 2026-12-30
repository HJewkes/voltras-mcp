// One lift's share of the session totals: sets, reps and volume (VW-1176).
//
// Two units log two sessions, and the summary page opens one. A pair counts as one set with both
// units' work in it, so the page gives the same numbers from either session. When the other
// unit's row or load is missing, the set stays out of the volume and is counted as left out:
// doubling one unit's number would be a guess.

import { getStatedUnits } from '../../analytics/setup-cards.js';
import { log } from '../../logger.js';
import {
  mergeBarPair,
  readsAsBarRow,
  statedCardCoupling,
  type BarEffortStore,
} from '../../store/bar-efforts.js';
import { effortKeyOf } from '../../store/effort-count.js';
import { partnerOf, readRowsAround } from '../../store/partner-rows.js';
import { rowOrLoggedReps } from '../../store/rep-count.js';
import { tonnageLoadLbs } from '../../store/tonnage.js';
import { LOCAL_USER_ID, type StoredSet, type UnitCoupling } from '../../store/types.js';
import type { SessionSummaryExercise } from './session-summary-view.js';

export type ExerciseTotals = Pick<
  SessionSummaryExercise,
  'setCount' | 'totalReps' | 'volumeLbs' | 'unloadedSetCount' | 'oneUnitMissingCount'
>;

/** How the lift's setup cards say it is done. */
export interface LiftCards {
  coupling: UnitCoupling | undefined;
  oneUnit: boolean;
}

export async function readExerciseTotals(
  store: BarEffortStore,
  exerciseId: string | null,
  sets: readonly StoredSet[],
): Promise<ExerciseTotals> {
  const cards = await readCards(store, exerciseId);
  const rows = exerciseId === null ? sets : await readRowsAround(store, exerciseId, sets);
  const efforts = [...new Map(sets.map((set) => [effortKeyOf(set), set])).values()].map((set) =>
    readEffort(set, partnerOf(set, rows), cards),
  );
  const volumes = efforts.flatMap(({ volume }) => (typeof volume === 'number' ? [volume] : []));
  const leftOut = (why: LeftOut): number =>
    efforts.filter(({ reps, volume }) => reps > 0 && volume === why).length;
  return {
    setCount: efforts.length,
    totalReps: efforts.reduce((sum, { reps }) => sum + reps, 0),
    // Null, not 0, when no set gives a volume: it is unknown then, and `0 lb` reads as measured.
    volumeLbs: volumes.length === 0 ? null : volumes.reduce((sum, volume) => sum + volume, 0),
    unloadedSetCount: leftOut('unloaded'),
    oneUnitMissingCount: leftOut('one_unit_missing'),
  };
}

/** Why a set gives no volume. */
type LeftOut = 'unloaded' | 'one_unit_missing';

interface Effort {
  reps: number;
  volume: number | LeftOut;
}

function readEffort(set: StoredSet, partner: StoredSet | undefined, cards: LiftCards): Effort {
  const own = workOf(set);
  if (partner === undefined) {
    const reps = rowOrLoggedReps(set);
    if (own === undefined) return { reps, volume: 'unloaded' };
    return { reps, volume: isHalfOfAPair(set, cards) ? 'one_unit_missing' : own };
  }
  const reps = pairReps(set, partner, cards);
  const other = workOf(partner);
  if (own === undefined && other === undefined) return { reps, volume: 'unloaded' };
  if (own === undefined || other === undefined) return { reps, volume: 'one_unit_missing' };
  return { reps, volume: own + other };
}

/** Each row's own reps at its own load, as weekly volume adds them. */
function workOf(set: StoredSet): number | undefined {
  const load = tonnageLoadLbs(set);
  return load === undefined ? undefined : load * rowOrLoggedReps(set);
}

/** The bar's one count, or the side that did more on separate handles. */
function pairReps(set: StoredSet, partner: StoredSet, { coupling }: LiftCards): number {
  if (!readsAsBarRow(set, coupling) || !readsAsBarRow(partner, coupling)) {
    return Math.max(rowOrLoggedReps(set), rowOrLoggedReps(partner));
  }
  return rowOrLoggedReps(barEffortOf(set, partner));
}

/** Both units' rows as the one set the bar did. */
export function barEffortOf(set: StoredSet, partner: StoredSet): StoredSet {
  return mergeBarPair(partner.startedAt < set.startedAt ? [partner, set] : [set, partner]);
}

/** A lone row that was one of two: it has a group, or it is on a bar no card gives to one unit. */
export function isHalfOfAPair(set: StoredSet, { coupling, oneUnit }: LiftCards): boolean {
  if (set.bilateralGroupId !== undefined || set.coupling === 'rigid') return true;
  return !oneUnit && readsAsBarRow(set, coupling);
}

export async function readCards(
  store: BarEffortStore,
  exerciseId: string | null,
): Promise<LiftCards> {
  if (exerciseId === null) return { coupling: undefined, oneUnit: false };
  const key = { userId: LOCAL_USER_ID, exerciseId };
  const coupling = await statedCardCoupling(store, key);
  const list = store.listExerciseSetups?.bind(store);
  if (list === undefined) return { coupling, oneUnit: false };
  try {
    const units = await getStatedUnits({ listExerciseSetups: list }, key);
    return { coupling, oneUnit: units?.units === 1 };
  } catch (err) {
    log.warn('setup card units could not be read; treating them as not stated', err);
    return { coupling, oneUnit: false };
  }
}
