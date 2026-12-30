// The free-weight lifts a workout's summary shows with it (VW-1177).
//
// `set.log` stores hand-logged sets in one "Free weights" session per local day and lifter, so
// they are never in the session a device recorded. The lifter did one workout, so the summary
// puts them back together. Nothing is moved in the store.
//
// A day can hold more than one workout. A logged set belongs to the last one that had begun when
// it was logged, or to the day's first when it came before them all. Sessions that overlap, such
// as the two units' halves of one workout, each show it.
//
// Confidentiality: fitness units only, no protocol data (NF-07).

import { localDate, localMidnightIso } from '../../analytics/training-days.js';
import { countsAsTraining, type SessionKindFilter } from '../../store/session-kind.js';
import { LOGGED_DAY_SESSION_NAME, type StoredSession, type StoredSet } from '../../store/types.js';

export interface FreeWeightsStore {
  getSetsForSession(sessionId: string): Promise<StoredSet[]>;
  listSessions(filter: {
    sort: 'startedAt:desc' | 'startedAt:asc';
    limit: number;
    offset: number;
    from?: string;
    to?: string;
    kind?: SessionKindFilter;
    lifter?: string;
  }): Promise<StoredSession[]>;
}

/** Far more sessions than one lifter starts in a day. */
const DAY_SESSIONS_LIMIT = 100;

/** True for the day's session of hand-logged sets, which no device recorded. */
export function isFreeWeightsSession(session: StoredSession): boolean {
  return session.exerciseName === LOGGED_DAY_SESSION_NAME && session.exerciseId === undefined;
}

/** The hand-logged sets done with `session`, and the session that stores them. */
export async function freeWeightsWith(
  store: FreeWeightsStore,
  session: StoredSession,
): Promise<{ session: StoredSession; sets: StoredSet[] } | undefined> {
  if (!countsAsTraining(session) || isFreeWeightsSession(session)) return undefined;
  const day = await trainingOnDayOf(store, session);
  const logged = day.find(isFreeWeightsSession);
  if (logged === undefined) return undefined;
  const others = day.filter((other) => other.id !== session.id && !isFreeWeightsSession(other));
  const sets = await store.getSetsForSession(logged.id);
  return { session: logged, sets: sets.filter(belongsTo(session, others)) };
}

/** The day's last finished workout for a free-weights session, or undefined when it stands alone. */
export async function workoutOnDayOf(
  store: FreeWeightsStore,
  freeWeights: StoredSession,
): Promise<StoredSession | undefined> {
  const day = await trainingOnDayOf(store, freeWeights);
  return day
    .filter((other) => !isFreeWeightsSession(other) && other.endedAt !== undefined)
    .sort((a, b) => (b.endedAt ?? '').localeCompare(a.endedAt ?? ''))[0];
}

/** This lifter's training sessions that started on the same local day. */
async function trainingOnDayOf(
  store: FreeWeightsStore,
  session: StoredSession,
): Promise<StoredSession[]> {
  const date = localDate(session.startedAt);
  const start = new Date(localMidnightIso(date));
  const next = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1);
  const listed = await store.listSessions({
    sort: 'startedAt:asc',
    limit: DAY_SESSIONS_LIMIT,
    offset: 0,
    from: start.toISOString(),
    to: next.toISOString(),
    kind: 'training',
    ...(session.lifter === undefined ? {} : { lifter: session.lifter }),
  });
  // `to` includes its own instant, which is the next day's first.
  return listed.filter((other) => countsAsTraining(other) && localDate(other.startedAt) === date);
}

function belongsTo(
  session: StoredSession,
  others: readonly StoredSession[],
): (set: StoredSet) => boolean {
  const { startedAt, endedAt } = session;
  const isFirst = !others.some((o) => o.endedAt !== undefined && o.endedAt <= startedAt);
  const later = others.filter((o) => endedAt !== undefined && o.startedAt >= endedAt);
  return (set) =>
    (isFirst || set.startedAt >= startedAt) && later.every((o) => set.startedAt < o.startedAt);
}
