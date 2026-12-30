// What both units held for each set on a shared bar (VW-1176). Each unit logs its own session, so
// one session's rows hold one unit's setting. The page prints the next load as a total, and one
// unit's number above it would read as half the load.

import { readsAsBarRow, type BarEffortStore } from '../../store/bar-efforts.js';
import { partnerOf, readPairRows, type PartnerStore } from '../../store/partner-rows.js';
import { rowOrLoggedReps } from '../../store/rep-count.js';
import type { StoredSet } from '../../store/types.js';
import { barEffortOf, isHalfOfAPair, readCards } from './session-totals.js';
import type { SessionSummaryBarLoad } from './session-summary-view.js';

/** Keyed by set id. A set two units did not share, or with no load, has no entry. */
export async function readBarLoads(
  store: BarEffortStore & PartnerStore,
  exerciseId: string | null,
  sets: readonly StoredSet[],
): Promise<Map<string, SessionSummaryBarLoad>> {
  if (exerciseId === null) return new Map();
  const cards = await readCards(store, exerciseId);
  const onBar = sets.filter(
    (set) =>
      set.weightLbs !== undefined &&
      readsAsBarRow(set, cards.coupling) &&
      isHalfOfAPair(set, cards),
  );
  const rows = await readPairRows(store, onBar);
  return new Map(onBar.map((set) => [set.id, barLoadOf(set, partnerOf(set, rows))]));
}

function barLoadOf(set: StoredSet, partner: StoredSet | undefined): SessionSummaryBarLoad {
  const effort = partner === undefined ? undefined : barEffortOf(set, partner);
  if (partner?.weightLbs === undefined || effort?.weightLbs === undefined) {
    return { otherUnitLbs: null, effort: null };
  }
  const { weightLbs } = effort;
  return {
    otherUnitLbs: partner.weightLbs,
    effort: { weightLbs, repCount: rowOrLoggedReps(effort) },
  };
}
