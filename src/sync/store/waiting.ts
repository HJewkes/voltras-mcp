// How many documents this device has still to send (VW-1304). It only reads, so it also works beside
// a running server.

import { type SqlDriver } from '../../store/driver.js';
import { RIG_KIND } from '../rig/columns.js';
import { WORKOUT_KIND } from '../workout/schema.js';
import { rigIds } from './rig-store.js';
import { markedDocuments, readPosition } from './sync-state.js';
import { workoutIds } from './workout-store.js';

export interface Waiting {
  readonly workouts: number;
  readonly rigs: number;
}

/** @throws when the store is older than sync. */
export const countWaiting = (db: SqlDriver): Waiting => ({
  workouts: countOf(db, WORKOUT_KIND, workoutIds(db)),
  rigs: countOf(db, RIG_KIND, rigIds(db)),
});

/** `sendable` leaves out what is marked and stays here, such as a practice workout. */
function countOf(db: SqlDriver, kind: string, sendable: readonly string[]): number {
  // Before the first run everything has still to go, marked or not.
  if (readPosition(db, kind).epoch === null) return sendable.length;
  const marked = new Set(markedDocuments(db, kind));
  return sendable.filter((id) => marked.has(id)).length;
}
