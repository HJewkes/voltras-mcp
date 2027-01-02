// The planned exercise a session is training for one exercise, shared by
// `timer.start`, `set.end`'s load-drift check and the dashboard snapshot.

import { readTodaysRow, readTodaysRows } from '../plan/todays-plan.js';
import type { SessionStore, StoredPlannedExercise } from './types.js';

const READS = [
  'getAssignmentsForSession',
  'getPlannedExercisesForTemplate',
  'getPlannedExercise',
  'getAssignmentsForTemplate',
  'listAdvisoryDecisions',
] as const;

/** The store reads the lookup needs; the sqlite store and the dashboard slice both satisfy it. */
export type PlannedExerciseReader = Pick<SessionStore, (typeof READS)[number]>;

/**
 * Whether a store slice carries every read. One that cannot say what the lifter changed today must
 * not give the plan as it was before the change.
 */
export const isPlannedExerciseReader = (
  store: Partial<PlannedExerciseReader>,
): store is PlannedExerciseReader => READS.every((read) => typeof store[read] === 'function');

/**
 * The planned exercise (if any) carrying `exerciseId`, resolved through either
 * assignment shape: a whole template, or a single planned exercise. As changed for the day.
 */
export async function findPlannedExerciseForSession(
  store: PlannedExerciseReader,
  sessionId: string,
  exerciseId: string,
): Promise<StoredPlannedExercise | undefined> {
  for (const assignment of await store.getAssignmentsForSession(sessionId)) {
    if (assignment.workoutTemplateId !== undefined) {
      const planned = await readTodaysRows(store, assignment.workoutTemplateId);
      const match = planned.find((p) => p.exerciseId === exerciseId);
      if (match !== undefined) return match;
    } else if (assignment.plannedExerciseId !== undefined) {
      const one = await readTodaysRow(store, assignment.plannedExerciseId);
      if (one?.exerciseId === exerciseId) return one;
    }
  }
  return undefined;
}
