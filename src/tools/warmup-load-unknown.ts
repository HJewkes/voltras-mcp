// Whether `plan.warmup_ramp` may build from the planned working load today (VW-1056).
//
// It may not inside a return window, nor for a lift with no logged working load: there the
// ramp climbs from a feeler set instead (`analytics/feeler-ramp.ts`). This reads the owner's
// training days and declared break by the same rule as `plan.next_workout`, the reps-in-reserve
// floor for the window's week, and the one load the plan lets seed a feeler: a short or medium
// break's scaled load from the lift's last working load before the break.

import { localMidnightIso, readTrainingDaysMatching } from '../analytics/training-days.js';
import {
  daysBetween,
  lastClosedBreak,
  selectReEntry,
  type ReEntryRead,
} from '../analytics/re-entry.js';
import { profileBreakDays } from '../analytics/re-entry-window.js';
import { FEELER_DEFAULT_TOP_SET_RIR } from '../analytics/feeler-ramp.js';
import { LOCAL_USER_ID, type SessionStore } from '../store/types.js';
import { reEntryLoad } from './re-entry-read.js';
import { readTopWorkingLoadBefore } from './return-load.js';

export type LoadUnknownStore = Pick<
  SessionStore,
  | 'listTrainingDayInstants'
  | 'getTrainingProfile'
  | 'getMostRecentSessionIdForExercise'
  | 'getSetsForSession'
>;

export interface LoadUnknown {
  readonly why: 'return_window' | 'no_history';
  /** One plain sentence on why the planned load is not used. */
  readonly sentence: string;
  readonly topSetRir: number;
  /** The window load a feeler may start from: present only for a short or medium break. */
  readonly windowLoad: { readonly loadLbs: number; readonly source: string } | null;
}

/** The training day the open window started on; today while the break is still open. */
function firstDayBack(read: ReEntryRead, trainingDays: readonly string[], today: string): string {
  if (read.phase === 'in_gap') return today;
  return lastClosedBreak(trainingDays)?.endsOn ?? trainingDays[0] ?? today;
}

function windowRir(read: ReEntryRead, dayOne: string, today: string): number {
  const floor = read.rule?.value.rirFloor?.value;
  if (floor === undefined) return FEELER_DEFAULT_TOP_SET_RIR.value;
  return daysBetween(dayOne, today) < 7 ? floor.week1 : floor.week2;
}

async function readWindowLoad(
  store: LoadUnknownStore,
  read: ReEntryRead,
  exerciseId: string,
  dayOne: string,
): Promise<LoadUnknown['windowLoad']> {
  if (read.band !== 'short' && read.band !== 'medium') return null;
  const before = localMidnightIso(dayOne);
  const lastLoad = await readTopWorkingLoadBefore(store, exerciseId, before);
  if (lastLoad === undefined) return null;
  const scaled = reEntryLoad(read.band, lastLoad);
  const factor = Math.round(scaled.loadFactor * 100) / 100;
  return {
    loadLbs: scaled.loadLbs,
    source: `${factor} x the last working load of ${lastLoad} lb; ${scaled.source}`,
  };
}

async function readWindow(
  store: LoadUnknownStore,
  exerciseId: string,
  today: string,
  nowIso: string,
): Promise<LoadUnknown | null> {
  const trainingDays = await readTrainingDaysMatching(store, { to: nowIso });
  const declared = profileBreakDays(await store.getTrainingProfile(LOCAL_USER_ID));
  const read = selectReEntry({ trainingDays, today, declaredBreakDays: declared });
  if (read.rule === null) return null;
  const dayOne = firstDayBack(read, trainingDays, today);
  return {
    why: 'return_window',
    sentence: `A ${read.band}-break return window is open, so the planned load is not used.`,
    topSetRir: windowRir(read, dayOne, today),
    windowLoad: await readWindowLoad(store, read, exerciseId, dayOne),
  };
}

/** Why the planned load cannot seed today's ramp, or `null` when it can. */
export async function readLoadUnknown(
  store: LoadUnknownStore,
  exerciseId: string,
  today: string,
  nowIso: string,
): Promise<LoadUnknown | null> {
  const window = await readWindow(store, exerciseId, today, nowIso);
  if (window !== null) return window;
  if ((await readTopWorkingLoadBefore(store, exerciseId, nowIso)) !== undefined) return null;
  return {
    why: 'no_history',
    sentence: 'No working load is logged for this lift, so the planned load is not used.',
    topSetRir: FEELER_DEFAULT_TOP_SET_RIR.value,
    windowLoad: null,
  };
}
