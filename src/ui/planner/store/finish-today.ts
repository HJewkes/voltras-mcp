// When a workout done by hand is done (VW-1298): every planned set of it was done today, or the
// lifter said it is finished. Until then it stays open, however long nothing is logged.
//
// Done means what it means for a workout on the units: a session is linked to it. Here that is the
// day's own session, the one that holds the sets logged by hand.

import { randomUUID } from '../../../host/ids.js';
import { withDayEdits, type DayEdits } from '../../../plan/todays-plan.js';
import type { SetHead, StoredSession } from '../../../store/types.js';
import { todayRange } from '../../../tools/set-log-tools.js';
import { effortsFor } from './lift-days.js';
import type { StoredDay } from './plan.js';
import type { Reads } from './reads.js';

const daySession = ({ store, nowIso }: Reads): Promise<StoredSession | undefined> =>
  store.findLoggedDaySession(todayRange(nowIso, undefined));

/** Whether any set of this workout was logged by hand today. */
export async function isBegunByHand(
  reads: Reads,
  day: StoredDay,
  edits: DayEdits,
): Promise<boolean> {
  const session = await daySession(reads);
  if (session === undefined) return false;
  const lifts = new Set(withDayEdits(day.rows, edits).map(({ exerciseId }) => exerciseId));
  const sets = await reads.store.getSetsForSession(session.id);
  return sets.some(({ exerciseId = '' }) => lifts.has(exerciseId));
}

/**
 * Link the day's session to the workout, or take the link back once a planned set is open again.
 * `wasDone`: every set was done before this answer. Where one was not, somebody else made the link.
 */
export async function settleDay(
  reads: Reads,
  day: StoredDay,
  { edits, wasDone }: { edits: DayEdits; wasDone: boolean },
): Promise<void> {
  const { store, nowIso } = reads;
  const session = await daySession(reads);
  // With its last set gone the session went too, and its link with it.
  if (session === undefined) return;
  const workoutTemplateId = day.template.id;
  if (edits.isFinished || (await isEverySetDone(reads, day, edits))) {
    const link = { id: randomUUID(), sessionId: session.id, workoutTemplateId };
    await store.putProgramAssignmentIfAbsent({ ...link, assignedAt: nowIso });
    return;
  }
  if (!wasDone) return;
  for (const link of await store.getAssignmentsForSession(session.id)) {
    if (link.workoutTemplateId === workoutTemplateId) await store.deleteProgramAssignment(link.id);
  }
}

/** Sets done on the units count too: a workout can have lifts of both kinds. */
export async function isEverySetDone(
  reads: Reads,
  day: StoredDay,
  edits: DayEdits,
): Promise<boolean> {
  const today = await reads.setsBetween(reads.today, reads.today);
  const planned = new Map<string, number>();
  for (const { exerciseId, targetSets } of withDayEdits(day.rows, edits)) {
    planned.set(exerciseId, (planned.get(exerciseId) ?? 0) + targetSets);
  }
  for (const [exerciseId, sets] of planned) {
    const own = today.filter((set: SetHead) => set.exerciseId === exerciseId);
    if ((await effortsFor(reads, exerciseId, own)).length < sets) return false;
  }
  return planned.size > 0;
}
