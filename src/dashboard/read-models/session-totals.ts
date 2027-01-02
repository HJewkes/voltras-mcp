// One lift's share of the session totals: sets, reps and volume (VW-1176).
//
// Two units log two sessions, and the summary page opens one. A pair counts as one set with both
// units' work in it, so the page gives the same numbers from either session. When the other
// unit's row, load or reps are missing, the set stays out of the volume and is counted as left out:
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
import { partnerOf, readPairRows, type PartnerStore } from '../../store/partner-rows.js';
import { countedReps, rowOrLoggedReps } from '../../store/rep-count.js';
import { tonnageLoadLbs } from '../../store/tonnage.js';
import {
  LOCAL_USER_ID,
  type SetHead,
  type StoredSet,
  type UnitCoupling,
} from '../../store/types.js';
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
  store: BarEffortStore & PartnerStore,
  exerciseId: string | null,
  sets: readonly StoredSet[],
): Promise<ExerciseTotals> {
  const cards = await readCards(store, exerciseId);
  return totalsOf(sets, await readPairRows(store, sets), cards);
}

/** The same from rows already read. `rows` holds every row of the pairs `sets` belong to. */
export function totalsOf(
  sets: readonly SetHead[],
  rows: readonly SetHead[],
  cards: LiftCards,
): ExerciseTotals {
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

function readEffort(set: SetHead, partner: SetHead | undefined, cards: LiftCards): Effort {
  if (partner !== undefined) return readPair(set, partner, cards);
  const reps = rowOrLoggedReps(set);
  const work = workOf(set);
  if (work === undefined) return { reps, volume: 'unloaded' };
  return { reps, volume: isHalfOfAPair(set, cards) ? 'one_unit_missing' : work };
}

function readPair(set: SetHead, partner: SetHead, { coupling }: LiftCards): Effort {
  const isBar = readsAsBarRow(set, coupling) && readsAsBarRow(partner, coupling);
  const most = Math.max(rowOrLoggedReps(set), rowOrLoggedReps(partner));
  if (set.weightLbs === undefined && partner.weightLbs === undefined) {
    return { reps: isBar ? barWork(set, partner).reps : most, volume: 'unloaded' };
  }
  if (isOneSided(set, partner, isBar)) return { reps: most, volume: 'one_unit_missing' };
  if (isBar) return barWork(set, partner);
  return { reps: most, volume: (workOf(set) ?? 0) + (workOf(partner) ?? 0) };
}

/** One unit's load is missing, or it counted nothing while the other did reps. */
function isOneSided(set: SetHead, partner: SetHead, isBar: boolean): boolean {
  if ((set.weightLbs === undefined) !== (partner.weightLbs === undefined)) return true;
  const repsOf = isBar ? countedReps : rowOrLoggedReps;
  return repsOf(set) > 0 !== repsOf(partner) > 0;
}

/** The bar's one count at both loads added, so the reps and the volume always agree. */
function barWork(set: SetHead, partner: SetHead): { reps: number; volume: number } {
  const effort = barEffortOf(set, partner);
  return { reps: rowOrLoggedReps(effort), volume: workOf(effort) ?? 0 };
}

function workOf(set: SetHead): number | undefined {
  const load = tonnageLoadLbs(set);
  return load === undefined ? undefined : load * rowOrLoggedReps(set);
}

/** Both units' rows as the one set the bar did. */
export function barEffortOf(set: SetHead, partner: SetHead): SetHead {
  return mergeBarPair(partner.startedAt < set.startedAt ? [partner, set] : [set, partner]);
}

/**
 * A lone row that was one of two: it has a group, or it is on a bar and neither the card nor a
 * stated limb gives the set to one unit.
 */
export function isHalfOfAPair(set: SetHead, { coupling, oneUnit }: LiftCards): boolean {
  if (set.bilateralGroupId !== undefined || set.coupling === 'rigid') return true;
  return !oneUnit && set.limb === undefined && readsAsBarRow(set, coupling);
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
