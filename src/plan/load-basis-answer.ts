// The lifter's answer to what an old dumbbell weight counts: one of the two, or the pair (VW-1298).
// It is theirs to give, so a row that already says is never changed here, and nothing is guessed.

import type { SessionStore, StoredPlannedExercise, TargetLoadBasis } from '../store/types.js';
import { readLiftUnits, type LiftUnitsSource } from './lift-units.js';

export interface BasisAnswer {
  readonly rowIds: readonly string[];
  readonly basis: TargetLoadBasis;
}

type RowStore = Pick<SessionStore, 'patchPlannedExercise' | 'getPlannedExercise'>;

/** Whether the row has a weight that may be one dumbbell's or the pair's, for a two-dumbbell lift. */
export const isUnsaid = (
  row: Pick<StoredPlannedExercise, 'targetWeightLbs' | 'targetLoadBasis'>,
): boolean => row.targetWeightLbs !== undefined && row.targetLoadBasis === undefined;

/** Answers each row that still asks. Returns how many did. Run it inside a transaction. */
export async function sayBasis(
  store: RowStore,
  units: LiftUnitsSource,
  { rowIds, basis }: BasisAnswer,
): Promise<number> {
  let said = 0;
  for (const id of rowIds) {
    const row = await store.getPlannedExercise(id);
    if (row === undefined || !isUnsaid(row)) continue;
    if ((await readLiftUnits(units, row.exerciseId)) !== 'two_dumbbells') continue;
    await store.patchPlannedExercise(id, (live) => ({ ...live, targetLoadBasis: basis }));
    said += 1;
  }
  return said;
}

/** Takes that answer back, on the rows that still hold it. Returns how many did. */
export async function unsayBasis(store: RowStore, { rowIds, basis }: BasisAnswer): Promise<number> {
  let taken = 0;
  for (const id of rowIds) {
    const row = await store.getPlannedExercise(id);
    if (row?.targetLoadBasis !== basis) continue;
    await store.patchPlannedExercise(id, ({ targetLoadBasis: _said, ...live }) => live);
    taken += 1;
  }
  return taken;
}

type PlanStore = Pick<
  SessionStore,
  | 'getTrainingBlocksForProgram'
  | 'getTrainingWeeksForBlock'
  | 'getWorkoutTemplatesForWeek'
  | 'getPlannedExercisesForTemplate'
>;

/** Every row of `exerciseIds` in the program that still asks, by lift. */
export async function unsaidRows(
  store: PlanStore,
  programId: string,
  exerciseIds: ReadonlySet<string>,
): Promise<Record<string, string[]>> {
  const found: Record<string, string[]> = {};
  for (const block of await store.getTrainingBlocksForProgram(programId)) {
    for (const week of await store.getTrainingWeeksForBlock(block.id)) {
      for (const day of await store.getWorkoutTemplatesForWeek(week.id)) {
        for (const row of await store.getPlannedExercisesForTemplate(day.id)) {
          if (!exerciseIds.has(row.exerciseId) || !isUnsaid(row)) continue;
          (found[row.exerciseId] ??= []).push(row.id);
        }
      }
    }
  }
  return found;
}
