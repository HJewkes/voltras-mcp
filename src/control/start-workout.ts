// "Start workout" from a dashboard screen (VW-1143): open a session on each connected unit, then
// link each one to the plan. All or nothing, except when the plan holds only some of the links.

import { z } from 'zod';

import { readStaleLiveSession } from '../state/idle-session-close.js';
import type { LiveState } from '../state/live-state.js';
import type { ServerState, SlotState } from '../state/server-state.js';
import { noteStartLink } from '../state/start-links.js';
import type { StoredProgramAssignment } from '../store/types.js';
import { deviceRowsOnly } from '../tools/plan-free-weight.js';
import { nextWorkout } from '../tools/plan-tools.js';
import { refuseUnclearedReturn, startingKind } from '../tools/return-hold.js';
import { controlCommand, type CommandResult, type ControlCommand } from './run-command.js';
import {
  checkThen,
  endSessions,
  Refusal,
  report,
  succeeded,
  type WorkoutDeps,
} from './workout-sessions.js';

export function startWorkoutCommand(deps: WorkoutDeps): ControlCommand {
  return controlCommand({
    name: 'control.start_workout',
    path: '/api/control/start-workout',
    level: 'workout',
    input: { workoutId: z.string().min(1) },
    run: ({ workoutId }) =>
      checkThen(planStart(deps.state, workoutId), (plan) => startWorkout(deps, plan)),
  });
}

interface StartPlan {
  workoutId: string;
  exerciseId: string;
  slots: SlotState[];
}

async function planStart(state: ServerState, workoutId: string): Promise<StartPlan> {
  const now = new Date();
  const all = [...state.slots.values()];
  const slots = all.filter(({ client }) => client.isConnected);
  if (slots.length === 0) throw new Refusal('no_unit', 'No unit is connected.');
  const isBusy = ({ live, slotId }: SlotState): boolean =>
    live.session !== undefined && readStaleLiveSession(state, slotId, now) === undefined;
  if (all.some(isBusy)) throw new Refusal('session_open', 'A session is already open.');
  await refuseUnclearedReturn(state, startingKind(state, undefined), undefined);
  return { workoutId, exerciseId: await firstCableLift(state, workoutId), slots };
}

/** The lift the sessions open on. The server's own offer decides, never the id alone. */
async function firstCableLift(state: ServerState, workoutId: string): Promise<string> {
  const offered = await nextWorkout(state, {});
  if (!('template' in offered) || offered.template.id !== workoutId) {
    throw new Refusal('workout_changed', "This is not today's workout. Read the plan again.");
  }
  const lift = deviceRowsOnly(state, offered.plannedExercises)[0]?.exerciseId;
  if (lift === undefined || state.exercises.getById(lift) === undefined) {
    throw new Refusal('no_cable_lift', 'This workout has no lift the units can record.');
  }
  return lift;
}

async function startWorkout(deps: WorkoutDeps, plan: StartPlan): Promise<CommandResult> {
  const { workoutId, exerciseId, slots } = plan;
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
  if (unlinked.length === 0) return { outcome: 'ok', result };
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
