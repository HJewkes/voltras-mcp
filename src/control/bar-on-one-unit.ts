import { readLiftUnits } from '../plan/lift-units.js';
import type { ServerState } from '../state/server-state.js';
import { isOnOneUnit } from '../state/set-aside.js';
import { Refusal } from './workout-sessions.js';

/**
 * Throws when the lift is on a bar two units share, or may be, and the lifter went on without one
 * of them (VW-1301). Load commands refuse it already, because a unit is missing.
 */
export async function refuseBarOnOneUnit(state: ServerState, exerciseId: string): Promise<void> {
  if (!isOnOneUnit(state)) return;
  const lift = await readLiftUnits(state, exerciseId);
  if (lift !== 'shared_bar' && lift !== 'unreadable') return;
  throw new Refusal(
    'bar_needs_both_units',
    'This exercise needs both units on one bar. Connect the other unit first.',
  );
}
