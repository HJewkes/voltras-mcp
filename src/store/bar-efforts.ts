// A bar two units share, read as one effort at the total load (VW-1106).
//
// On a rigid bar both units' rows are one lift: the load the lifter moved is the two
// settings added, and the reps are the bar's one count (VW-1102). History, bests, plateau
// and goals read the series at that total, so they take their rows through here.
//
// Sets stored before the coupling was recorded have none. A grouped pair on a catalog bar
// lift reads as a bar too, unless the setup card says the units are on their own handles,
// so a lift's series does not step from one unit's load to the total. Nothing stored
// changes: this is a read.
//
// A bar row with no partner row (an older set where only one unit was recorded, or a
// one-unit set on a bar lift) is at neither scale for certain. It is kept out of the
// effort series rather than doubled or compared against totals.
//
// Readers that set or suggest a unit's load (progression, warm-ups, relative intensity,
// load drift) do not come through here: they stay at the per-unit scale they act on.

import { getStatedCoupling } from '../analytics/setup-cards.js';
import { barCountOfStoredPair } from '../state/bar-count.js';
import { barLiftKind } from '../exercises/bar-lift.js';
import { log } from '../logger.js';
import type { ExerciseSetsFilter, SessionStore, StoredSet, UnitCoupling } from './types.js';

/** The rows a series reads, and how many bar rows were left out for having no partner. */
export interface BarEffortRead {
  sets: StoredSet[];
  loneBarRows: number;
}

/**
 * Whether a row is one unit of a bar: frozen `rigid`, or no coupling recorded on a catalog
 * bar lift whose card does not say the units are independent.
 */
export function readsAsBarRow(set: StoredSet, card: UnitCoupling | undefined): boolean {
  if (set.coupling !== undefined) return set.coupling === 'rigid';
  return card !== 'independent' && barLiftKind(set.exerciseId) !== null;
}

/**
 * The rows as efforts: each bar pair becomes one row at the summed load and the bar's
 * count, placed where its first row was. Other rows pass through unchanged. Pure.
 */
export function asBarEfforts(
  sets: readonly StoredSet[],
  card: UnitCoupling | undefined,
): BarEffortRead {
  const pairs = barPairsByGroup(sets, card);
  const out: StoredSet[] = [];
  let loneBarRows = 0;
  const merged = new Set<string>();
  for (const set of sets) {
    if (!readsAsBarRow(set, card)) {
      out.push(set);
      continue;
    }
    const pair = set.bilateralGroupId === undefined ? undefined : pairs.get(set.bilateralGroupId);
    if (pair === undefined) loneBarRows += 1;
    else if (!merged.has(set.bilateralGroupId!)) {
      merged.add(set.bilateralGroupId!);
      out.push(mergeBarPair(pair));
    }
  }
  return { sets: out, loneBarRows };
}

/** Groups holding exactly two bar rows, earlier start first. */
function barPairsByGroup(
  sets: readonly StoredSet[],
  card: UnitCoupling | undefined,
): Map<string, [StoredSet, StoredSet]> {
  const groups = new Map<string, StoredSet[]>();
  for (const set of sets) {
    const groupId = set.bilateralGroupId;
    if (groupId === undefined || !readsAsBarRow(set, card)) continue;
    groups.set(groupId, [...(groups.get(groupId) ?? []), set]);
  }
  const pairs = new Map<string, [StoredSet, StoredSet]>();
  for (const [groupId, rows] of groups) {
    const [a, b] = [...rows].sort((x, y) => x.startedAt.localeCompare(y.startedAt));
    if (rows.length === 2 && a !== undefined && b !== undefined) pairs.set(groupId, [a, b]);
  }
  return pairs;
}

/**
 * One row for the bar: the two loads added (so unequal settings total their sum), the
 * bar's one count, no side. Tonnage reads the bar's count at the total.
 */
export function mergeBarPair([first, second]: readonly [StoredSet, StoredSet]): StoredSet {
  const { side: _side, limb: _limb, ...rest } = first;
  const load = totalLoad(first.weightLbs, second.weightLbs);
  const count = barCountOfStoredPair(first, second).count;
  // Both counts a reader may take (`countedReps`, `rowOrLoggedReps`) read the bar's; the rep
  // rows stay the first unit's, as both cables moved together.
  const merged: StoredSet = {
    ...rest,
    firmwareRepCount: count,
    loggedReps: count,
    coupling: 'rigid',
  };
  if (load === undefined) delete merged.weightLbs;
  else merged.weightLbs = load;
  return merged;
}

function totalLoad(a: number | undefined, b: number | undefined): number | undefined {
  return Number.isFinite(a) && Number.isFinite(b) ? (a as number) + (b as number) : undefined;
}

/** The store slice the effort read needs. A store with no setup cards reads none stated. */
export type BarEffortStore = Pick<SessionStore, 'getSetsForExercise'> &
  Partial<Pick<SessionStore, 'listExerciseSetups'>>;

/** One exercise's rows as efforts, with the card's stated coupling applied. */
export async function getEffortSetsForExercise(
  store: BarEffortStore,
  filter: ExerciseSetsFilter,
): Promise<BarEffortRead> {
  const rows = await store.getSetsForExercise(filter);
  return asBarEfforts(rows, await statedCardCoupling(store, filter));
}

/** The card's coupling, or undefined when none is stated or the card cannot be read. */
export async function statedCardCoupling(
  store: Partial<Pick<SessionStore, 'listExerciseSetups'>>,
  key: { userId: string; exerciseId: string },
): Promise<UnitCoupling | undefined> {
  const list = store.listExerciseSetups?.bind(store);
  if (list === undefined) return undefined;
  try {
    return await getStatedCoupling({ listExerciseSetups: list }, key);
  } catch (err) {
    log.warn('setup card coupling could not be read; treating it as not stated', err);
    return undefined;
  }
}
