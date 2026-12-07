// The store seed behind `npm run dashboard:preview -- weight` (VW-1010, V1).
//
// One synthetic lifter, every number invented: ten weeks of morning weigh-ins on most days,
// drifting slowly down with a day-to-day wobble, a fat-loss phase declared three and a half
// weeks ago, and three milestones, one of each kind, counted from the phase start.
//
// Three states, picked with `--state`:
// - `normal`: the history above, weighed up to today.
// - `gap`: the same history stopping five weeks ago, then one reading today. The page leads
//   with that reading and says what a trend needs.
// - `empty`: nothing at all.
//
// Only readings, the phase and the milestones are written. Every trend, rate and milestone
// state on the page is the server's own, derived at read time.

import { localDate } from '../analytics/training-days.js';
import { LOCAL_USER_ID, type SessionStore } from '../store/types.js';

export const WEIGHT_PREVIEW_STATES = ['normal', 'gap', 'empty'] as const;
export type WeightPreviewState = (typeof WEIGHT_PREVIEW_STATES)[number];

/** The invented lifter. */
export const WEIGHT_PREVIEW = {
  historyDays: 70,
  phaseDaysAgo: 24,
  startLbs: 186.4,
  lossLbsPerWeek: 0.4,
  /** `gap`: the last reading before the gap, in days ago. */
  gapEndsDaysAgo: 35,
} as const;

/** A wobble of up to about a pound, the same every run. */
const WOBBLE = [0.4, -0.3, 0.8, -0.6, 0.1, 0.5, -0.9, 0.2, -0.2, 0.7, -0.4];

const DAY_MS = 24 * 60 * 60 * 1000;

export type WeightPreviewStore = Pick<
  SessionStore,
  'putBodyMetric' | 'declareDietPhase' | 'replaceWeightMilestones'
>;

export function weightPreviewState(name: string): WeightPreviewState {
  const found = WEIGHT_PREVIEW_STATES.find((state) => state === name);
  if (found === undefined) {
    throw new Error(`unknown --state ${name}; known: ${WEIGHT_PREVIEW_STATES.join(', ')}`);
  }
  return found;
}

/** The invented reading `daysAgo` days back, one decimal like a bathroom scale. */
export function weightPreviewLbs(daysAgo: number): number {
  const { historyDays, startLbs, lossLbsPerWeek } = WEIGHT_PREVIEW;
  const drift = ((historyDays - daysAgo) / 7) * lossLbsPerWeek;
  return Math.round((startLbs - drift + WOBBLE[daysAgo % WOBBLE.length]) * 10) / 10;
}

/** Most days, not every one: one day in five has no weigh-in. */
function weighsIn(daysAgo: number): boolean {
  return daysAgo % 5 !== 3;
}

function readingDays(state: WeightPreviewState): number[] {
  if (state === 'empty') return [];
  const days: number[] = [];
  const last = state === 'gap' ? WEIGHT_PREVIEW.gapEndsDaysAgo : 0;
  for (let daysAgo = WEIGHT_PREVIEW.historyDays; daysAgo >= last; daysAgo--) {
    if (weighsIn(daysAgo)) days.push(daysAgo);
  }
  if (state === 'gap') days.push(0);
  return days;
}

async function seedPhaseAndMilestones(store: WeightPreviewStore, now: Date): Promise<void> {
  const phaseStart = new Date(now.getTime() - WEIGHT_PREVIEW.phaseDaysAgo * DAY_MS);
  await store.declareDietPhase({
    userId: LOCAL_USER_ID,
    phase: 'fat-loss',
    startedAt: phaseStart.toISOString(),
    declaredAt: phaseStart.toISOString(),
  });
  const startsOn = localDate(phaseStart.toISOString());
  await store.replaceWeightMilestones(
    LOCAL_USER_ID,
    [
      { kind: 'trend_at_or_below', valueLbs: 182, startsOn },
      { kind: 'reading_below', valueLbs: 183, startsOn },
      { kind: 'held_below', valueLbs: 185, startsOn, windowDays: 28, minReadings: 16 },
    ],
    phaseStart.toISOString(),
  );
}

/** Seed one state into a fresh store. Returns how many weigh-ins it wrote. */
export async function seedWeightPreview(
  store: WeightPreviewStore,
  state: WeightPreviewState,
  now: Date,
): Promise<{ weighIns: number }> {
  if (state === 'empty') return { weighIns: 0 };
  const days = readingDays(state);
  for (const daysAgo of days) {
    await store.putBodyMetric({
      userId: LOCAL_USER_ID,
      measuredAt: new Date(now.getTime() - daysAgo * DAY_MS).toISOString(),
      bodyweightLbs: weightPreviewLbs(daysAgo),
    });
  }
  await seedPhaseAndMilestones(store, now);
  return { weighIns: days.length };
}
