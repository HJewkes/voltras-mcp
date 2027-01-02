// Workouts as they were done (VW-1298). Two units store a session each, and older stores hold one
// for each lift, so one visit is several rows: sessions done for one planned workout on one day are
// one workout, and a day's sessions with no plan join it.

import { groupExerciseIds } from '../../../dashboard/read-models/session-summary.js';
import { totalsOf } from '../../../dashboard/read-models/session-totals.js';
import { withNeededReps } from '../../../store/bar-efforts.js';
import { effortKeyOf } from '../../../store/effort-count.js';
import { isFreeWeightsSession } from '../../../dashboard/read-models/session-free-weights.js';
import type { StoredSession, SetHead } from '../../../store/types.js';
import type { PastWorkout, PastWorkoutSummary } from '../types.js';
import { minutesOf } from './dress.js';
import { dayOfSession, dressSets, effortsFor, type IsEasy } from './lift-days.js';
import { partOf } from './muscles.js';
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

interface WorkedLift {
  readonly id: string;
  readonly rows: readonly SetHead[];
  readonly efforts: readonly SetHead[];
}

/** The lifts with a working set. */
async function workedLifts(
  reads: Reads,
  sessions: readonly StoredSession[],
): Promise<WorkedLift[]> {
  const lifts = await Promise.all(
    (await rowsByLift(reads, sessions)).map(async ([id, rows]) => ({
      ...{ id, rows },
      efforts: await effortsFor(reads, id, rows),
    })),
  );
  return lifts.filter(({ efforts }) => efforts.length > 0);
}

const setsIn = (lifts: readonly WorkedLift[]): number =>
  lifts.reduce((sum, { efforts }) => sum + efforts.length, 0);

/** Working sets done in one workout. */
export const countSets = async (
  reads: Reads,
  sessions: readonly StoredSession[],
): Promise<number> => setsIn(await workedLifts(reads, sessions));

const summarise = (
  reads: Reads,
  { on, name, sessions }: DoneWorkout,
  isEasy: IsEasy,
  lifts: readonly WorkedLift[],
): PastWorkoutSummary => ({
  sessionId: sessions[0]!.id,
  on,
  name,
  part: partOf(
    reads,
    lifts.map(({ id }) => id),
  ),
  sets: setsIn(lifts),
  minutes: minutesOf(sessions.filter((session) => !isFreeWeightsSession(session))),
  isEasy: sessions.some(({ id }) => isEasy(id, on)),
});

export async function summaryOf(
  reads: Reads,
  workout: DoneWorkout,
  isEasy: IsEasy,
): Promise<PastWorkoutSummary> {
  return summarise(reads, workout, isEasy, await workedLifts(reads, workout.sessions));
}

export async function pastWorkout(
  reads: Reads,
  workout: DoneWorkout,
  isEasy: IsEasy,
): Promise<PastWorkout> {
  const worked = await workedLifts(reads, workout.sessions);
  const lifts = await Promise.all(
    worked.map(async ({ id, efforts }) => ({
      lift: liftOf(reads, id),
      sets: await dressSets(reads, id, efforts),
    })),
  );
  const volumes = await Promise.all(worked.map((lift) => volumeOf(reads, lift)));
  const reps = lifts.flatMap(({ sets }) => sets).reduce((sum, set) => sum + set.reps, 0);
  return {
    ...summarise(reads, workout, isEasy, worked),
    reps,
    liftedLbs: volumes.includes(null) ? null : volumes.reduce((sum: number, n) => sum + n!, 0),
    lifts,
  };
}

/** The summary page's volume, of the working sets. Null when a set's load is not known. */
async function volumeOf(reads: Reads, { id, rows, efforts }: WorkedLift): Promise<number | null> {
  const worked = new Set(efforts.map(effortKeyOf));
  const coupling = await reads.coupling(id);
  const needed = await withNeededReps(reads.store, rows, coupling);
  const { volumeLbs, unloadedSetCount, oneUnitMissingCount } = totalsOf(
    needed.filter((row) => worked.has(effortKeyOf(row))),
    needed,
    { coupling, oneUnit: (await reads.units(id)) === 'one_unit' },
  );
  return unloadedSetCount + oneUnitMissingCount > 0 ? null : volumeLbs;
}

const liftIds = (sets: readonly SetHead[], own: string | undefined): string[] =>
  groupExerciseIds(sets, own).filter((id) => id !== null);

/** The lift a set was of: its own, else the one its session was started for. */
function ownerOf(set: SetHead, sessions: readonly StoredSession[]): string | undefined {
  return set.exerciseId ?? sessions.find(({ id }) => id === set.sessionId)?.exerciseId;
}
