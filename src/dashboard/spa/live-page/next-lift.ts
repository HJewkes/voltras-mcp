import { activeCompletedSets, type PlannedExerciseModel, type SessionModel } from './model';

/** The planned lift the rest leads into, once every set of the lift in hand is done. */
export function nextNewLift(session: SessionModel): PlannedExerciseModel | undefined {
  const { plannedSets, plannedExercises } = session;
  if (plannedSets !== null && activeCompletedSets(session).length < plannedSets) return undefined;
  const activeIndex = plannedExercises.findIndex((e) => e.active);
  return activeIndex >= 0 ? plannedExercises[activeIndex + 1] : undefined;
}
