// "Last: 3×15 @ 100 lb": the working sets of the session before the one being
// summarised, for one exercise (VW-930).
//
// WHICH ROWS COUNT is the store's rule, not a new one: `getSetsForExercise` reads
// training sessions only, so a test or unreviewed session is never "last time"
// (`store/session-kind.ts`), and one lifter's history never answers for another's.
//
// "Before" means before the SUMMARISED session, so an old summary keeps its answer.
//
// A two-unit lift is two sessions, one per unit, whose rows share group ids. The
// other unit's half of today's work is therefore not last time, and last time's two
// halves are one answer. A shared bar reads as one effort at the total (VW-1106).
//
// Confidentiality: fitness units only, no protocol data (NF-07).

import { describeLoad } from '../../state/set-capture.js';
import { asBarEfforts, statedCardCoupling } from '../../store/bar-efforts.js';
import { bodySideOf } from '../../store/body-side.js';
import { rowOrLoggedReps } from '../../store/rep-count.js';
import { setPurposeOf } from '../../store/set-purpose.js';
import {
  LOCAL_USER_ID,
  type ExerciseSetsFilter,
  type SessionStore,
  type StoredSession,
  type SetHead,
} from '../../store/types.js';
import { selectReportedWorkingSets } from '../../store/working-sets.js';
import { perHandOf } from './per-hand.js';
import type { SessionSummaryPrevious, SessionSummaryPreviousSet } from './session-summary-view.js';

/** A store with no setup cards or chapters reads none stated. */
export type PreviousSetsStore<T extends SetHead = SetHead> = {
  getSetsForExercise(filter: ExerciseSetsFilter): Promise<T[]>;
} & Partial<Pick<SessionStore, 'listExerciseSetups' | 'listExerciseChapters'>>;

export interface PreviousSetsQuery {
  exerciseId: string | null;
  session: StoredSession;
  /** The summarised session's own sets of this exercise. */
  sets: readonly SetHead[];
}

export async function resolvePrevious(
  store: PreviousSetsStore,
  { exerciseId, session, sets }: PreviousSetsQuery,
): Promise<SessionSummaryPrevious | null> {
  if (exerciseId === null) return null;
  const key = { userId: LOCAL_USER_ID, exerciseId };
  const lifter = session.lifter === undefined ? {} : { lifter: session.lifter };
  const history = await store.getSetsForExercise({ ...key, ...lifter });
  const today = pairedSessionIds([...history, ...sets], session.id);
  const since = session.lifter === undefined ? await chapterStart(store, key, session) : '';
  const earlier = history.filter(
    (set) =>
      !today.has(set.sessionId) && set.startedAt < session.startedAt && set.startedAt >= since,
  );
  const efforts = asBarEfforts(earlier, await statedCardCoupling(store, key)).sets.filter(
    (set) => rowOrLoggedReps(set) > 0 && isOnTodaysSide(set, sets),
  );
  return latestWorkingSets(efforts, earlier);
}

/** A lift's last session, for a plan not started yet. */
export interface LastSession<T extends SetHead> {
  /** Every working set of it, each unit's own. */
  rows: T[];
  /** Null when the sets cannot be read as efforts: an older session is not last time. */
  previous: SessionSummaryPrevious | null;
}

/** The lifter's last session of a lift before `before`. Null when there is none. */
export async function readLastSession<T extends SetHead>(
  store: PreviousSetsStore<T>,
  exerciseId: string,
  before: string,
): Promise<LastSession<T> | null> {
  const key = { userId: LOCAL_USER_ID, exerciseId };
  const since = await chapterStart(store, key, { startedAt: before });
  const earlier = (await store.getSetsForExercise(key)).filter(
    (set) => set.startedAt < before && set.startedAt >= since,
  );
  const worked = earlier.filter((s) => rowOrLoggedReps(s) > 0 && setPurposeOf(s) === 'working');
  if (worked.length === 0) return null;
  const latest = worked.reduce((a, b) => (b.startedAt > a.startedAt ? b : a));
  const ids = pairedSessionIds(earlier, latest.sessionId);
  const rows = worked.filter((set) => ids.has(set.sessionId));
  const efforts = asBarEfforts(rows, await statedCardCoupling(store, key));
  const previous = efforts.loneBarRows > 0 ? null : latestWorkingSets(efforts.sets, earlier);
  return { rows, previous };
}

/** Newest session first, skipping any that held no working set. */
function latestWorkingSets(
  efforts: readonly SetHead[],
  rows: readonly SetHead[],
): SessionSummaryPrevious | null {
  let remaining = efforts;
  while (remaining.length > 0) {
    const latest = remaining.reduce((a, b) => (b.startedAt > a.startedAt ? b : a));
    const ids = pairedSessionIds(rows, latest.sessionId);
    const session = remaining.filter((set) => ids.has(set.sessionId));
    // This line lists sets, so a lighter one the lifter stated as working stays (VW-1053).
    const working = selectReportedWorkingSets(session);
    const [first] = working;
    if (first !== undefined) {
      return { startedAt: first.startedAt, sets: working.map(toPreviousSet) };
    }
    remaining = remaining.filter((set) => !ids.has(set.sessionId));
  }
  return null;
}

/** The session and, for a two-unit lift, the other unit's session of the same work. */
function pairedSessionIds(rows: readonly SetHead[], sessionId: string): Set<string> {
  const groups = new Set(
    rows.filter((row) => row.sessionId === sessionId).map((row) => row.bilateralGroupId),
  );
  groups.delete(undefined);
  const paired = rows.filter((row) => groups.has(row.bilateralGroupId));
  return new Set([sessionId, ...paired.map((row) => row.sessionId)]);
}

/**
 * One unit's summary compares with that unit's side of an independent pair. A merged
 * bar has no side, and an unpaired set is not held to the unit it happened to run on.
 */
function isOnTodaysSide(set: SetHead, today: readonly SetHead[]): boolean {
  const side = bodySideOf(set);
  if (side === undefined || set.bilateralGroupId === undefined) return true;
  const sides = new Set(today.map(bodySideOf));
  return sides.size === 0 || sides.has(undefined) || sides.has(side);
}

/** Where comparable history restarted (VW-361), as it stood for this session; '' for never. */
async function chapterStart(
  store: PreviousSetsStore,
  key: { userId: string; exerciseId: string },
  session: Pick<StoredSession, 'startedAt'>,
): Promise<string> {
  const chapters = (await store.listExerciseChapters?.(key.userId, key.exerciseId)) ?? [];
  return chapters
    .filter((c) => c.retiredAt === undefined && c.startedAt <= session.startedAt)
    .reduce((latest, c) => (c.startedAt > latest ? c.startedAt : latest), '');
}

function toPreviousSet(set: SetHead): SessionSummaryPreviousSet {
  return {
    weightLbs: set.weightLbs ?? null,
    loadLabel: describeLoad(set),
    ...perHandOf(set),
    repCount: rowOrLoggedReps(set),
    side: bodySideOf(set) ?? null,
    // `asBarEfforts` leaves a rigid row only where it merged both units.
    isBarTotal: set.coupling === 'rigid' && set.weightLbs !== undefined,
  };
}
