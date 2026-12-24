// Whether a guarded return window is open today, and which modes it holds back (VW-978, VW-1024).
//
// Kept out of the tools layer so the set-start seam in `src/state/` can read it too: the guard
// refuses with it, and the coach notice for a set the server did not start reports with it. Both
// read the same rule as `plan.next_workout`, so they never disagree about an open window.

import type { StoredTrainingProfile, SessionStore } from '../store/types.js';
import { LOCAL_USER_ID } from '../store/types.js';
import { declaredBreakDays, selectReEntry, type BreakBand, type ReEntryRead } from './re-entry.js';
import { readTrainingDaysMatching, todayLocal, type TrainingDayStore } from './training-days.js';

/** The bands whose window holds back maximal and overloaded work; `short` only trims the load. */
const GUARDED_BANDS: ReadonlySet<BreakBand> = new Set(['medium', 'long']);

/**
 * The modes whose work is held back like a max test: isokinetic effort has no weight to cap it,
 * and an isometric hold is the same pull `isometric.measure_max` runs.
 */
const MAX_TEST_MODES: ReadonlySet<string> = new Set(['Isokinetic', 'Isometric']);

export type ReEntryWindowStore = TrainingDayStore & Pick<SessionStore, 'getTrainingProfile'>;

/** True for a mode name whose work the return window holds back. An unknown mode is not. */
export function isMaxTestMode(modeName: string | undefined): boolean {
  return modeName !== undefined && MAX_TEST_MODES.has(modeName);
}

/**
 * The declared return break, in days, a profile hands the rule; absent when none was declared.
 * Only `returnBreakMonths`: `lastBreakMonths` describes a break before the current stretch of
 * training, so a lifter who trained steadily since it is not returning now.
 */
export function profileBreakDays(
  profile: Pick<StoredTrainingProfile, 'returnBreakMonths'> | null | undefined,
): number | undefined {
  const months = profile?.returnBreakMonths;
  return months === undefined ? undefined : declaredBreakDays(months);
}

/** The last day of an open guarded window, or `null` when none is open `today`. */
export function guardedWindowEnd(read: ReEntryRead, today: string): string | null {
  if (read.rule === null || !GUARDED_BANDS.has(read.band)) return null;
  const { windowEndsOn } = read;
  return windowEndsOn !== null && today <= windowEndsOn ? windowEndsOn : null;
}

/**
 * The last day of the guarded window open today for `lifter`, or `null`; `undefined` is the
 * owner. The owner's declared break counts too (VW-1003); a guest has no profile.
 */
export async function openReEntryWindowEnd(
  store: ReEntryWindowStore,
  lifter: string | undefined,
): Promise<string | null> {
  const today = todayLocal();
  const trainingDays = await readTrainingDaysMatching(store, {
    to: new Date().toISOString(),
    ...(lifter !== undefined ? { lifter } : {}),
  });
  const declared =
    lifter === undefined
      ? profileBreakDays(await store.getTrainingProfile(LOCAL_USER_ID))
      : undefined;
  const read = selectReEntry({ trainingDays, today, declaredBreakDays: declared });
  return guardedWindowEnd(read, today);
}
