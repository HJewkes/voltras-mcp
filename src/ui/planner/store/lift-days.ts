// One lift, day by day (VW-1298). Which rows are one set, and which are work, are the store's own
// rules (`bar-efforts.ts`, `working-sets.ts`); the best single is the one `metrics.compute` gives.

import { estimateE1RMFromReps } from '@voltras/workout-analytics';

import { evaluateE1RMPr } from '../../../analytics/e1rm-pr.js';
import { localDate } from '../../../analytics/training-days.js';
import { asBarEfforts, readsAsBarRow, withNeededReps } from '../../../store/bar-efforts.js';
import { effortKeyOf } from '../../../store/effort-count.js';
import { rowOrLoggedReps } from '../../../store/rep-count.js';
import type { StoredSession, SetHead } from '../../../store/types.js';
import { selectReportedWorkingSets } from '../../../store/working-sets.js';
import type { DoneSet, LiftDay } from '../types.js';
import { doneLoad } from './loads.js';
import type { Reads } from './reads.js';

/** Whether a session belongs to an easy week. */
export type IsEasy = (sessionId: string, on: string) => boolean;

/** The local day a session counts for: the day it ended, as every session count has it. */
export function dayOfSession(session: StoredSession, sets: readonly SetHead[] = []): string {
  const lastEnd = sets
    .map(({ endedAt }) => endedAt)
    .sort()
    .at(-1);
  return localDate(session.endedAt ?? lastEnd ?? session.startedAt);
}

/** Heaviest side first, and then the side with fewer reps, so a pair never reads as more. */
const byEffort = (a: SetHead, b: SetHead): number =>
  (b.weightLbs ?? 0) - (a.weightLbs ?? 0) || rowOrLoggedReps(a) - rowOrLoggedReps(b);

/** One row for each working set of one lift, however many units it was done on. */
function effortsOf(rows: readonly SetHead[], coupling: Parameters<typeof asBarEfforts>[1]) {
  const done = rows.filter((set) => rowOrLoggedReps(set) > 0);
  const { sets } = asBarEfforts(done, coupling);
  const merged = new Set(sets.map(effortKeyOf));
  // Half of a bar's set: it was done, and what the whole bar held is not known.
  const halves = done
    .filter((set) => readsAsBarRow(set, coupling) && !merged.has(effortKeyOf(set)))
    .map(({ weightLbs: _half, ...set }): SetHead => set);
  const byKey = new Map<string, SetHead[]>();
  for (const set of selectReportedWorkingSets([...sets, ...halves])) {
    byKey.set(effortKeyOf(set), [...(byKey.get(effortKeyOf(set)) ?? []), set]);
  }
  return [...byKey.values()]
    .map((sides) => [...sides].sort(byEffort)[0]!)
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}

/** One row for each working set of one lift, in the order done. */
export async function effortsFor(
  reads: Reads,
  exerciseId: string,
  rows: readonly SetHead[],
): Promise<SetHead[]> {
  const coupling = await reads.coupling(exerciseId);
  return effortsOf(await withNeededReps(reads.store, rows, coupling), coupling);
}

/** Working sets as the screens show them, with the reps the lifter said were left. */
export async function dressSets(
  reads: Reads,
  exerciseId: string,
  efforts: readonly SetHead[],
): Promise<DoneSet[]> {
  return efforts.map(setOf(reads, exerciseId, await repsLeftOf(reads, efforts)));
}

type RepsLeft = (set: SetHead) => number | null;
const NOT_ASKED: RepsLeft = () => null;

/** One read for all of `efforts`. "4 or more" is not a number of reps left, so it is not known. */
async function repsLeftOf({ store }: Reads, efforts: readonly SetHead[]): Promise<RepsLeft> {
  const unsaid = efforts.filter(({ statedRir }) => statedRir === undefined).map(({ id }) => id);
  const reported = await store.getReportedRirs(unsaid);
  return ({ id, statedRir }) => {
    const said = statedRir ?? reported.get(id);
    return typeof said === 'number' ? said : null;
  };
}

const setOf = ({ exercises }: Reads, exerciseId: string, repsLeft: RepsLeft) => {
  const exercise = exercises.getById(exerciseId);
  return (set: SetHead): DoneSet => ({
    reps: rowOrLoggedReps(set),
    load: doneLoad(set, exercise),
    repsLeft: repsLeft(set),
  });
};

/** The heaviest set, and of those the one with most reps. Null when loads cannot be compared. */
export function topSet(sets: readonly DoneSet[]): DoneSet | null {
  const loaded = sets.filter(({ load }) => load !== null);
  if (new Set(loaded.map(({ load }) => load!.reads)).size !== 1) return null;
  return loaded.reduce(heavier);
}

/** Of two sets whose loads count the same thing: the heavier, or the one with more reps. */
export const heavier = (a: DoneSet, b: DoneSet): DoneSet =>
  (b.load!.lbs - a.load!.lbs || b.reps - a.reps) > 0 ? b : a;

export interface JudgedLift {
  /** Every day, oldest first. What the lifter said was left is not read yet, so it is null. */
  readonly days: readonly LiftDay[];
  readonly restartedOn: readonly string[];
  /** The same days with the reps left, which costs a read. */
  dress(days: readonly LiftDay[]): Promise<LiftDay[]>;
}

/** A lift's days up to now, with its records marked. */
export async function judgeLift(
  reads: Reads,
  exerciseId: string,
  isEasy: IsEasy,
): Promise<JudgedLift> {
  const coupling = await reads.coupling(exerciseId);
  const efforts = new Map<string, SetHead[]>();
  const found = [...(await rowsByDay(reads, exerciseId))]
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([on, rows]): LiftDay[] => {
      const done = effortsOf(rows, coupling);
      if (done.length === 0) return [];
      efforts.set(on, done);
      const sets = done.map(setOf(reads, exerciseId, NOT_ASKED));
      const easy = rows.some(({ sessionId }) => isEasy(sessionId, on));
      const top = topSet(sets);
      const { sessionId } = done[0]!;
      const day = { on, sessionId, sets, top, bestSingle: estimateOf(top) };
      return [{ ...day, isEasy: easy, isRecord: false }];
    });
  const restartedOn = await restarts(reads, exerciseId);
  const dress = async (days: readonly LiftDay[]): Promise<LiftDay[]> => {
    const left = await repsLeftOf(
      reads,
      days.flatMap(({ on }) => efforts.get(on)!),
    );
    return days.map((day) => {
      const sets = efforts.get(day.on)!.map(setOf(reads, exerciseId, left));
      return { ...day, sets, top: topSet(sets) };
    });
  };
  return { days: withRecords(found, restartedOn), restartedOn, dress };
}

/** The days `isShown` keeps, oldest first. Records are judged against every day. */
export async function readLiftDays(
  reads: Reads,
  exerciseId: string,
  isEasy: IsEasy,
  isShown: (day: LiftDay, newer: readonly LiftDay[]) => boolean = () => true,
): Promise<LiftDay[]> {
  const { days, dress } = await judgeLift(reads, exerciseId, isEasy);
  return dress(days.filter((day, i) => isShown(day, days.slice(i + 1))));
}

async function rowsByDay(reads: Reads, exerciseId: string): Promise<Map<string, SetHead[]>> {
  const sessions = await reads.trainingSessions();
  const byDay = new Map<string, SetHead[]>();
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

function estimateOf(top: DoneSet | null): LiftDay['bestSingle'] {
  const single = top === null ? null : bestSingle(top);
  return top?.load == null || single === null ? null : { ...top.load, lbs: Math.round(single) };
}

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
