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
import { partnerOf, readRowsAround } from '../../store/partner-rows.js';
import { countedReps, rowOrLoggedReps } from '../../store/rep-count.js';
import { tonnageLoadLbs } from '../../store/tonnage.js';
import { LOCAL_USER_ID, type StoredSet, type UnitCoupling } from '../../store/types.js';
import type { SessionSummaryBarSet, SessionSummaryExercise } from './session-summary-view.js';

export type ExerciseTotals = Pick<
  SessionSummaryExercise,
  'setCount' | 'totalReps' | 'volumeLbs' | 'unloadedSetCount' | 'oneUnitMissingCount'
>;

/** How the lift's setup cards say it is done. */
interface LiftCards {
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

/** The shared bar's load and count behind each row, by set id. A one-sided pair has none. */
export async function readBarSets(
  store: BarEffortStore,
  exerciseId: string | null,
  sets: readonly StoredSet[],
): Promise<Map<string, SessionSummaryBarSet>> {
  if (exerciseId === null) return new Map();
  const { coupling } = await readCards(store, exerciseId);
  const rows = await readRowsAround(store, exerciseId, sets);
  return new Map(
    sets.flatMap((set): [string, SessionSummaryBarSet][] => {
      const bar = barSetOf(set, partnerOf(set, rows), coupling);
      return bar === undefined ? [] : [[set.id, bar]];
    }),
  );
}

function barSetOf(
  set: StoredSet,
  partner: StoredSet | undefined,
  coupling: UnitCoupling | undefined,
): SessionSummaryBarSet | undefined {
  if (partner === undefined || !isBarPair(set, partner, coupling)) return undefined;
  if (set.weightLbs === undefined || partner.weightLbs === undefined) return undefined;
  if (isOneSided(set, partner, true)) return undefined;
  return {
    totalLbs: set.weightLbs + partner.weightLbs,
    repCount: barWork(set, partner).reps,
    unitLbs: [set.weightLbs, partner.weightLbs],
  };
}

function isBarPair(
  set: StoredSet,
  partner: StoredSet,
  coupling: UnitCoupling | undefined,
): boolean {
  return readsAsBarRow(set, coupling) && readsAsBarRow(partner, coupling);
}

/** Why a set gives no volume. */
type LeftOut = 'unloaded' | 'one_unit_missing';

interface Effort {
  reps: number;
  volume: number | LeftOut;
}

function readEffort(set: StoredSet, partner: StoredSet | undefined, cards: LiftCards): Effort {
  if (partner !== undefined) return readPair(set, partner, cards);
  const reps = rowOrLoggedReps(set);
  const work = workOf(set);
  if (work === undefined) return { reps, volume: 'unloaded' };
  return { reps, volume: isHalfOfAPair(set, cards) ? 'one_unit_missing' : work };
}

function readPair(set: StoredSet, partner: StoredSet, { coupling }: LiftCards): Effort {
  const isBar = isBarPair(set, partner, coupling);
  const most = Math.max(rowOrLoggedReps(set), rowOrLoggedReps(partner));
  if (set.weightLbs === undefined && partner.weightLbs === undefined) {
    return { reps: isBar ? barWork(set, partner).reps : most, volume: 'unloaded' };
  }
  if (isOneSided(set, partner, isBar)) return { reps: most, volume: 'one_unit_missing' };
  if (isBar) return barWork(set, partner);
  return { reps: most, volume: (workOf(set) ?? 0) + (workOf(partner) ?? 0) };
}

/** One unit's load is missing, or it counted nothing while the other did reps. */
function isOneSided(set: StoredSet, partner: StoredSet, isBar: boolean): boolean {
  if ((set.weightLbs === undefined) !== (partner.weightLbs === undefined)) return true;
  const repsOf = isBar ? countedReps : rowOrLoggedReps;
  return repsOf(set) > 0 !== repsOf(partner) > 0;
}

/** The bar's one count at both loads added, so the reps and the volume always agree. */
function barWork(set: StoredSet, partner: StoredSet): { reps: number; volume: number } {
  const effort = mergeBarPair(partner.startedAt < set.startedAt ? [partner, set] : [set, partner]);
  return { reps: rowOrLoggedReps(effort), volume: workOf(effort) ?? 0 };
}

function workOf(set: StoredSet): number | undefined {
  const load = tonnageLoadLbs(set);
  return load === undefined ? undefined : load * rowOrLoggedReps(set);
}

/** A lone row that was one of two: it has a group, or it is on a bar no card gives to one unit. */
function isHalfOfAPair(set: StoredSet, { coupling, oneUnit }: LiftCards): boolean {
  if (set.bilateralGroupId !== undefined || set.coupling === 'rigid') return true;
  return !oneUnit && readsAsBarRow(set, coupling);
}

async function readCards(store: BarEffortStore, exerciseId: string | null): Promise<LiftCards> {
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
