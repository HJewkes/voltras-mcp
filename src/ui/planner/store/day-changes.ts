// Which days the lifter moved or skipped (VW-1298), from the accepted `week_change` rows.

import { WEEK_CHANGE_CODE } from '../../../plan/dropped-days.js';
import { LOCAL_USER_ID, type SessionStore } from '../../../store/types.js';

/** What stands: a day that was brought back is in neither. */
export interface DayChanges {
  readonly skipped: ReadonlySet<string>;
  /** The label each moved day had before its first move. */
  readonly firstLabel: ReadonlyMap<string, string>;
}

export async function readDayChanges(
  store: Pick<SessionStore, 'listAdvisoryDecisions'>,
): Promise<DayChanges> {
  const rows = await store.listAdvisoryDecisions(LOCAL_USER_ID, {
    code: WEEK_CHANGE_CODE,
    userResponse: 'accepted',
  });
  const skipped = new Set<string>();
  const firstLabel = new Map<string, string>();
  // Newest first, so the oldest move still standing is written last.
  for (const { verdict, inputs } of rows) {
    const { dayId } = inputs.change as { dayId?: string };
    if (dayId === undefined || inputs.restoredAt !== undefined) continue;
    if (verdict === 'drop_day') skipped.add(dayId);
    if (verdict === 'move_day' && typeof inputs.dayLabelBefore === 'string') {
      firstLabel.set(dayId, inputs.dayLabelBefore);
    }
  }
  return { skipped, firstLabel };
}
