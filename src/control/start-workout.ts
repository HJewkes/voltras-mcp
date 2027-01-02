// "Start workout" from a dashboard screen (VW-1143): open a session on each connected unit, then
// link each one to the plan. All or nothing, except when the plan holds only some of the links.

import { z } from 'zod';

import { composeSessionTitle } from '../dashboard/read-models/session-title.js';
import { UserFacingError } from '../errors.js';
import { log } from '../logger.js';
import { readStaleLiveSession } from '../state/idle-session-close.js';
import type { LiveState } from '../state/live-state.js';
import type { ServerState, SlotState } from '../state/server-state.js';
import { noteStartLink } from '../state/start-links.js';
import type { StoredPlannedExercise, StoredProgramAssignment } from '../store/types.js';
import { deviceRowsOnly } from '../tools/plan-free-weight.js';
import { findNextWorkout } from '../tools/plan-tools.js';
import { refuseUnclearedReturn, startingKind } from '../tools/return-hold.js';
import { barRefusal, needsMissingUnit } from './bar-on-one-unit.js';
import { controlCommand, type CommandResult, type ControlCommand } from './run-command.js';
import { noteSkipped } from './skip-exercise.js';
import { findUnfinished } from './unfinished-workout.js';
import {
  checkThen,
  endSessions,
  Refusal,
  report,
  succeeded,
  type WorkoutDeps,
} from './workout-sessions.js';

export function startWorkoutCommand(): ControlCommand {
  return controlCommand({
    name: 'control.start_workout',
    path: '/api/control/start-workout',
    level: 'workout',
    input: { workoutId: z.string().min(1), skipExerciseIds: z.array(z.string().min(1)).optional() },
    run: ({ workoutId, skipExerciseIds }, units) =>
      checkThen(planStart(units.state, workoutId, skipExerciseIds), (plan) =>
        startWorkout(units, plan),
      ),
  });
}

/** The workout a "Start workout" tap would open, as the snapshot shows it. */
export interface WorkoutOffer {
  id: string;
  /** As the session is titled once it is open. */
  name: string;
  exercises: number;
  sets: number;
}

/**
 * Null when there is nothing to start. A return that is not cleared does not hide the offer: only
 * the tap reads it, and its refusal says what to do.
 */
export async function readWorkoutOffer(state: ServerState): Promise<WorkoutOffer | null> {
  try {
    freeUnits(state);
    await refuseUnfinished(state);
    const { id, name, rows } = await offeredWorkout(state);
    const sets = rows.reduce((sum, { targetSets }) => sum + targetSets, 0);
    return { id, name, exercises: rows.length, sets };
  } catch (err) {
    if (!(err instanceof UserFacingError)) {
      log.warn('snapshot: the workout to start could not be read', err);
    }
    return null;
  }
}

interface StartPlan {
  workoutId: string;
  exerciseId: string;
  slots: SlotState[];
  /** The lifts before `exerciseId` that the lifter skipped. */
  skipped: string[];
}

async function planStart(
  state: ServerState,
  workoutId: string,
  toSkip: readonly string[] = [],
): Promise<StartPlan> {
  const slots = freeUnits(state);
  await refuseUnfinished(state);
  await refuseUnclearedReturn(state, startingKind(state, undefined), undefined);
  const { rows } = await offeredWorkout(state, workoutId);
  return { workoutId, slots, ...(await firstLift(state, rows, toSkip)) };
}

/**
 * The first lift the connected units can do. One that needs a unit the lifter went on without is
 * passed over only when the tap named it, and any other id in `toSkip` changes nothing (VW-1301).
 */
async function firstLift(
  state: ServerState,
  rows: readonly StoredPlannedExercise[],
  toSkip: readonly string[],
): Promise<Pick<StartPlan, 'exerciseId' | 'skipped'>> {
  const skipped: string[] = [];
  for (const id of new Set(deviceRowsOnly(state, rows).map(({ exerciseId }) => exerciseId))) {
    const lift = state.exercises.getById(id);
    if (lift === undefined) throw noCableLift();
    if (!(await needsMissingUnit(state, id))) return { exerciseId: id, skipped };
    if (!toSkip.includes(id)) throw barRefusal({ id, name: lift.name });
    skipped.push(id);
  }
  throw new Refusal('nothing_left', 'Every cable exercise in this workout needs both units.');
}

/** A workout that can go on has its own offer, and the next one must not take its place. */
async function refuseUnfinished(state: ServerState): Promise<void> {
  if ((await findUnfinished(state))?.canContinue !== true) return;
  throw new Refusal('workout_unfinished', 'A workout is not finished. Continue it or end it.');
}

