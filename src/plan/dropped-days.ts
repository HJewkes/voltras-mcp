// The planned days the lifter agreed to leave out (VW-1300).
//
// Dropping a day keeps its rows, so the plan still says what was planned and a dropped day still
// counts as one not trained. The accepted answer is the record that it is no longer to be done.

import { LOCAL_USER_ID, type SessionStore } from '../store/types.js';

/** The `advisory_decisions.code` of an answered change to a week. */
export const WEEK_CHANGE_CODE = 'week_change';

export async function droppedDayIds(
  store: Pick<SessionStore, 'listAdvisoryDecisions'>,
): Promise<ReadonlySet<string>> {
  const accepted = await store.listAdvisoryDecisions(LOCAL_USER_ID, {
    code: WEEK_CHANGE_CODE,
    userResponse: 'accepted',
  });
  return new Set(
    accepted.flatMap(({ verdict, inputs }) => {
      const { dayId } = (inputs.change ?? {}) as { dayId?: unknown };
      const isDropped = verdict === 'drop_day' && inputs.restoredAt === undefined;
      return isDropped && typeof dayId === 'string' ? [dayId] : [];
    }),
  );
}
