// A lift on one bar needs both units. Once the lifter went on without one of them (VW-1301), it is
// refused, and the refusal names it, so a screen can offer to skip it.

import { readLiftUnits } from '../plan/lift-units.js';
import type { ServerState } from '../state/server-state.js';
import { isOnOneUnit } from '../state/set-aside.js';
import type { NextExercise } from './next-exercise.js';
import { Refusal } from './workout-sessions.js';

/** The `result` of a `bar_needs_both_units` refusal. */
export interface BarRefusal {
  /** What can be skipped. */
  exercise: NextExercise;
}

/** A card that cannot be read counts as a bar. Load commands refuse a bar already. */
export async function needsMissingUnit(state: ServerState, exerciseId: string): Promise<boolean> {
  if (!isOnOneUnit(state)) return false;
  const lift = await readLiftUnits(state, exerciseId);
  return lift === 'shared_bar' || lift === 'unreadable';
}

export function barRefusal(exercise: NextExercise): Refusal {
  const message = `${exercise.name} needs both units on one bar. Connect the other unit, or skip it.`;
  const result: BarRefusal = { exercise };
  return new Refusal('bar_needs_both_units', message, result);
}