/** The connected units. Throws when there is none, or when a workout is already open. */
function freeUnits(state: ServerState): SlotState[] {
  const now = new Date();
  const all = [...state.slots.values()];
  const slots = all.filter(({ client }) => client.isConnected);
  if (slots.length === 0) throw new Refusal('no_unit', 'No unit is connected.');
  const isBusy = ({ live, slotId }: SlotState): boolean =>
    live.session !== undefined && readStaleLiveSession(state, slotId, now) === undefined;
  if (all.some(isBusy)) throw new Refusal('session_open', 'A session is already open.');
  return slots;
}

/**
 * The next workout in the plan, and the lift the sessions would open on. The server's own answer
 * decides, never `shownId` alone.
 */
async function offeredWorkout(
  state: ServerState,
  shownId?: string,
): Promise<{ id: string; name: string; rows: StoredPlannedExercise[]; lift: string }> {
  const offered = await findNextWorkout(state);
  const isShown = 'template' in offered && offered.template.id === (shownId ?? offered.template.id);
  if (!isShown) {
    throw new Refusal('workout_changed', "This is not today's workout. Read the plan again.");
  }
  const lift = deviceRowsOnly(state, offered.plannedExercises)[0]?.exerciseId;
  if (lift === undefined || state.exercises.getById(lift) === undefined) {
    throw noCableLift();
  }
  const { block, template } = offered;
  const title = { templateName: template.name, blockName: block.name, focus: block.focus };
  const name = composeSessionTitle(title) ?? template.name;
  return { id: template.id, name, rows: offered.plannedExercises, lift };
}

const noCableLift = (): Refusal =>
  new Refusal('no_cable_lift', 'This workout has no lift the units can record.');

async function startWorkout(deps: WorkoutDeps, plan: StartPlan): Promise<CommandResult> {
  const { workoutId, exerciseId, slots, skipped } = plan;
  // An idle session nobody ended may still be here. `session.start` replaces it.
  const earlier = new Set(slots.map(({ live }) => live.session?.sessionId));
  for (const { slotId } of slots) {
    const started = await deps.handlers['session.start']({ slot: slotId, exerciseId });
    if (!succeeded('session.start', slotId, started)) return undoStart(deps, plan, earlier);
  }
  const unlinked: string[] = [];
  for (const { slotId, live } of slots) {
    const link = { sessionId: live.session?.sessionId, workoutTemplateId: workoutId };
    const linked = await deps.handlers['plan.attach_to_session'](link);
    if (succeeded('plan.attach_to_session', slotId, linked)) noteLink(deps.state, live, linked);
    else unlinked.push(slotId);
  }
  if (unlinked.length === slots.length) return undoStart(deps, plan, earlier);
  const result = report(workoutId, slots);
  const isNoted = skipped.length === 0 || (await noteSkipped(deps.state, slots, skipped));
  if (unlinked.length === 0 && isNoted) return { outcome: 'ok', result };
  if (unlinked.length === 0) {
    const message = 'The workout started, but the skipped exercise could not be marked.';
    return { outcome: 'failed', error: 'skip_not_saved', message, result };
  }
  const message = `The workout started, but ${unlinked.join(' and ')} is not linked to the plan. End workout links it.`;
  return { outcome: 'failed', error: 'link_failed', message, result };
}

/** Remember the link, so that "End workout" can take it back if nothing is recorded (VW-1174). */
function noteLink(state: ServerState, { session }: LiveState, linked: CommandResult): void {
  if (session === undefined || linked.outcome !== 'ok') return;
  const { assignment } = linked.result as { assignment: StoredProgramAssignment };
  const { id: assignmentId, workoutTemplateId } = assignment;
  if (workoutTemplateId === undefined) return;
  const { sessionId, startedAt } = session;
  noteStartLink(state, { assignmentId, sessionId, workoutTemplateId, startedAt });
}

/**
 * End the sessions this start opened. Nothing is linked to the plan yet, so the workout is then
 * offered again. An `earlier` session is left for the idle close, which dates its end correctly.
 */
async function undoStart(
  deps: WorkoutDeps,
  { workoutId, slots }: StartPlan,
  earlier: ReadonlySet<string | undefined>,
): Promise<CommandResult> {
  const opened = slots.filter(({ live }) => !earlier.has(live.session?.sessionId));
  const left = await endSessions(deps, opened);
  const result = report(workoutId, slots);
  if (left.length === 0) {
    const message = 'The workout did not start. Every session it opened has ended.';
    return { outcome: 'failed', error: 'start_failed', message, result };
  }
  const message = `The workout did not start, but a session is still open on ${left.join(' and ')}. Use End workout.`;
  return { outcome: 'failed', error: 'start_not_undone', message, result };
}
