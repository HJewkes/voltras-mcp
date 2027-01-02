// "Next exercise" from a dashboard screen (VW-1162): point every open session of the workout at
// the next cable lift in the plan, through the coach's own `session.set_exercise`.
//
// Nothing here reaches a unit. Each one keeps the load it had, so every result says
// `loadChanged: false` and the screen can warn the lifter.

import { z } from 'zod';

import { log } from '../logger.js';
import { readRowsInHand } from '../plan/todays-plan.js';
import { readStaleLiveSession } from '../state/idle-session-close.js';
import type { ServerState, SlotState } from '../state/server-state.js';
import type { StoredPlannedExercise } from '../store/types.js';
import { deviceRowsOnly } from '../tools/plan-free-weight.js';
import { barRefusal, needsMissingUnit } from './bar-on-one-unit.js';
import { controlCommand, type CommandResult, type ControlCommand } from './run-command.js';
import { checkThen, Refusal, succeeded, type WorkoutDeps } from './workout-sessions.js';

/** The lift one tap moves to, as the snapshot shows it. */
export interface NextExercise {
  id: string;
  name: string;
}

/** The `result`, on `ok` and on `failed`: where each unit is now. */
export interface NextExerciseResult {
  workoutId: string;
  loadChanged: false;
  units: { slot: string; exerciseId: string | null; exerciseName: string | null }[];
}

export interface Move {
  workoutId: string;
  from: string;
  to: NextExercise;
  slots: SlotState[];
}

/** A move that reached one unit only, and the sessions it was moving. */
type HalfMove = Pick<Move, 'workoutId' | 'from' | 'to'> & { sessions: string };

/**
 * The command, and the reader the snapshot uses, so a screen shows what a tap will do. They share
 * only the memory of a half-finished move.
 */
export function createNextExercise(): {
  command: ControlCommand;
  read: (state: ServerState) => Promise<NextExercise | null>;
} {
  let half: HalfMove | undefined;
  const run = (units: WorkoutDeps, exerciseId: string): Promise<CommandResult> =>
    checkThen(planTap(planMove(units.state, half), exerciseId), async (move) => {
      const result = await moveAll(units, move);
      half = isHalfMoved(move) ? { ...move, sessions: sessionsOf(move.slots) } : undefined;
      return result;
    });
  const command = controlCommand({
    name: 'control.next_exercise',
    path: '/api/control/next-exercise',
    level: 'workout',
    input: { exerciseId: z.string().min(1) },
    run: ({ exerciseId }, units) => run(units, exerciseId),
  });
  return { command, read: (state) => readNext(planMove(state, half)) };
}

async function readNext(plan: Promise<Move>): Promise<NextExercise | null> {
  try {
    return (await plan).to;
  } catch (err) {
    if (!(err instanceof Refusal)) log.warn('snapshot: the next exercise could not be read', err);
    return null;
  }
}

/** The id from the screen is compared, and never used to choose. */
async function planTap(plan: Promise<Move>, shownId: string): Promise<Move> {
  const move = await plan;
  if (move.to.id !== shownId) {
    throw new Refusal('next_changed', 'The next exercise changed. Read the snapshot again.');
  }
  // A rep may have opened a set since the runner looked.
  if (move.slots.some(({ live }) => live.set !== undefined)) {
    throw new Refusal('set_open', 'Finish the set first.');
  }
  return move;
}

async function planMove(state: ServerState, half: HalfMove | undefined): Promise<Move> {
  const move = await chooseMove(state, half);
  if (await needsMissingUnit(state, move.to.id)) throw barRefusal(move.to);
  return move;
}

/** The move, before it is known whether the units that are left can do the lift. */
export async function chooseMove(state: ServerState, half: HalfMove | undefined): Promise<Move> {
  const slots = ownerSessions(state);
  const isApart = new Set(slots.map(exerciseIdOf)).size > 1;
  if (isApart && half !== undefined && isUnfinished(half, slots)) return { ...half, slots };
  const { workoutId, from, rows } = await readPlace(state, slots);
  return { workoutId, from, to: nextLift(state, notSkipped(rows, slots), from), slots };
}

/** Where the open workout is in the plan: what a move and the rest screen both start from. */
export interface Place {
  workoutId: string;
  /** The lift in hand, on every unit. */
  from: string;
  rows: StoredPlannedExercise[];
  slots: SlotState[];
}

/** Throws a `Refusal` when the units differ, or the lift in hand is not in the plan. */
export async function readPlace(state: ServerState, slots: SlotState[]): Promise<Place> {
  const [from, ...others] = new Set(slots.map(exerciseIdOf));
  if (others.length > 0) {
    throw new Refusal('units_differ', 'The units are on different exercises. Ask the coach.');
  }
  for (const workoutId of await sharedWorkouts(state, slots)) {
    const rows = await readRowsInHand(state.store, workoutId, from);
    if (from === undefined || !rows.some(({ exerciseId }) => exerciseId === from)) continue;
    return { workoutId, from, rows, slots };
  }
  throw new Refusal('not_in_plan', 'This exercise is not in the planned workout. Ask the coach.');
}

/** The units in the open workout. Throws when there is none, or when a guest is lifting. */
export function ownerSessions(state: ServerState): SlotState[] {
  const now = new Date();
  // A session idle for hours is not part of this workout, as in "End workout".
  const slots = [...state.slots.values()].filter(
    ({ slotId, live }) => live.session !== undefined && !readStaleLiveSession(state, slotId, now),
  );
  if (slots.length === 0) throw new Refusal('no_session', 'No session is open.');
  if (slots.some(({ live }) => live.session?.lifter !== undefined)) {
    throw new Refusal('guest_session', 'A guest is lifting. Ask the coach.');
  }
  return slots;
}

