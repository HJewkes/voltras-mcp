// One lift, day by day (VW-1298). Which rows are one set, and which are work, are the store's own
// rules (`bar-efforts.ts`, `working-sets.ts`); the best single is the one `metrics.compute` gives.

import { estimateE1RMFromReps } from '@voltras/workout-analytics';

import { evaluateE1RMPr } from '../../../analytics/e1rm-pr.js';
import { localDate } from '../../../analytics/training-days.js';
import { asBarEfforts, readsAsBarRow } from '../../../store/bar-efforts.js';
import { effortKeyOf } from '../../../store/effort-count.js';
import { rowOrLoggedReps } from '../../../store/rep-count.js';
import type { StoredSession, StoredSet } from '../../../store/types.js';
import { selectReportedWorkingSets } from '../../../store/working-sets.js';
import type { DoneSet, LiftDay } from '../types.js';
import { doneLoad } from './loads.js';
import type { Reads } from './reads.js';

/** Whether a session belongs to an easy week. */
export type IsEasy = (sessionId: string, on: string) => boolean;

/** The local day a session counts for: the day it ended, as every session count has it. */
export function dayOfSession(session: StoredSession, sets: readonly StoredSet[] = []): string {
  const lastEnd = sets
    .map(({ endedAt }) => endedAt)
    .sort()
    .at(-1);
  return localDate(session.endedAt ?? lastEnd ?? session.startedAt);
}

/** Heaviest side first, and then the side with fewer reps, so a pair never reads as more. */
const byEffort = (a: StoredSet, b: StoredSet): number =>
  (b.weightLbs ?? 0) - (a.weightLbs ?? 0) || rowOrLoggedReps(a) - rowOrLoggedReps(b);

/** One row for each working set of one lift, however many units it was done on. */
function effortsOf(rows: readonly StoredSet[], coupling: Parameters<typeof asBarEfforts>[1]) {
  const done = rows.filter((set) => rowOrLoggedReps(set) > 0);
  const { sets } = asBarEfforts(done, coupling);
  const merged = new Set(sets.map(effortKeyOf));
  // Half of a bar's set: it was done, and what the whole bar held is not known.
  const halves = done
    .filter((set) => readsAsBarRow(set, coupling) && !merged.has(effortKeyOf(set)))
    .map(({ weightLbs: _half, ...set }): StoredSet => set);
  const byKey = new Map<string, StoredSet[]>();
  for (const set of selectReportedWorkingSets([...sets, ...halves])) {
    byKey.set(effortKeyOf(set), [...(byKey.get(effortKeyOf(set)) ?? []), set]);
  }
  return [...byKey.values()]
    .map((sides) => [...sides].sort(byEffort)[0]!)
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}

/** "4 or more" is not a number of reps left, so it reads as not known. */
async function repsLeft({ store }: Reads, set: StoredSet): Promise<number | null> {
  const said = set.statedRir ?? (await store.getReportedRir(set.id));
  return typeof said === 'number' ? said : null;
}

/** One lift's working sets, in the order done. */
export async function doneSetsOf(
  reads: Reads,
  exerciseId: string,
  rows: readonly StoredSet[],
): Promise<DoneSet[]> {
  const efforts = effortsOf(rows, await reads.coupling(exerciseId));
  const sets = efforts.map(setOf(reads, exerciseId));
  return withRepsLeft(reads, sets, efforts);
}

const setOf = ({ exercises }: Reads, exerciseId: string) => {
  const exercise = exercises.getById(exerciseId);
  return (set: StoredSet): DoneSet => ({
    reps: rowOrLoggedReps(set),
    load: doneLoad(set, exercise),
    repsLeft: null,
  });
};

/** What the lifter said is asked for one set at a time, so only for sets that will be shown. */
const withRepsLeft = (
  reads: Reads,
  sets: readonly DoneSet[],
  efforts: readonly StoredSet[],
): Promise<DoneSet[]> =>
  Promise.all(
    sets.map(async (set, i) => ({ ...set, repsLeft: await repsLeft(reads, efforts[i]!) })),
  );

/** The heaviest set, and of those the one with most reps. Null when loads cannot be compared. */
export function topSet(sets: readonly DoneSet[]): DoneSet | null {
  const loaded = sets.filter(({ load }) => load !== null);
  if (new Set(loaded.map(({ load }) => load!.reads)).size !== 1) return null;
  return loaded.reduce((a, b) => ((b.load!.lbs - a.load!.lbs || b.reps - a.reps) > 0 ? b : a));
}

/**
 * A lift's days up to now that `isShown` keeps, oldest first. Records are judged against every day.
 */
export async function readLiftDays(
  reads: Reads,
  exerciseId: string,
  isEasy: IsEasy,
  isShown: (day: LiftDay, newer: readonly LiftDay[]) => boolean = () => true,
): Promise<LiftDay[]> {
  const coupling = await reads.coupling(exerciseId);
  const efforts = new Map<string, StoredSet[]>();
  const found = [...(await rowsByDay(reads, exerciseId))]
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([on, rows]): LiftDay[] => {
      const done = effortsOf(rows, coupling);
      if (done.length === 0) return [];
      efforts.set(on, done);
      const sets = done.map(setOf(reads, exerciseId));
      const easy = rows.some(({ sessionId }) => isEasy(sessionId, on));
      return [{ on, sets, top: topSet(sets), isEasy: easy, isRecord: false }];
    });
  const judged = withRecords(found, await restarts(reads, exerciseId));
  const shown = judged.filter((day, i) => isShown(day, judged.slice(i + 1)));
  return Promise.all(
    shown.map(async (day) => {
      const sets = await withRepsLeft(reads, day.sets, efforts.get(day.on)!);
      return { ...day, sets, top: topSet(sets) };
    }),
  );
}

async function rowsByDay(reads: Reads, exerciseId: string): Promise<Map<string, StoredSet[]>> {
  const sessions = await reads.trainingSessions();
  const byDay = new Map<string, StoredSet[]>();
  for (const set of await reads.liftSets(exerciseId)) {
    const session = sessions.get(set.sessionId);
    if (session === undefined) continue;
    const on = dayOfSession(session, [set]);
    byDay.set(on, [...(byDay.get(on) ?? []), set]);
  }
  return byDay;
}

/** The days the lifter said a lift's history starts again. */
async function restarts({ liftStore }: Reads, exerciseId: string): Promise<string[]> {
  const chapters = await liftStore.listExerciseChapters('', exerciseId);
  return chapters
    .filter(({ retiredAt }) => retiredAt === undefined)
    .map(({ startedAt }) => localDate(startedAt));
}

/** The most one rep could lift, worked out from a set. */
export const bestSingle = ({ load, reps }: DoneSet): number | null =>
  load === null ? null : estimateE1RMFromReps(load.lbs, reps).e1RM;

/** An easy day is never a record, and a bar's total never beats one unit's setting. */
function withRecords(days: readonly LiftDay[], restartedOn: readonly string[]): LiftDay[] {
  const best = new Map<string, number>();
  let before = '';
  return days.map((day) => {
    if (restartedOn.some((on) => on > before && on <= day.on)) best.clear();
    before = day.on;
    const { top } = day;
    const single = top === null ? null : bestSingle(top);
    if (day.isEasy || top?.load == null || single === null) return day;
    const old = best.get(top.load.reads) ?? null;
    best.set(top.load.reads, Math.max(old ?? 0, single));
    return { ...day, isRecord: evaluateE1RMPr(single, old).isPR };
  });
}
