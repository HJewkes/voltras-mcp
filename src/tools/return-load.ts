// The load a returning lifter's fresh basis is held to or climbs by (VW-988).
//
// `plan.suggest_progression` reads a stale basis itself (VW-907). This is the case after it: the
// lift was trained since the break, so its basis is a light session from the return window. Inside
// that window the load stays at the window load; after it, the climb-back ramp's week sets it. Both
// scale from the lift's last working load before the break, read here from the store. A ramp week
// also carries the gate the return sessions' own check-in ratings set (VW-993).

import {
  lastClosedBreak,
  returnStepGate,
  selectReEntry,
  selectReturnRamp,
  type ReturnRamp,
  type ReturnSessionRating,
  type ReturnStepGate,
} from '../analytics/re-entry.js';
import {
  localDate,
  localMidnightIso,
  readTrainingDaysMatching,
} from '../analytics/training-days.js';
import { openLiftGap, type LiftDay, type LiftGap } from '../analytics/lift-gap.js';
import { profileBreakDays } from '../analytics/re-entry-window.js';
import { CheckinScaleValue } from '../schemas/session.js';
import { scopeSessionSetsToExerciseId, scopeSetsToLifter } from '../store/set-scope.js';
import { LOCAL_USER_ID, type SessionStore, type StoredSelfReport } from '../store/types.js';
import { selectWorkingSets } from '../store/working-sets.js';
import { reEntryLoad, type StaleBasisReEntry } from './re-entry-read.js';

export type ReturnLoad =
  | { readonly kind: 'window'; readonly reEntry: StaleBasisReEntry }
  | { readonly kind: 'ramp'; readonly ramp: ReturnRamp; readonly stepGate: ReturnStepGate };

/** `none`: no return is in force. `no_load`: one is, and nothing says how heavy it may be. */
export type ReturnState = ReturnLoad | { readonly kind: 'none' } | { readonly kind: 'no_load' };

/** The day a load is judged for. A session done today earns the load of the next one. */
export type LoadFor = 'today' | 'next_day';

type ReturnLoadStore = Pick<
  SessionStore,
  | 'listTrainingDayInstants'
  | 'getMostRecentSessionIdForExercise'
  | 'getSetsForSession'
  | 'getSelfReportsForUser'
>;

/**
 * The owner's return load for one lift today, or `null` when no window or ramp is in force, or the
 * lift has no working load from before the break to scale.
 */
export async function readReturnLoad(
  store: ReturnLoadStore,
  exerciseId: string,
  today: string,
  nowIso: string,
  loadFor: LoadFor = 'today',
): Promise<ReturnLoad | null> {
  const trainingDays = await readTrainingDaysMatching(store, { to: nowIso });
  return readFromDays(store, exerciseId, trainingDays, today, nowIso, loadFor);
}

/**
 * The same read for a caller that is about to offer a load, where "no return" and "a return with
 * no load known" must not look alike. An open break, a long one, a declared one, and a window or
 * ramp for a lift with no load from before the break all read `no_load`.
 */
export async function readReturnState(
  store: ReturnLoadStore & Pick<SessionStore, 'getTrainingProfile'>,
  exerciseId: string,
  today: string,
  nowIso: string,
): Promise<ReturnState> {
  const trainingDays = await readTrainingDaysMatching(store, { to: nowIso });
  const load = await readFromDays(store, exerciseId, trainingDays, today, nowIso, 'today');
  if (load !== null) return load;
  const declaredBreakDays = profileBreakDays(await store.getTrainingProfile(LOCAL_USER_ID));
  const read = selectReEntry({ trainingDays, today, declaredBreakDays });
  // The ramp's dates do not depend on the load, so any load shows whether one is running.
  const isRamp = selectReturnRamp({ trainingDays, today, preBreakLoadLbs: 1 }) !== null;
  return { kind: read.rule !== null || isRamp ? 'no_load' : 'none' };
}

async function readFromDays(
  store: ReturnLoadStore,
  exerciseId: string,
  trainingDays: readonly string[],
  today: string,
  nowIso: string,
  loadFor: LoadFor,
): Promise<ReturnLoad | null> {
  const closed = lastClosedBreak(trainingDays);
  if (closed === null) return null;
  const preBreakLoadLbs = await readTopWorkingLoadBefore(
    store,
    exerciseId,
    localMidnightIso(closed.endsOn),
  );
  if (preBreakLoadLbs === undefined) return null;
  const read = selectReEntry({ trainingDays, today });
  if (read.phase === 'returning' && (read.band === 'short' || read.band === 'medium')) {
    return { kind: 'window', reEntry: reEntryLoad(read.band, preBreakLoadLbs) };
  }
  const ramp = selectReturnRamp({ trainingDays, today, preBreakLoadLbs });
  if (ramp === null) return null;
  const stepGate = await readStepGate(store, closed.endsOn, today, nowIso, loadFor);
  return { kind: 'ramp', ramp, stepGate };
}

