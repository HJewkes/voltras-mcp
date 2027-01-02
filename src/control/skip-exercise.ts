// "Skip it" (VW-1301): pass over the next lift when it needs both units on one bar and the lifter
// went on without one of them. Nothing else can be skipped here.
//
// It marks the lift as skipped and moves nothing. "Next exercise" then leads to the lift after it,
// which may need skipping too. Nothing reaches a unit.

import { z } from 'zod';

import { randomUUID } from '../host/ids.js';
import { log } from '../logger.js';
import type { ServerState, SlotState } from '../state/server-state.js';
import { LOCAL_USER_ID, SKIPPED_EXERCISE_KIND } from '../store/types.js';
import { needsMissingUnit } from './bar-on-one-unit.js';
import { chooseMove, type Move, type NextExercise } from './next-exercise.js';
import { controlCommand, type CommandResult, type ControlCommand } from './run-command.js';
import { checkThen, Refusal } from './workout-sessions.js';

/** The `result` on `ok`. */
export interface SkipResult {
  workoutId: string;
  skipped: NextExercise;
}

export function skipExerciseCommand(): ControlCommand {
  return controlCommand({
    name: 'control.skip_exercise',
    path: '/api/control/skip-exercise',
    level: 'workout',
    input: { exerciseId: z.string().min(1) },
    run: ({ exerciseId }, { state }) =>
      checkThen(planSkip(state, exerciseId), (move) => skip(state, move)),
  });
}

/** The lift a "Skip it" tap would pass over, or null when there is none. */
export async function readSkippable(state: ServerState): Promise<NextExercise | null> {
  try {
    const { to } = await chooseMove(state, undefined);
    return (await needsMissingUnit(state, to.id)) ? to : null;
  } catch (err) {
    if (!(err instanceof Refusal)) log.warn('the exercise to skip could not be read', err);
    return null;
  }
}

/** The id from the screen is compared, so a second tap never skips a second lift. */
async function planSkip(state: ServerState, shownId: string): Promise<Move> {
  const move = await chooseMove(state, undefined);
  if (move.to.id !== shownId) {
    throw new Refusal('next_changed', 'The next exercise changed. Read the snapshot again.');
  }
  if (!(await needsMissingUnit(state, shownId))) {
    throw new Refusal('not_skippable', 'This exercise can be done. Go on to it.');
  }
  // A rep may have opened a set since the runner looked.
  if (move.slots.some(({ live }) => live.set !== undefined)) {
    throw new Refusal('set_open', 'Finish the set first.');
  }
  return move;
}

async function skip(state: ServerState, { workoutId, to, slots }: Move): Promise<CommandResult> {
  const result: SkipResult = { workoutId, skipped: to };
  if (await noteSkipped(state, slots, [to.id])) return { outcome: 'ok', result };
  const message = 'The exercise could not be marked as skipped. Try again.';
  return { outcome: 'failed', error: 'skip_not_saved', message };
}

/**
 * Mark the lifts as skipped, in the store and for the rest of this workout. False when the store did
 * not take it, and then nothing is skipped.
 */
export async function noteSkipped(
  state: ServerState,
  slots: readonly SlotState[],
  exerciseIds: readonly string[],
): Promise<boolean> {
  // One record for the workout, on a session that is still being lifted in.
  const slot = slots.find(({ client }) => client.isConnected) ?? slots[0];
  const sessionId = slot?.live.session?.sessionId;
  if (sessionId === undefined) return false;
  const row = { userId: LOCAL_USER_ID, sessionId, kind: SKIPPED_EXERCISE_KIND };
  const recordedAt = new Date().toISOString();
  try {
    for (const valueText of exerciseIds) {
      if (state.lease.isLoanOver()) return false;
      await state.store.putSelfReport({ ...row, id: randomUUID(), valueText, recordedAt });
    }
  } catch (err) {
    log.warn('control: a skipped exercise could not be stored', err);
    return false;
  }
  for (const { live } of slots) live.noteSkippedExercises(exerciseIds);
  return true;
}
