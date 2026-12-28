// The session check-in as the summary page shows it (VW-1131).
//
// `session.checkin` only ever adds rows, so a correction is a later row for the same question.
// This read keeps the latest answer per question. It applies the write's own two rules, so the
// page never asks for an answer the write would drop: a guest's session takes no check-in, and
// the week-one questions wait for a training day before today.

import { hasTrainedBefore, type TrainingDayStore } from '../../analytics/training-days.js';
import type { SessionStore } from '../../store/types.js';
import type { SessionCheckinView } from './session-summary-view.js';

export type SessionCheckinStore = TrainingDayStore &
  Pick<SessionStore, 'getSession' | 'getSelfReportsForSession'>;

const NOTES_CODE = 'notes';

export async function readSessionCheckin(
  store: SessionCheckinStore,
  sessionId: string,
  now: Date,
): Promise<SessionCheckinView | undefined> {
  const session = await store.getSession(sessionId);
  if (session?.endedAt === undefined || session.lifter !== undefined) return undefined;

  const latest = new Map<string, string>();
  for (const row of await store.getSelfReportsForSession(sessionId, 'checkin')) {
    if (row.questionCode !== undefined) latest.set(row.questionCode, row.valueText ?? '');
  }
  const notes = latest.get(NOTES_CODE) ?? null;
  latest.delete(NOTES_CODE);
  return {
    answers: Object.fromEntries(latest),
    notes,
    gatedOpen: await hasTrainedBefore(store, now.toISOString()),
  };
}
