// "End workout" from a dashboard screen (VW-1143): mark it done, then end each session.

import { readStaleLiveSession } from '../state/idle-session-close.js';
import { mayAnyUnitBeLoaded, type ServerState, type SlotState } from '../state/server-state.js';
import { controlCommand, type CommandResult, type ControlCommand } from './run-command.js';
import {
  checkThen,
  endSessions,
  Refusal,
  report,
  succeeded,
  type WorkoutDeps,
} from './workout-sessions.js';

export function endWorkoutCommand(deps: WorkoutDeps): ControlCommand {
  return controlCommand({
    name: 'control.end_workout',
    path: '/api/control/end-workout',
    level: 'workout',
    input: {},
    run: () => checkThen(planEnd(deps.state), (plan) => endWorkout(deps, plan)),
  });
}

interface EndPlan {
  workoutId: string | null;
  slots: SlotState[];
  /** The sessions to mark done, each with its workout. */
  links: { slotId: string; sessionId: string; workoutTemplateId: string }[];
}

async function planEnd(state: ServerState): Promise<EndPlan> {
  const slots = [...state.slots.values()].filter(({ live }) => live.session !== undefined);
  if (slots.length === 0) throw new Refusal('no_session', 'No session is open.');
  // One idle for hours is not part of this workout: it is ended, but neither links nor is linked.
  const now = new Date();
  const current = slots.filter(({ slotId }) => !readStaleLiveSession(state, slotId, now));
  const open = await Promise.all(
    current.map(async ({ slotId, live }) => {
      const { sessionId, lifter } = live.session!;
      const links = await state.store.getAssignmentsForSession(sessionId);
      const own = links.find((link) => link.workoutTemplateId !== undefined)?.workoutTemplateId;
      return { slotId, sessionId, lifter, own };
    }),
  );
  const workoutId = open.find(({ own }) => own !== undefined)?.own ?? null;
  // A workout linked on one unit only is linked on the other here. A guest's session is never linked.
  const links = open.flatMap(({ slotId, sessionId, lifter, own }) => {
    const workoutTemplateId = own ?? (lifter === undefined ? workoutId : null);
    return workoutTemplateId === null ? [] : [{ slotId, sessionId, workoutTemplateId }];
  });
  // A rep may have opened a set since the runner looked.
  if (slots.some(({ live }) => live.set !== undefined)) {
    throw new Refusal('set_open', 'Finish the set first.');
  }
  return { workoutId, slots, links };
}

async function endWorkout(deps: WorkoutDeps, plan: EndPlan): Promise<CommandResult> {
  const { workoutId, slots, links } = plan;
  for (const { slotId, ...link } of links) {
    const done = await deps.handlers['plan.complete_workout'](link);
    if (succeeded('plan.complete_workout', slotId, done)) continue;
    const message = 'The workout could not be marked done, so no session was ended. Try again.';
    const result = report(workoutId, slots);
    return { outcome: 'failed', error: 'complete_failed', message, result };
  }
  const left = await endSessions(deps, slots);
  const result = report(workoutId, slots);
  if (left.length > 0) {
    const message = `A session is still open on ${left.join(' and ')}. Use End workout again.`;
    return { outcome: 'failed', error: 'end_failed', message, result };
  }
  // Only when a rep opened a set after the last check, and its release is not confirmed.
  if (mayAnyUnitBeLoaded(deps.state)) {
    const message = "The workout ended, but a unit may still be loaded. Use the unit's controls.";
    return { outcome: 'failed', error: 'may_be_loaded', message, result };
  }
  return { outcome: 'ok', result };
}
