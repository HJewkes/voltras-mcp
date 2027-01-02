// "End workout" from a dashboard screen (VW-1143): mark it done, then end each session. One that
// the dashboard started and that recorded no set is not marked done (VW-1174).

import { z } from 'zod';

import { log } from '../logger.js';
import { readStaleLiveSession } from '../state/idle-session-close.js';
import { mayUnitInUseBeLoaded, type ServerState, type SlotState } from '../state/server-state.js';
import { leftOutUnits } from '../state/set-aside.js';
import { forgetStartLink, type StartLink } from '../state/start-links.js';
import { endUnfinished } from './end-unfinished.js';
import { controlCommand, type CommandResult, type ControlCommand } from './run-command.js';
import { findUnusedStartLinks } from './unused-start.js';
import {
  checkThen,
  endSessions,
  Refusal,
  report,
  succeeded,
  type WorkoutDeps,
} from './workout-sessions.js';

export function endWorkoutCommand(): ControlCommand {
  return controlCommand({
    name: 'control.end_workout',
    path: '/api/control/end-workout',
    level: 'workout',
    input: { unfinishedId: z.string().min(1).optional() },
    run: ({ unfinishedId }, units) =>
      unfinishedId === undefined
        ? checkThen(planEnd(units.state), (plan) => endWorkout(units, plan))
        : endUnfinished(units, unfinishedId),
  });
}

interface EndPlan {
  workoutId: string | null;
  slots: SlotState[];
  /** The sessions to mark done, each with its workout. */
  links: { slotId: string; sessionId: string; workoutTemplateId: string }[];
  /** Links of a dashboard start that recorded nothing. The workout is not done, so they go. */
  unused: StartLink[];
}

async function planEnd(state: ServerState): Promise<EndPlan> {
  const slots = [...state.slots.values()].filter(({ live }) => live.session !== undefined);
  if (slots.length === 0) throw new Refusal('no_session', 'No session is open.');
  // One idle for hours is not part of this workout: it is ended, but neither links nor is linked.
  const now = new Date();
  const open = await Promise.all(
    slots.map(async ({ slotId, live }) => {
      const session = live.session!;
      const isIdle = readStaleLiveSession(state, slotId, now) !== undefined;
      const links = await state.store.getAssignmentsForSession(session.sessionId);
      const link = links.find(({ workoutTemplateId }) => workoutTemplateId !== undefined);
      return { slotId, session, isIdle, assignmentId: link?.id, own: link?.workoutTemplateId };
    }),
  );
  const workoutId = open.find(({ isIdle, own }) => !isIdle && own !== undefined)?.own ?? null;
  // A start that linked only one unit is finished here. A guest's session is never linked.
  const counted = open.map((one) => {
    const isOurs = !one.isIdle && one.session.lifter === undefined;
    return { ...one, workoutTemplateId: one.own ?? (isOurs ? workoutId : null) };
  });
  const unused = findUnusedStartLinks(state, counted);
  const links = counted.flatMap(({ slotId, session, isIdle, workoutTemplateId }) => {
    if (isIdle || workoutTemplateId === null || isUnused(unused, workoutTemplateId)) return [];
    return [{ slotId, sessionId: session.sessionId, workoutTemplateId }];
  });
  // A rep may have opened a set since the runner looked.
  if (slots.some(({ live }) => live.set !== undefined)) {
    throw new Refusal('set_open', 'Finish the set first.');
  }
  return { workoutId, slots, links, unused };
}

const isUnused = (unused: readonly StartLink[], workoutId: string | null): boolean =>
  unused.some(({ workoutTemplateId }) => workoutTemplateId === workoutId);

async function endWorkout(deps: WorkoutDeps, plan: EndPlan): Promise<CommandResult> {
  const { workoutId, slots, links, unused } = plan;
  for (const { slotId, ...link } of links) {
    const done = await deps.handlers['plan.complete_workout'](link);
    if (succeeded('plan.complete_workout', slotId, done)) continue;
    const message = 'The workout could not be marked done, so no session was ended. Try again.';
    const result = report(workoutId, slots);
    return { outcome: 'failed', error: 'complete_failed', message, result };
  }
  const left = await endSessions(deps, slots);
  if (left.length > 0) {
    const message = `A session is still open on ${left.join(' and ')}. Use End workout again.`;
    return { outcome: 'failed', error: 'end_failed', message, result: report(workoutId, slots) };
  }
  const takenBack = await takeBack(deps.state, unused);
  const isUndone = takenBack === 'removed' && isUnused(unused, workoutId);
  const leftOut = leftOutUnits(deps.state);
  const result = {
    ...report(isUndone ? null : workoutId, slots),
    ...(leftOut.length > 0 && { mayStillBeLoaded: leftOut }),
  };
  // Only when a rep opened a set after the last check, and its release is not confirmed.
  if (mayUnitInUseBeLoaded(deps.state)) {
    const message = "The workout ended, but a unit may still be loaded. Use the unit's controls.";
    return { outcome: 'failed', error: 'may_be_loaded', message, result };
  }
  if (takenBack === 'failed') {
    const message = 'The workout ended with no set recorded, but the plan still counts it as done.';
    return { outcome: 'failed', error: 'still_done', message, result };
  }
  return { outcome: 'ok', result };
}

/**
 * `kept` when a set was stored after all, when the coach asked for one of the links meanwhile, or
 * when another client has the units by now. No wait between these checks and the removal.
 */
async function takeBack(
  state: ServerState,
  unused: readonly StartLink[],
): Promise<'removed' | 'kept' | 'failed'> {
  if (unused.length === 0 || state.lease.isLoanOver()) return 'kept';
  if (!unused.every(({ assignmentId }) => state.startLinks?.has(assignmentId))) return 'kept';
  const ids = unused.map(({ assignmentId }) => assignmentId);
  const since = unused.map(({ startedAt }) => startedAt).sort()[0];
  try {
    if (!(await state.store.removeUnusedAssignments(ids, since))) return 'kept';
  } catch (err) {
    log.warn('control: taking back the links of an unused start failed', err);
    return 'failed';
  }
  for (const link of unused) forgetStartLink(state, link);
  return 'removed';
}
