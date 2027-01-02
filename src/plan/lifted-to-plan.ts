// What was lifted becomes the weight of the workouts ahead (VW-1298): a plan made with no history has
// no weights, so the one the lifter found by hand is written where the plan has none that fits.
//
// A weight the plan has keeps its place. Only an empty row, one that counts for another setup of the
// lift, or one this rule wrote after an earlier workout is filled. An easy week stays as it is: its
// load is a share of a hard one, which is the coach's to work out.

import { localDate } from '../analytics/training-days.js';
import { keptReason, loadReason } from '../coaching/load-reasons.js';
import { countedReps, isLoggedSet } from '../store/rep-count.js';
import {
  type PlannedWeightScale,
  type SessionStore,
  type StoredPlannedExercise,
  type StoredSet,
} from '../store/types.js';
import { readTodaysRows } from './todays-plan.js';

interface Lifted {
  exerciseId: string;
  lbs: number;
  scale: PlannedWeightScale;
  on: string;
}

/** Run once a session is stored. With two units each has a session, and both say the same. */
export async function carryLiftedWeights(
  { store }: { store: SessionStore },
  sessionId: string,
): Promise<void> {
  await store.transaction(async (tx) => {
    const [link] = await tx.getAssignmentsForSession(sessionId);
    const workoutId = link?.workoutTemplateId;
    if (workoutId === undefined) return;
    const rows = await readTodaysRows(tx, workoutId);
    const lifted = liftedIn(await tx.getSetsForSession(sessionId), rows);
    if (lifted.length > 0) await fillAhead(tx, workoutId, lifted);
  });
}

function liftedIn(sets: readonly StoredSet[], rows: readonly StoredPlannedExercise[]): Lifted[] {
  const worked = sets.filter(isWorkOnUnits);
  return [...new Set(worked.map(({ exerciseId }) => exerciseId!))].map((exerciseId) => {
    const own = worked.filter((set) => set.exerciseId === exerciseId);
    const least = rows.find((row) => row.exerciseId === exerciseId)?.targetRepsLow ?? 1;
    const { weightLbs, coupling, startedAt } = bestOf(own, least);
    const isBar = coupling === 'rigid';
    return {
      ...{ exerciseId, on: localDate(startedAt) },
      ...{ lbs: weightLbs! * (isBar ? 2 : 1), scale: isBar ? 'bar_total' : 'each_unit' },
    };
  });
}

function isWorkOnUnits(set: StoredSet): boolean {
  // A bar's set with no other half does not say what was on the bar.
  const isHalfOfBar = set.coupling === 'rigid' && set.bilateralGroupId === undefined;
  return (
    // A guest's set has the owner's user id too.
    set.lifter === undefined &&
    set.exerciseId !== undefined &&
    (set.weightLbs ?? 0) > 0 &&
    countedReps(set) > 0 &&
    (set.setPurpose ?? 'working') === 'working' &&
    !set.partial &&
    !isLoggedSet(set) &&
    !isHalfOfBar
  );
}

/** The heaviest set that reached the planned reps, or the last one when none did. */
function bestOf(sets: readonly StoredSet[], least: number): StoredSet {
  const inOrder = [...sets].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  const reached = inOrder.filter((set) => countedReps(set) >= least);
  return reached.reduce(
    (best, set) => (set.weightLbs! >= best.weightLbs! ? set : best),
    reached[0] ?? inOrder.at(-1)!,
  );
}

async function fillAhead(
  store: SessionStore,
  workoutId: string,
  lifted: readonly Lifted[],
): Promise<void> {
  const { ahead, began } = await readBlock(store, workoutId);
  for (const workout of ahead) {
    for (const row of await store.getPlannedExercisesForTemplate(workout)) {
      const own = lifted.find(({ exerciseId }) => exerciseId === row.exerciseId);
      if (own === undefined || !isOpen(row, own, began)) continue;
      await store.putPlannedExercise(withLifted(row, own));
    }
  }
}

/** The workouts still to do in hard weeks of this workout's block, and the day the block began. */
async function readBlock(
  store: SessionStore,
  workoutId: string,
): Promise<{ ahead: string[]; began: string }> {
  const weekId = (await store.getWorkoutTemplate(workoutId))?.weekId;
  const blockId = weekId && (await store.getTrainingWeek(weekId))?.blockId;
  const ahead: string[] = [];
  const days: string[] = [];
  for (const week of blockId ? await store.getTrainingWeeksForBlock(blockId) : []) {
    for (const { id } of await store.getWorkoutTemplatesForWeek(week.id)) {
      const links = await store.getAssignmentsForTemplate(id);
      days.push(...links.map(({ assignedAt }) => localDate(assignedAt)));
      if (!week.isDeload && links.length === 0) ahead.push(id);
    }
  }
  return { ahead, began: days.sort()[0] ?? '' };
}

/** A weight nobody can read the scale of is left: it may be a trainer's own. */
function isOpen(row: StoredPlannedExercise, { scale }: Lifted, began: string): boolean {
  if (row.targetWeightLbs === undefined) return true;
  if (row.targetWeightScale !== undefined && row.targetWeightScale !== scale) return true;
  const { code, from } = row.loadReason ?? {};
  // The load a block opens at has the same code, and comes from sets before the block.
  return code === 'load_last_working_sets' && from !== undefined && from.on >= began;
}

function withLifted(row: StoredPlannedExercise, lifted: Lifted): StoredPlannedExercise {
  const { targetLoadBasis: _forDumbbells, ...rest } = row;
  const { lbs, scale, on } = lifted;
  const from = { rule: 'last_working_sets', on, liftedLbs: lbs } as const;
  return {
    ...rest,
    ...{ targetWeightLbs: lbs, targetWeightScale: scale },
    loadReason: keptReason(loadReason('load_last_working_sets'), from),
  };
}
