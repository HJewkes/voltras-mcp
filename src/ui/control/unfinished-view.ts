// The workout a restart cut off, as the start screen offers it (VW-1282). Pure.

import type { UnfinishedWorkout } from '../../control/continue-workout.js';
import { WORKOUT_LINES as LINES } from '../../coach-copy/dashboard.js';
import { fillSlots } from '../../coach-copy/fill.js';
import { allowsWorkout, hasOpenSet, type Snapshot } from '../../dashboard/spa/adapter';

/** Null where a tap could neither continue nor end it. */
export function unfinishedWorkout(snapshot: Snapshot | null): UnfinishedWorkout | null {
  if (snapshot === null || !allowsWorkout(snapshot)) return null;
  if (snapshot.session !== null || hasOpenSet(snapshot)) return null;
  return snapshot.unfinishedWorkout ?? null;
}

/** Named only where the page does not show its plan. */
export function unfinishedTitle(
  { isGuest, name }: UnfinishedWorkout,
  isPlanShown: boolean,
): string {
  if (isGuest) return LINES.unfinishedGuest.text;
  if (isPlanShown || name === null) return LINES.unfinishedShown.text;
  return fillSlots(LINES.unfinished.text, { name });
}
