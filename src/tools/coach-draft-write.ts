// Writes an accepted draft to the plan: its program, block, dates, weeks, days and lifts (VW-1300).
//
// The caller holds the transaction and passes a state whose store is that transaction's, so a fault
// anywhere leaves nothing behind.
//
// An estimate for a later week is not written. A planned row that held one would be offered to a
// unit as if it were known, so the estimate stays with the draft.

import { todayLocal } from '../analytics/training-days.js';
import { keptReason } from '../coaching/load-reasons.js';
import type {
  BlockDraft,
  BlockGoal,
  DraftDay,
  DraftLift,
  DraftWeek,
  Load,
  Reason,
  ScaledLbs,
} from '../coaching/types.js';
import { UserFacingError } from '../errors.js';
import { defaultLoadBasis } from '../exercises/load-basis.js';
import { randomUUID } from '../host/ids.js';
import { resolveCurrentBlock } from '../plan/current-block.js';
import { defaultGoalKind } from '../plan/goal-kind.js';
import { readLiftUnits } from '../plan/lift-units.js';
import type { RowWeight } from '../plan/todays-plan.js';
import type { ServerState } from '../state/server-state.js';
import type {
  PlannedWeightScale,
  StoredPlannedExercise,
  StoredTrainingBlock,
  StoredTrainingProgram,
  StoredTrainingWeek,
} from '../store/types.js';
import { datingRow } from './plan-schedule-tools.js';

class ToolError extends UserFacingError {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = 'ToolError';
  }
}

export interface AcceptedDraft {
  readonly goal: BlockGoal;
  readonly startsOn: string;
  readonly draft: BlockDraft;
  /** A light block is stored as one, so the next one does not build on its few sets. */
  readonly light?: boolean | undefined;
}

/** The program named, else the one in force, else a new one. */
export async function programFor(
  state: ServerState,
  programId: string | undefined,
): Promise<StoredTrainingProgram> {
  const { store } = state;
  if (programId !== undefined) {
    const named = await store.getTrainingProgram(programId);
    if (named === undefined || named.archivedAt !== undefined) {
      throw new ToolError('NOT_FOUND', `No active program with id "${programId}" exists.`);
    }
    return named;
  }
  const read = await resolveCurrentBlock(store, todayLocal());
  if (read.state !== 'undated_only' && read.program !== null) return read.program;
  const program = { id: randomUUID(), name: 'My plan', createdAt: new Date().toISOString() };
  await store.putTrainingProgram(program);
  return program;
}

export async function writeBlock(
  state: ServerState,
  program: StoredTrainingProgram,
  { goal, startsOn, draft, light }: AcceptedDraft,
  name: string | undefined,
): Promise<StoredTrainingBlock> {
  const { store } = state;
  const siblings = await store.getTrainingBlocksForProgram(program.id);
  const orderIndex = 1 + Math.max(-1, ...siblings.map((block) => block.orderIndex));
  const block: StoredTrainingBlock = {
    id: randomUUID(),
    programId: program.id,
    orderIndex,
    name: name ?? `Block ${orderIndex + 1}`,
    focus: light === true ? 'deload' : goal,
    weeksCount: draft.weeks.length,
  };
  const weeks = draft.weeks.map(
    ({ index, easy }): StoredTrainingWeek => ({
      id: randomUUID(),
      blockId: block.id,
      orderIndex: index - 1,
      name: `Week ${index}`,
      isDeload: easy,
    }),
  );
  const dating = await datingRow(state, block, startsOn, todayLocal());
  await store.scaffoldTrainingWeeks(block, weeks, dating);
  for (const [at, week] of draft.weeks.entries()) {
    await writeDays(state, weeks[at]!.id, week.days, { goal, why: reasonsOf(draft, week) });
  }
  return block;
}

async function writeDays(
  state: ServerState,
  weekId: string,
  days: readonly DraftDay[],
  { goal, why }: { goal: BlockGoal; why: (weekday: string, lift: DraftLift) => Reason | undefined },
): Promise<void> {
  for (const [orderIndex, { weekday, name, lifts }] of days.entries()) {
    const id = randomUUID();
    await state.store.putWorkoutTemplate({ id, weekId, dayLabel: weekday, name, orderIndex });
    for (const [at, lift] of lifts.entries()) {
      const placed = { workoutTemplateId: id, orderIndex: at, trainingIntent: goal };
      await state.store.putPlannedExercise({
        ...placed,
        ...(await rowOf(state, lift, why(weekday, lift))),
      });
    }
  }
}

/** Week 1 has a reason for each lift. The later ones follow from the block's own two. */
function reasonsOf({ reasons }: BlockDraft, { index, easy }: DraftWeek) {
  const byPath = reasons as Readonly<Record<string, Reason | undefined>>;
  return (weekday: string, { exerciseId }: DraftLift): Reason | undefined =>
    index > 1
      ? reasons[easy ? 'block/easy_week' : 'block/ramp']
      : byPath[`lift/${weekday}/${exerciseId}/load`];
}

type LiftRow = Omit<StoredPlannedExercise, 'workoutTemplateId' | 'orderIndex'>;

async function rowOf(
  state: ServerState,
  lift: DraftLift,
  why: Reason | undefined,
): Promise<LiftRow> {
  const { exerciseId, sets, repsLow, repsHigh, restSec, load } = lift;
  const goalKind = defaultGoalKind({ targetRepsLow: repsLow });
  return {
    id: randomUUID(),
    exerciseId,
    targetSets: sets,
    targetRepsLow: repsLow,
    targetRepsHigh: repsHigh,
    restSec,
    restLearning: true,
    ...(goalKind === null ? {} : { goalKind }),
    ...(lift.rir === null ? {} : { targetRir: lift.rir }),
    ...(await openingWeight(state, exerciseId, load, why)),
  };
}

/** What a row says of a load the rules gave. One to be found has no weight, and the reps to leave. */
export async function openingWeight(
  state: ServerState,
  exerciseId: string,
  load: Load,
  why: Reason | undefined,
): Promise<RowWeight> {
  const from = load.kind === 'known' ? load.from : undefined;
  return {
    ...(load.kind === 'find_it' ? { targetRir: load.topSetRir } : {}),
    ...(load.kind === 'known' ? await plannedWeightOf(state, exerciseId, load) : {}),
    ...(why === undefined ? {} : { loadReason: keptReason(why, from) }),
  };
}

/**
 * The weight as a row holds it. While no card says how two units are joined,
 * its scale stays unmarked, as on any row written here: a mark made now would pass as known later.
 * The rules and the screens give a pair of dumbbells the weight of one of them.
 */
export async function plannedWeightOf(
  state: ServerState,
  exerciseId: string,
  { lbs, scale }: ScaledLbs,
): Promise<
  Pick<StoredPlannedExercise, 'targetWeightLbs' | 'targetWeightScale' | 'targetLoadBasis'>
> {
  const isUnmarked =
    scale === 'free_weight' || (await readLiftUnits(state, exerciseId)) === 'not_stated';
  const mark: { targetWeightScale?: PlannedWeightScale } = isUnmarked
    ? {}
    : { targetWeightScale: scale };
  const exercise = scale === 'free_weight' ? state.exercises.getById(exerciseId) : undefined;
  const isPair = exercise !== undefined && defaultLoadBasis(exercise) === 'dumbbell_each';
  return { targetWeightLbs: lbs, ...mark, ...(isPair ? { targetLoadBasis: 'dumbbell_each' } : {}) };
}
