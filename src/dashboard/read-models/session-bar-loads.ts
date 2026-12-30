// What both units held for each set on a shared bar (VW-1176). Each unit logs its own session, so
// one session's rows hold one unit's setting. The page prints the next load as a total, and one
// unit's number above it would read as half the load.

import { readsAsBarRow, statedCardCoupling, type BarEffortStore } from '../../store/bar-efforts.js';
import { LOCAL_USER_ID, type StoredSet } from '../../store/types.js';
import { partnerOf, readRowsAround } from '../../tools/next-load-bar.js';
import type { SessionSummaryBarLoad } from './session-summary-view.js';

/** Keyed by set id. A set that is not on a bar, or recorded no load, has no entry. */
export async function readBarLoads(
  store: BarEffortStore,
  exerciseId: string | null,
  sets: readonly StoredSet[],
): Promise<Map<string, SessionSummaryBarLoad>> {
  const loads = new Map<string, SessionSummaryBarLoad>();
  if (exerciseId === null) return loads;
  const card = await statedCardCoupling(store, { userId: LOCAL_USER_ID, exerciseId });
  const onBar = sets.filter((set) => set.weightLbs !== undefined && readsAsBarRow(set, card));
  if (onBar.length === 0) return loads;
  const rows = await readRowsAround(store, exerciseId, onBar, onBar[0]!.lifter);
  for (const set of onBar) {
    loads.set(set.id, { otherUnitLbs: partnerOf(set, rows)?.weightLbs ?? null });
  }
  return loads;
}
