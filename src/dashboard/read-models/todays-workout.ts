// Today's planned workout, for the screens before a first set: each lift with its sets, reps and
// planned load, how that load compares with the last time, and the lift's own history.
//
// It reads the plan and the set log only, so it is there with no unit connected. What a tap may
// start is still `readWorkoutOffer` (`control/start-workout.ts`).
//
// The plan stores no reason for a load, so none is given: a change is a number or nothing.

import { classifyBreak, daysBetween } from '../../analytics/re-entry.js';
import { localDate } from '../../analytics/training-days.js';
import { findUnfinished } from '../../control/unfinished-workout.js';
import { log } from '../../logger.js';
import { readLiftUnits, type LiftUnits } from '../../plan/lift-units.js';
import { statedPlannedLoad } from '../../plan/planned-weight-view.js';
import type { ServerState } from '../../state/server-state.js';
import type {
  StoredPlannedExercise,
  StoredTrainingBlock,
  StoredWorkoutTemplate,
  SessionStore,
} from '../../store/types.js';
import { findNextWorkout } from '../../tools/plan-tools.js';
import { estimateSessionMinutes } from './session-pace.js';
import { buildPlannedExerciseList, type PlannedExerciseView } from './session-plan.js';
import { readLastSession, type LastSession } from './session-previous.js';
import type { SessionSummaryPreviousSet } from './session-summary-view.js';
import { composeSessionTitle } from './session-title.js';
import {
  readLiftHistory,
  readTodaysLook,
  type LiftHistory,
  type TodaysLook,
} from './todays-look.js';

export interface TodaysExercise extends PlannedExerciseView {
  /**
   * Planned load less last time's, on the scale the plan is shown in: a shared bar's total, else
   * one unit's. Absent when either is not known, or when the two are not the same scale.
   */
  changeLbs?: number;
  history: LiftHistory;
}

export interface TodaysWorkout {
  /** The same id and name as the workout offer. */
  id: string;
  name: string;
  /** The local date the plan was made on. Only on a plan with no dates that has gone unused. */
  oldPlanFrom?: string;
  exercises: TodaysExercise[];
  /** The same estimate the workout's clock runs against once it is open. */
  plannedMinutes: number | null;
  look: TodaysLook;
}

/** The open workout, one a restart cut off, else the next one. Null when nothing is planned, or the open one is unplanned. */
export async function readTodaysWorkout(
  state: ServerState,
  now = new Date(),
): Promise<TodaysWorkout | null> {
  const found = await findTodaysWorkout(state);
  if (found === null) return null;
  const { template, block, rows } = found;
  const title = { templateName: template.name, blockName: block.name, focus: block.focus };
  const oldPlanFrom = await readOldPlanDate(state.store, block, localDate(now.toISOString()));
  return {
    id: template.id,
    name: composeSessionTitle(title) ?? template.name,
    ...(oldPlanFrom === undefined ? {} : { oldPlanFrom }),
    exercises: await readExercises(state, rows, now),
    plannedMinutes: estimateSessionMinutes(rows, state.exercises),
    look: await readTodaysLook(state, template, block.programId, rows),
  };
}

interface PlannedDay {
  template: StoredWorkoutTemplate;
  block: StoredTrainingBlock;
  rows: readonly StoredPlannedExercise[];
}

async function findTodaysWorkout(state: ServerState): Promise<PlannedDay | null> {
  const open = await openSessions(state);
  if (open.length > 0) {
    // A guest's own lifts are not in this plan, nor is their history in this log.
    if (open.some(({ lifter }) => lifter !== undefined)) return null;
    return findOpenWorkout(
      state.store,
      open.map(({ id }) => id),
    );
  }
  const found = await findNextWorkout(state);
  if (!('template' in found)) return null;
  return { template: found.template, block: found.block, rows: found.plannedExercises };
}

async function openSessions(
  state: ServerState,
): Promise<{ id: string; lifter?: string | undefined }[]> {
  const live = [...state.slots.values()].flatMap(({ live: { session } }) => session ?? []);
  if (live.length > 0) return live.map(({ sessionId, lifter }) => ({ id: sessionId, lifter }));
  const unfinished = await findUnfinished(state);
  return unfinished?.canContinue === true ? unfinished.parts.map(({ session }) => session) : [];
}

