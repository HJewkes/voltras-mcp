// The store seed behind `npm run dashboard:preview -- weight` (VW-1010).
//
// One synthetic lifter, every number invented: fourteen months of morning weigh-ins on most
// days. The first stretch drifts slowly up, then three weeks pass with no weigh-in, then the
// weight comes down for six months. A fat-loss phase was declared three and a half weeks ago
// and four milestones count from it. A waist measurement comes about once a month, and body
// fat from two sources: a home bioimpedance scale every six weeks or so and two lab scans.
//
// Three states, picked with `--state`:
// - `normal`: the history above, weighed up to today.
// - `gap`: the same history stopping five weeks ago, then one reading today. The page leads
//   with that reading and says what a trend needs.
// - `empty`: nothing at all.
//
// Only readings, the phase and the milestones are written. Every trend, rate, projection and
// milestone state on the page is the server's own, derived at read time.

import type { BodyFatSource } from '../analytics/body-fat-sources.js';
import { localDate } from '../analytics/training-days.js';
import { LOCAL_USER_ID, type SessionStore } from '../store/types.js';

export const WEIGHT_PREVIEW_STATES = ['normal', 'gap', 'empty'] as const;
export type WeightPreviewState = (typeof WEIGHT_PREVIEW_STATES)[number];

/** The invented lifter. */
export const WEIGHT_PREVIEW = {
  historyDays: 420,
  /** The weigh-in pause: no reading from `gapFrom` to `gapTo` days ago. */
  gapFrom: 199,
  gapTo: 179,
  phaseDaysAgo: 24,
  /** `gap`: the last reading before the gap, in days ago. */
  gapEndsDaysAgo: 35,
} as const;

/** A wobble of up to about a pound, the same every run. */
const WOBBLE = [0.4, -0.3, 0.8, -0.6, 0.1, 0.5, -0.9, 0.2, -0.2, 0.7, -0.4];

/** Waist every 30 days, in inches. */
const WAIST_EVERY_DAYS = 30;

/** Body fat: days ago, percent, source. */
const BODY_FAT: readonly [number, number, BodyFatSource][] = [
  [300, 27.9, 'consumer_bia'],
  [255, 28.3, 'consumer_bia'],
  [240, 29.4, 'dexa'],
  [210, 28.0, 'consumer_bia'],
  [165, 27.6, 'consumer_bia'],
  [120, 26.8, 'consumer_bia'],
  [75, 26.1, 'consumer_bia'],
  [60, 27.2, 'dexa'],
  [30, 25.4, 'consumer_bia'],
];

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

/** The weight under the wobble: up slowly before the pause, then down. */
function driftLbs(daysAgo: number): number {
  if (daysAgo > WEIGHT_PREVIEW.gapFrom) return 196 + ((420 - daysAgo) / 7) * 0.12;
  return 199.5 - ((178 - daysAgo) / 7) * 0.55;
}

/** The invented reading `daysAgo` days back, one decimal like a bathroom scale. */
export function weightPreviewLbs(daysAgo: number): number {
  return Math.round((driftLbs(daysAgo) + WOBBLE[daysAgo % WOBBLE.length]) * 10) / 10;
}

/** Most days, not every one: one day in five has no weigh-in, and none in the pause. */
function weighsIn(daysAgo: number): boolean {
  const inPause = daysAgo <= WEIGHT_PREVIEW.gapFrom && daysAgo >= WEIGHT_PREVIEW.gapTo;
  return daysAgo % 5 !== 3 && !inPause;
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

/** The waist taken that day, if one was: down about two inches over the loss. */
function waistOn(daysAgo: number): number | undefined {
  if (daysAgo % WAIST_EVERY_DAYS !== 0 || daysAgo > 360) return undefined;
  return Math.round((38.4 + Math.min(daysAgo, 180) / 90) * 10) / 10;
}

function bodyFatOn(daysAgo: number) {
  const found = BODY_FAT.find(([day]) => day === daysAgo);
  return found === undefined ? {} : { bodyFatPct: found[1], bodyFatSource: found[2] };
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
      { kind: 'trend_at_or_below', valueLbs: 183, startsOn },
      { kind: 'trend_at_or_below', valueLbs: 180, startsOn },
      { kind: 'reading_below', valueLbs: 186, startsOn },
      { kind: 'held_below', valueLbs: 187, startsOn, windowDays: 28, minReadings: 16 },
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
    const waistIn = waistOn(daysAgo);
    await store.putBodyMetric({
      userId: LOCAL_USER_ID,
      measuredAt: new Date(now.getTime() - daysAgo * DAY_MS).toISOString(),
      bodyweightLbs: weightPreviewLbs(daysAgo),
      ...(waistIn === undefined ? {} : { waistIn }),
      ...bodyFatOn(daysAgo),
    });
  }
  await seedPhaseAndMilestones(store, now);
  return { weighIns: days.length };
}
