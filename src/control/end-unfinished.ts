// "End workout" for a workout a restart cut off (VW-1282). No unit holds its sessions any more, so
// it is ended in the store alone. Nothing is sent to a unit.

import { writeSessionOutbox } from '../integrations/truecoach/outbox.js';
import { log } from '../logger.js';
import { isLoanRevoked } from '../state/loan-scope.js';
import type { ServerState } from '../state/server-state.js';
import type { CommandResult } from './run-command.js';
import { findUnfinished, type Unfinished } from './unfinished-workout.js';
import { checkThen, Refusal, succeeded, type WorkoutDeps } from './workout-sessions.js';

export function endUnfinished(deps: WorkoutDeps, shownId: string): Promise<CommandResult> {
  return checkThen(planEnd(deps.state, shownId), (found) => endParts(deps, found));
}

/** The id from the screen is compared, and never used to choose. */
async function planEnd(state: ServerState, shownId: string): Promise<Unfinished> {
  const found = await findUnfinished(state);
  if (found?.id === shownId) return found;
  throw new Refusal('workout_changed', 'The workout changed. Read the snapshot again.');
}

async function endParts(deps: WorkoutDeps, found: Unfinished): Promise<CommandResult> {
  const { state } = deps;
  const result = { workoutId: found.workoutId, units: [] };
  if (!(await linkOthers(deps, found))) {
    const message = 'The workout could not be marked done, so it was not ended. Try again.';
    return { outcome: 'failed', error: 'complete_failed', message, result };
  }
  const isEmpty = !(await hasRecordedSet(state, found));
  for (const { session, lastRepAt } of found.parts) {
    if (isLoanRevoked()) break;
    try {
      // At its last rep: nobody knows when the lifter stopped after that.
      await state.store.putSession({ ...session, endedAt: lastRepAt, closedBy: 'manual' });
    } catch (err) {
      log.warn('control: an unfinished session could not be ended', err);
      const message = 'The workout is not ended yet. Try again.';
      return { outcome: 'failed', error: 'end_failed', message, result };
    }
    await writeSessionOutbox(state, session.id);
  }
  if (!isEmpty || found.workoutId === null) return { outcome: 'ok', result };
  // Which link the coach made is not known after a restart, so none is taken back.
  const message = 'The workout ended with no set recorded, but the plan still counts it as done.';
  return { outcome: 'failed', error: 'still_done', message, result };
}

/** A start that linked one unit only is finished here, as in "End workout". Never for a guest. */
async function linkOthers({ handlers }: WorkoutDeps, found: Unfinished): Promise<boolean> {
  const { workoutId: workoutTemplateId, parts, canContinue } = found;
  if (workoutTemplateId === null || !canContinue) return true;
  for (const { session, workoutId } of parts) {
    if (workoutId !== null || session.lifter !== undefined) continue;
    const link = { sessionId: session.id, workoutTemplateId };
    const done = await handlers['plan.complete_workout'](link);
    if (!succeeded('plan.complete_workout', session.id, done)) return false;
  }
  return true;
}

/** Free-weight sets logged since it started count too. */
async function hasRecordedSet({ store }: ServerState, { parts }: Unfinished): Promise<boolean> {
  if (parts.some(({ sets }) => sets.length > 0)) return true;
  const from = parts[0]!.session.startedAt;
  return (await store.findLastLoggedSet({ from, to: new Date().toISOString() })) !== undefined;
}