/** The planned workout these sessions are linked to. */
export async function findOpenWorkout(
  store: SessionStore,
  sessionIds: readonly string[],
): Promise<PlannedDay | null> {
  const links = (await Promise.all(sessionIds.map((id) => store.getAssignmentsForSession(id))))
    .flat()
    .flatMap(({ workoutTemplateId }) => workoutTemplateId ?? []);
  const template = links[0] === undefined ? undefined : await store.getWorkoutTemplate(links[0]);
  const week = template && (await store.getTrainingWeek(template.weekId));
  const block = week && (await store.getTrainingBlock(week.blockId));
  if (template === undefined || block === undefined) return null;
  return { template, block, rows: await store.getPlannedExercisesForTemplate(template.id) };
}

async function readExercises(
  state: ServerState,
  rows: readonly StoredPlannedExercise[],
  now: Date,
): Promise<TodaysExercise[]> {
  const units = await Promise.all(
    rows.map(async (row) => [row.exerciseId, await readLiftUnits(state, row.exerciseId)] as const),
  );
  const liftUnits = new Map(units);
  const views = buildPlannedExerciseList(rows, '', state.exercises, liftUnits);
  const ordered = [...rows].sort((a, b) => a.orderIndex - b.orderIndex);
  return Promise.all(
    views.map(async (view, index): Promise<TodaysExercise> => {
      const row = ordered[index]!;
      const lift = liftUnits.get(row.exerciseId)!;
      const last = await readLast(state.store, row.exerciseId, now);
      const change = last?.previous && loadChange(row, lift, last.previous.sets);
      return {
        ...view,
        ...(change == null ? {} : { changeLbs: change }),
        history: await readLiftHistory(state, row.exerciseId, lift, last?.rows ?? []),
      };
    }),
  );
}

/** A lift whose history cannot be read shows none; the list itself still shows. */
async function readLast(
  store: SessionStore,
  exerciseId: string,
  now: Date,
): Promise<LastSession | null> {
  try {
    return await readLastSession(store, exerciseId, now.toISOString());
  } catch (err) {
    log.warn("today's workout: the last session of a lift could not be read", err);
    return null;
  }
}

export function loadChange(
  row: StoredPlannedExercise,
  lift: LiftUnits,
  last: readonly SessionSummaryPreviousSet[],
): number | undefined {
  const planned = statedPlannedLoad(row, lift);
  if (planned === undefined || !isSameSetup(last, lift, planned.totalLbs !== undefined)) {
    return undefined;
  }
  const lastLbs = topLoad(last);
  return lastLbs === undefined ? undefined : (planned.totalLbs ?? planned.perUnitLbs) - lastLbs;
}

/** 80 on one unit and 40 on each of two are the same work, and must never read as "down 40". */
function isSameSetup(
  last: readonly SessionSummaryPreviousSet[],
  lift: LiftUnits,
  isTotal: boolean,
): boolean {
  if (last.some(({ isBarTotal }) => isBarTotal !== isTotal)) return false;
  const sides = new Set(last.flatMap(({ side }) => (side === null ? [] : [side]))).size;
  if (lift === 'separate') return sides === 2;
  return lift !== 'one_unit' || sides < 2;
}

/** The heaviest working load. Unknown when a set has none, or when the two sides differ. */
function topLoad(sets: readonly SessionSummaryPreviousSet[]): number | undefined {
  const tops = new Map<string | null, number>();
  for (const { side, weightLbs } of sets) {
    if (weightLbs === null) return undefined;
    tops.set(side, Math.max(weightLbs, tops.get(side) ?? weightLbs));
  }
  const [top, ...others] = new Set(tops.values());
  return others.length === 0 ? top : undefined;
}

/**
 * A plan with no dates never ends by itself, so it can be offered months later. It counts as old
 * once nothing in it was made or trained within the break rule's first band.
 */
async function readOldPlanDate(
  store: SessionStore,
  block: { id: string; programId: string },
  today: string,
): Promise<string | undefined> {
  // A dated block is only ever offered inside its own dates.
  if ((await store.getLiveBlockSchedule(block.id))?.startsOn !== undefined) return undefined;
  const program = await store.getTrainingProgram(block.programId);
  if (program === undefined) return undefined;
  const isRecent = (at: string): boolean =>
    classifyBreak(daysBetween(localDate(at), today)) === 'none';
  if (isRecent(program.createdAt)) return undefined;
  for (const { id: blockId } of await store.getTrainingBlocksForProgram(program.id)) {
    for (const week of await store.getTrainingWeeksForBlock(blockId)) {
      for (const template of await store.getWorkoutTemplatesForWeek(week.id)) {
        const links = await store.getAssignmentsForTemplate(template.id);
        if (links.some(({ assignedAt }) => isRecent(assignedAt))) return undefined;
      }
    }
  }
  return localDate(program.createdAt);
}
