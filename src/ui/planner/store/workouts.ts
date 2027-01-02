// Workouts as they were done (VW-1298). Two units store a session each, and older stores hold one
// for each lift, so one visit is several rows: sessions done for one planned workout on one day are
// one workout, and a day's sessions with no plan join it.

import { groupExerciseIds } from '../../../dashboard/read-models/session-summary.js';
import { isFreeWeightsSession } from '../../../dashboard/read-models/session-free-weights.js';
import type { StoredSession, SetHead } from '../../../store/types.js';
import type { PastWorkout, PastWorkoutSummary } from '../types.js';
import { minutesOf } from './dress.js';
import { dayOfSession, doneSetsOf, effortsFor, type IsEasy } from './lift-days.js';
import { liftOf, type Reads } from './reads.js';

export interface DoneWorkout {
  readonly on: string;
  readonly name: string;
  /** The first one started comes first. */
  readonly sessions: readonly StoredSession[];
}

/** The same day's sessions that belong with `sessions` and were done for no planned workout. */
export async function withUnplanned(
  reads: Reads,
  sessions: readonly StoredSession[],
  on: string,
): Promise<StoredSession[]> {
  const ids = new Set(sessions.map(({ id }) => id));
  const added: StoredSession[] = [];
  for (const session of (await reads.trainingSessions()).values()) {
    if (ids.has(session.id) || dayOfSession(session) !== on) continue;
    const links = await reads.store.getAssignmentsForSession(session.id);
    // Another planned workout of that day: nobody can say which of the two the rest belongs to.
    if (links.length > 0) return [...sessions];
    added.push(session);
  }
  return [...sessions, ...added].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}

/** Each lift of one workout with its own rows, the first one done first. */
async function rowsByLift(
  reads: Reads,
  sessions: readonly StoredSession[],
): Promise<[string, SetHead[]][]> {
  const stored = await Promise.all(sessions.map(({ id }) => reads.setsOfSession(id)));
  const ids = new Set(sessions.flatMap(({ exerciseId }, i) => liftIds(stored[i]!, exerciseId)));
  const rows = stored.flat();
  return [...ids].map((id) => [id, rows.filter((set) => ownerOf(set, sessions) === id)]);
}

/** Working sets done in one workout. */
export async function countSets(reads: Reads, sessions: readonly StoredSession[]): Promise<number> {
  const lifts = await rowsByLift(reads, sessions);
  const efforts = await Promise.all(lifts.map(([id, rows]) => effortsFor(reads, id, rows)));
  return efforts.flat().length;
}

const timesOf = (
  { on, name, sessions }: DoneWorkout,
  isEasy: IsEasy,
): Omit<PastWorkoutSummary, 'sets'> => ({
  sessionId: sessions[0]!.id,
  on,
  name,
  minutes: minutesOf(sessions.filter((session) => !isFreeWeightsSession(session))),
  isEasy: sessions.some(({ id }) => isEasy(id, on)),
});

export async function summaryOf(
  reads: Reads,
  workout: DoneWorkout,
  isEasy: IsEasy,
): Promise<PastWorkoutSummary> {
  return { ...timesOf(workout, isEasy), sets: await countSets(reads, workout.sessions) };
}

export async function pastWorkout(
  reads: Reads,
  workout: DoneWorkout,
  isEasy: IsEasy,
): Promise<PastWorkout> {
  const lifts = await Promise.all(
    (await rowsByLift(reads, workout.sessions)).map(async ([id, rows]) => ({
      lift: liftOf(reads, id),
      sets: await doneSetsOf(reads, id, rows),
    })),
  );
  const done = lifts.filter(({ sets }) => sets.length > 0);
  const sets = done.reduce((sum, one) => sum + one.sets.length, 0);
  return { ...timesOf(workout, isEasy), sets, lifts: done };
}

const liftIds = (sets: readonly SetHead[], own: string | undefined): string[] =>
  groupExerciseIds(sets, own).filter((id) => id !== null);

/** The lift a set was of: its own, else the one its session was started for. */
function ownerOf(set: SetHead, sessions: readonly StoredSession[]): string | undefined {
  return set.exerciseId ?? sessions.find(({ id }) => id === set.sessionId)?.exerciseId;
}
