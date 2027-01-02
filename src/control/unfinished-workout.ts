// The workout a restart cut off (VW-1282): which stored sessions it has, and how old it is.
//
// A new process has no session in memory, and the store still shows the old ones open. Reads only.
// A set is stored when it closes, so one that was open when the server died is not here, and
// nothing here stands in for it.

import { isIdle } from '../state/idle-session-close.js';
import { MAX_SLOTS, type ServerState } from '../state/server-state.js';
import { LOGGED_DAY_SESSION_NAME, type StoredSession, type StoredSet } from '../store/types.js';

/** One unit's session, with its finished sets, oldest first. */
export interface UnfinishedPart {
  session: StoredSession;
  sets: StoredSet[];
  lastRepAt: string;
  workoutId: string | null;
  /** The unit its last set ran on, and that unit's slot. Undefined with no set. */
  deviceId: string | undefined;
  slotId: string | undefined;
}

export interface Unfinished {
  /** The id a tap sends back: that of the session which started first. */
  id: string;
  workoutId: string | null;
  parts: UnfinishedPart[];
  /** False once it has been idle for hours. It can then only be ended. */
  canContinue: boolean;
}

/** Null while any unit has a session, or when the store shows none open. */
export async function findUnfinished(
  state: ServerState,
  now = new Date(),
): Promise<Unfinished | null> {
  if (hasLiveSession(state)) return null;
  const sessions = (await state.store.listOpenSessions()).filter(isUnitSession);
  const open = await Promise.all(sessions.map((session) => readPart(state, session)));
  const recent = open.filter(({ lastRepAt }) => !isIdle(lastRepAt, now));
  const parts = latestWorkout(recent.length > 0 ? recent : open);
  const [first] = parts;
  // A session may have opened while the store was read.
  if (first === undefined || hasLiveSession(state)) return null;
  const workoutId = parts.find((part) => part.workoutId !== null)?.workoutId ?? null;
  return { id: first.session.id, workoutId, parts, canContinue: recent.length > 0 };
}

export const hasLiveSession = ({ slots }: ServerState): boolean =>
  [...slots.values()].some(({ live }) => live.session !== undefined);

/** The free-weight sets of a day have a session too, and no unit ever held it. */
const isUnitSession = ({ exerciseId, exerciseName }: StoredSession): boolean =>
  exerciseId !== undefined || exerciseName !== LOGGED_DAY_SESSION_NAME;

async function readPart({ store }: ServerState, session: StoredSession): Promise<UnfinishedPart> {
  const rows = await store.getSetsForSession(session.id);
  const sets = rows
    .filter(({ capture }) => capture !== 'logged')
    .sort((a, b) => a.endedAt.localeCompare(b.endedAt));
  const links = await store.getAssignmentsForSession(session.id);
  return {
    session,
    sets,
    lastRepAt: (await store.getLastRepAt(session.id)) ?? session.startedAt,
    workoutId:
      links.find((link) => link.workoutTemplateId !== undefined)?.workoutTemplateId ?? null,
    deviceId: sets.at(-1)?.deviceId,
    slotId: sets.at(-1)?.slot,
  };
}

/** The newest session and the one beside it. An older workout nobody ended is left out. */
function latestWorkout(open: readonly UnfinishedPart[]): UnfinishedPart[] {
  const newestFirst = [...open].sort((a, b) =>
    b.session.startedAt.localeCompare(a.session.startedAt),
  );
  const parts: UnfinishedPart[] = [];
  for (const part of newestFirst) {
    if (parts.length < MAX_SLOTS && parts.every((other) => isBeside(part, other))) parts.push(part);
  }
  return parts.reverse();
}

/** Not on the same unit, and not of two different workouts. */
function isBeside(a: UnfinishedPart, b: UnfinishedPart): boolean {
  const isSame = (x: string | null | undefined, y: string | null | undefined): boolean =>
    x != null && x === y;
  const isOtherWorkout =
    a.workoutId !== null && b.workoutId !== null && a.workoutId !== b.workoutId;
  return !isOtherWorkout && !isSame(a.deviceId, b.deviceId) && !isSame(a.slotId, b.slotId);
}
