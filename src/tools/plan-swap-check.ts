// The swap gate (VW-622, B19): when a plan edit replaces a planned exercise mid-block, the
// response carries the outgoing lift's own top-load trend and what it argues for. Still
// progressing means finish the block, because boredom is not grounds; a flatline or a decline
// means the swap is supported. Advisory only: the edit has already been written when this runs.
//
// The trend stands in for stimulus against fatigue because nothing here measures the fatigue
// side (B18 is needs-research), so the copy names the trend and never a ratio. It also makes no
// "the new exercise will do better" claim: nothing compares the two lifts.

import { swapCheckOf, type SwapCheck, type SwapEdit } from '../coaching/swap-check.js';
import type { SessionStore, StoredPlannedExercise } from '../store/types.js';
import { readTopLoadTrend, type TopLoadTrendReader } from './plan-brief-advisories.js';

// Moved to `src/coaching/swap-check.ts` (VW-1300); re-exported here so existing importers are unaffected.
export {
  SWAP_TREND_MIN_DAYS,
  swapCheckOf,
  type SwapCheck,
  type SwapEdit,
  type SwapTrend,
} from '../coaching/swap-check.js';

type MidBlockStore = Pick<
  SessionStore,
  | 'getWorkoutTemplate'
  | 'getTrainingWeek'
  | 'getTrainingWeeksForBlock'
  | 'getWorkoutTemplatesForWeek'
  | 'getAssignmentsForTemplate'
>;

/**
 * Whether the template's block is under way: some workout in it has been trained and some has
 * not. Read from the block's own assignments rather than its dates, so an undated block counts.
 */
export async function isMidBlock(store: MidBlockStore, templateId: string): Promise<boolean> {
  const template = await store.getWorkoutTemplate(templateId);
  const week = template && (await store.getTrainingWeek(template.weekId));
  if (week === undefined) return false;
  let trained = false;
  let remaining = false;
  for (const blockWeek of await store.getTrainingWeeksForBlock(week.blockId)) {
    for (const sibling of await store.getWorkoutTemplatesForWeek(blockWeek.id)) {
      const done = (await store.getAssignmentsForTemplate(sibling.id)).length > 0;
      trained ||= done;
      remaining ||= !done;
    }
  }
  return trained && remaining;
}

/**
 * The check for a write that replaced a planned exercise mid-block, or `null` for any other
 * write. Swallows a failed read on purpose: the row is already committed, and the gate is
 * advisory, so a hiccup costs the caller its advisory and never its write.
 */
export async function swapCheckForEdit(
  state: Parameters<TopLoadTrendReader>[0] & { store: MidBlockStore },
  before: StoredPlannedExercise | undefined,
  after: StoredPlannedExercise,
): Promise<SwapCheck | null> {
  if (before === undefined || before.exerciseId === after.exerciseId) return null;
  try {
    if (!(await isMidBlock(state.store, after.workoutTemplateId))) return null;
    const edit = { outgoingExerciseId: before.exerciseId, incomingExerciseId: after.exerciseId };
    return await readSwapCheck(state, edit);
  } catch {
    return null;
  }
}

/** The swap check for one replacement, reading the outgoing lift's trend. */
export async function readSwapCheck(
  state: Parameters<TopLoadTrendReader>[0],
  edit: SwapEdit,
  readTrend: TopLoadTrendReader = readTopLoadTrend,
): Promise<SwapCheck> {
  return swapCheckOf(edit, await readTrend(state, edit.outgoingExerciseId));
}
