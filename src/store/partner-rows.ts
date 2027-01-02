// The other unit's rows of a set two units did together (VW-1176). Each unit logs its own
// session, so one session's rows can hold half of a pair.

import type { SessionStore, SetHead, StoredSet } from './types.js';

export type PartnerStore = Pick<SessionStore, 'getSetsInBilateralGroup'>;

/**
 * Every row of the pairs these sets belong to. Read by group id, never through a lift's
 * history: that is one lifter's, and two people can share a session.
 */
export async function readPairRows(
  store: PartnerStore,
  sets: readonly StoredSet[],
): Promise<StoredSet[]> {
  const groups = new Set(
    sets.flatMap(({ bilateralGroupId: id }) => (id === undefined ? [] : [id])),
  );
  return (await Promise.all([...groups].map((id) => store.getSetsInBilateralGroup(id)))).flat();
}

/**
 * The other unit's row of the same set, or `undefined` when there is not exactly one. A row since
 * moved to another lift is not one: each lift would count the pair.
 */
export function partnerOf<T extends SetHead>(set: T, rows: readonly T[]): T | undefined {
  if (set.bilateralGroupId === undefined) return undefined;
  const partners = rows.filter(
    (row) =>
      row.id !== set.id &&
      row.bilateralGroupId === set.bilateralGroupId &&
      row.exerciseId === set.exerciseId,
  );
  return partners.length === 1 ? partners[0] : undefined;
}
