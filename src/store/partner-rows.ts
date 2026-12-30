// The other unit's rows of a set two units did together (VW-1176). Each unit logs its own
// session, so one session's rows can hold half of a pair.

import { LOCAL_USER_ID, type SessionStore, type StoredSet } from './types.js';

/** Partner sets start together; the group id decides, and this only bounds the read. */
const PARTNER_WINDOW_MS = 60 * 60 * 1000;

/** The lift's rows from about the time of `sets`, on either unit and of any session kind. */
export async function readRowsAround(
  store: Pick<SessionStore, 'getSetsForExercise'>,
  exerciseId: string,
  sets: readonly StoredSet[],
): Promise<StoredSet[]> {
  const [first] = sets;
  if (first === undefined) return [];
  const starts = sets.map((set) => Date.parse(set.startedAt));
  return store.getSetsForExercise({
    userId: LOCAL_USER_ID,
    exerciseId,
    kind: 'any',
    from: new Date(Math.min(...starts) - PARTNER_WINDOW_MS).toISOString(),
    to: new Date(Math.max(...starts) + PARTNER_WINDOW_MS).toISOString(),
    ...(first.lifter === undefined ? {} : { lifter: first.lifter }),
  });
}

/** The other unit's row of the same set, or `undefined` when there is not exactly one. */
export function partnerOf(set: StoredSet, rows: readonly StoredSet[]): StoredSet | undefined {
  if (set.bilateralGroupId === undefined) return undefined;
  const partners = rows.filter(
    (row) => row.id !== set.id && row.bilateralGroupId === set.bilateralGroupId,
  );
  return partners.length === 1 ? partners[0] : undefined;
}