/** A lift still short of the load from before it was left out, and what its ratings say. */
export interface LiftGapRead {
  readonly gap: LiftGap;
  readonly stepGate: ReturnStepGate;
}

/** The owner's open gap on one lift (VW-1207), judged by the sessions `history` leaves in. */
export async function readLiftGap(
  store: Pick<SessionStore, 'listOwnerWorkingLoads' | 'getSelfReportsForUser'>,
  exerciseId: string,
  today: string,
  nowIso: string,
  {
    loadFor = 'today',
    ...history
  }: { loadFor?: LoadFor; startedBefore?: string; excludeSessionIds?: readonly string[] } = {},
): Promise<LiftGapRead | null> {
  const rows = await store.listOwnerWorkingLoads({ userId: LOCAL_USER_ID, exerciseId, ...history });
  const topLoads = new Map<string, number | undefined>();
  for (const { endedAt, weightLbs } of rows) {
    const day = localDate(endedAt);
    const top = topLoads.get(day);
    topLoads.set(day, weightLbs === undefined ? top : Math.max(weightLbs, top ?? 0));
  }
  const days: LiftDay[] = [...topLoads].map(([day, topLoadLbs]) => ({ day, topLoadLbs }));
  const gap = openLiftGap(days);
  if (gap === null) return null;
  return { gap, stepGate: await readStepGate(store, gap.endsOn, today, nowIso, loadFor) };
}

/**
 * Whether the owner's ratings since the first day back let a step go up. Today's load is judged by
 * the days before it, so a rating given today may add a hold but never lift one (VW-1211).
 */
async function readStepGate(
  store: Pick<SessionStore, 'getSelfReportsForUser'>,
  firstDayBack: string,
  today: string,
  nowIso: string,
  loadFor: LoadFor,
): Promise<ReturnStepGate> {
  const reports = await store.getSelfReportsForUser({
    userId: LOCAL_USER_ID,
    from: localMidnightIso(firstDayBack),
    to: nowIso,
    kind: 'checkin',
  });
  const withToday = returnStepGate(ratingsBySession(reports), today);
  if (loadFor === 'next_day') return withToday;
  const earlier = reports.filter((report) => localDate(report.recordedAt) < today);
  const beforeToday = returnStepGate(ratingsBySession(earlier), today);
  if (beforeToday.kind === 'step') return withToday;
  return withToday.kind === 'hold' && withToday.dropSet ? withToday : beforeToday;
}

/** One rating per session, oldest first. */
function ratingsBySession(reports: readonly StoredSelfReport[]): ReturnSessionRating[] {
  const bySession = new Map<string, ReturnSessionRating>();
  for (const report of reports) {
    if (report.sessionId === undefined) continue;
    const rating = bySession.get(report.sessionId) ?? { on: localDate(report.recordedAt) };
    bySession.set(report.sessionId, withAnswer(rating, report));
  }
  return [...bySession.values()];
}

/** `rating` with `report`'s answer in place of an earlier one for the same code. */
function withAnswer(rating: ReturnSessionRating, report: StoredSelfReport): ReturnSessionRating {
  const on = localDate(report.recordedAt);
  if (report.questionCode === 'feel') {
    const feel = report.valueNum ?? Number(report.valueText);
    return Number.isInteger(feel) ? { ...rating, on, feel } : rating;
  }
  if (report.questionCode === 'soreness') {
    const soreness = CheckinScaleValue.safeParse(report.valueText);
    return soreness.success ? { ...rating, on, soreness: soreness.data } : rating;
  }
  return rating;
}

/** The top working load of the lift's last owner session started before `beforeIso`. */
export async function readTopWorkingLoadBefore(
  store: Pick<SessionStore, 'getMostRecentSessionIdForExercise' | 'getSetsForSession'>,
  exerciseId: string,
  beforeIso: string,
): Promise<number | undefined> {
  const sessionId = await store.getMostRecentSessionIdForExercise({
    userId: LOCAL_USER_ID,
    exerciseId,
    startedBefore: beforeIso,
  });
  if (sessionId === null) return undefined;
  const ownerSets = scopeSetsToLifter(await store.getSetsForSession(sessionId), undefined);
  const loads = selectWorkingSets(scopeSessionSetsToExerciseId(ownerSets, exerciseId))
    .map((set) => set.weightLbs)
    .filter((weight): weight is number => weight !== undefined);
  return loads.length > 0 ? Math.max(...loads) : undefined;
}