/** The workouts every linked session shares. An unlinked one goes with the other unit's. */
export async function sharedWorkouts(
  state: ServerState,
  slots: readonly SlotState[],
): Promise<string[]> {
  const links = await Promise.all(
    slots.map(({ live }) => state.store.getAssignmentsForSession(live.session!.sessionId)),
  );
  const linked = links
    .map((rows) => rows.flatMap(({ workoutTemplateId: id }) => (id === undefined ? [] : [id])))
    .filter((ids) => ids.length > 0);
  const [first, ...rest] = linked;
  if (first === undefined) {
    throw new Refusal('no_linked_plan', 'This session is not linked to a planned workout.');
  }
  const shared = first.filter((id) => rest.every((ids) => ids.includes(id)));
  if (shared.length === 0) {
    throw new Refusal('units_differ', 'The units are on different workouts. Ask the coach.');
  }
  return shared;
}

/** The lift in hand always stays, because it marks the place in the plan. */
export function notSkipped<T extends { exerciseId: string }>(
  rows: readonly T[],
  slots: readonly SlotState[],
): T[] {
  const skipped = new Set(slots.flatMap(({ live }) => live.session?.skippedExerciseIds ?? []));
  const inHand = new Set(slots.map(exerciseIdOf));
  return rows.filter(({ exerciseId: id }) => !skipped.has(id) || inHand.has(id));
}

/**
 * The first cable lift after `from`, in the plan's order. A session holds a lift and not a plan
 * row, so for a lift planned twice every place it holds must lead to the same next one.
 */
function nextLift(
  state: ServerState,
  rows: readonly { exerciseId: string }[],
  from: string,
): NextExercise {
  const nextIds = rows.flatMap((row, index) => {
    if (row.exerciseId !== from) return [];
    const later = deviceRowsOnly(state, rows.slice(index + 1));
    return [later.find(({ exerciseId }) => exerciseId !== from)?.exerciseId];
  });
  const [id, ...others] = new Set(nextIds);
  if (others.length > 0) {
    throw new Refusal('repeated_exercise', 'This exercise is planned twice. Ask the coach.');
  }
  if (id === undefined) throw new Refusal('last_exercise', 'This is the last cable exercise.');
  const lift = state.exercises.getById(id);
  if (lift === undefined) {
    throw new Refusal('unknown_exercise', 'The next exercise is not in the catalog.');
  }
  return { id, name: lift.name };
}

/**
 * Move the units one after the other, and stop at the first that did not move. Its live state
 * decides. The handler moves the unit before its first wait, and then saves the lift. Nothing may
 * wait in the loop: a loan that ended there would leave the units on two lifts.
 *
 * A save that fails is only logged. The workout goes on, and the store may keep the older lift
 * until the next move or the end of the session writes it again.
 */
async function moveAll(deps: WorkoutDeps, move: Move): Promise<CommandResult> {
  const { workoutId, to, slots } = move;
  const moves: Promise<unknown>[] = [];
  for (const slot of slots) {
    if (exerciseIdOf(slot) === to.id) continue;
    const { slotId } = slot;
    const saved = deps.handlers['session.set_exercise']({ slot: slotId, exerciseId: to.id });
    moves.push(saved.then((answer) => succeeded('session.set_exercise', slotId, answer)));
    if (exerciseIdOf(slot) !== to.id) break;
  }
  await Promise.all(moves);
  const result = report(deps.state, workoutId, slots);
  const left = slots.filter((slot) => exerciseIdOf(slot) !== to.id).map(({ slotId }) => slotId);
  if (left.length === 0) return { outcome: 'ok', result };
  if (left.length === slots.length) {
    const message = 'The exercise did not change. Try again.';
    return { outcome: 'failed', error: 'move_failed', message, result };
  }
  const message = `Only some units moved to ${to.name}. Not moved: ${left.join(' and ')}. Tap again to finish.`;
  return { outcome: 'failed', error: 'half_moved', message, result };
}

function report(
  state: ServerState,
  workoutId: string,
  slots: readonly SlotState[],
): NextExerciseResult {
  const units = slots.map(({ slotId, live }) => {
    const { exerciseId, exerciseName } = live.session ?? {};
    const name = exerciseName ?? (exerciseId && state.exercises.getById(exerciseId)?.name);
    return { slot: slotId, exerciseId: exerciseId ?? null, exerciseName: name ?? null };
  });
  return { workoutId, loadChanged: false, units };
}

function isHalfMoved({ slots, to }: Move): boolean {
  const moved = slots.filter((slot) => exerciseIdOf(slot) === to.id).length;
  return moved > 0 && moved < slots.length;
}

/** Units that differ for any other reason were set that way by the coach, so they are left. */
function isUnfinished({ sessions, from, to }: HalfMove, slots: readonly SlotState[]): boolean {
  const isEitherEnd = (slot: SlotState): boolean =>
    [from, to.id].includes(exerciseIdOf(slot) ?? '');
  return sessions === sessionsOf(slots) && slots.every(isEitherEnd);
}

function sessionsOf(slots: readonly SlotState[]): string {
  return slots.map(({ live }) => live.session?.sessionId).join();
}

export function exerciseIdOf({ live }: SlotState): string | undefined {
  return live.session?.exerciseId;
}
