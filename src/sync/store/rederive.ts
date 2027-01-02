// Works out again, after a pull, what this device derives from an exercise's sets (VW-1304): its
// setups, failure verdicts and baselines. None of it syncs.
//
// Every step reads the exercise's whole history, so the order in which workouts arrived does not
// matter. The next load is not here because it is never stored.

import { inferExerciseSetups } from '../../store/exercise-setups.js';
import { type SqliteSessionStore } from '../../store/sqlite-store.js';
import { LOCAL_USER_ID } from '../../store/types.js';

/**
 * For `WorkoutSyncStoreOptions.rederive`. Running it twice gives what running it once does. One
 * exercise that fails does not hold up the others, and then the whole call fails.
 */
export async function rederive(
  store: SqliteSessionStore,
  exerciseIds: readonly string[],
): Promise<void> {
  const failures: unknown[] = [];
  for (const exerciseId of exerciseIds) {
    try {
      // One transaction each, so that no set closes half-way through an exercise.
      await store.transaction((tx) => rederiveExercise(tx as SqliteSessionStore, exerciseId));
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0) {
    throw new AggregateError(failures, `${failures.length} exercise(s) were not worked out again`);
  }
}

async function rederiveExercise(store: SqliteSessionStore, exerciseId: string): Promise<void> {
  const key = { userId: LOCAL_USER_ID, exerciseId };
  // The order of a set's close: a verdict carries its set's setup, and a baseline counts verdicts.
  await inferExerciseSetups(store, key);
  await store.unstampUngroupedSets(key.userId, exerciseId);
  await store.rejudgeExercise(key.userId, exerciseId);
  for (const baseline of await store.baselineKeysOf(key.userId, exerciseId)) {
    await store.recalcBaseline(baseline);
  }
  // Fitted only when asked for, as training does; one that is there must not go out of date.
  if ((await store.getRirVelocityModel(key.userId, exerciseId)) !== undefined) {
    await store.refitRirVelocityModel(key.userId, exerciseId);
  }
}
