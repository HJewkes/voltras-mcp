// The store seed behind `npm run dashboard:preview -- weight` (VW-1010).
//
// One synthetic lifter, every number invented: fourteen months of morning weigh-ins on most
// days. The first stretch drifts slowly up, then three weeks pass with no weigh-in, then the
// weight comes down for six months. A fat-loss phase was declared three and a half weeks ago
// and four milestones count from it. A waist measurement comes about once a month, and body
// fat from two sources: a home bioimpedance scale every six weeks or so and two lab scans.
//
// Four states, picked with `--state`:
// - `normal`: the history above, weighed up to today.
// - `gap`: the same history stopping five weeks ago, then one reading today. The page leads
//   with that reading and says what a trend needs.
// - `settling`: the same history with a week off ending six days ago. The first readings back
//   sit about 4 lb over the trend before the break and ease back down, so the rates and the
//   projection are held and the chart marks the 2 weeks settling.
// - `new-phase`: a different lifter. Four months of uneven weigh-ins about every other day,
//   level until five weeks ago and rising since; a fat-loss phase declared yesterday; four
//   milestones 10 to 15% under today's weight, two of them at the same value; no waist and
//   no body fat.
// - `empty`: nothing at all.
// - `clinic`: the `normal` history, with a clinic scale's weekly readings for four months
//   before the home scale began and a few weeks into it, reading a little over it, with a month
//   off in the middle and one reading known only to its month (VW-1101).
//
// Only readings, the phase and the milestones are written. Every trend, rate, projection and
// milestone state on the page is the server's own, derived at read time.

import type { BodyFatSource } from '../analytics/body-fat-sources.js';
import { localDate } from '../analytics/training-days.js';
import { LOCAL_USER_ID, type NewWeightMilestone, type SessionStore } from '../store/types.js';

export const WEIGHT_PREVIEW_STATES = [
  'normal',
  'gap',
  'settling',
  'new-phase',
  'empty',
  'clinic',
] as const;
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
  /** `settling`: no reading from `breakFrom` to `breakTo` days ago. */
  breakFrom: 13,
  breakTo: 7,
  /** `settling`: how far the first reading back sits over the drift, easing to 1 lb today. */
  backOverLbs: 4,
} as const;

/** `clinic`: a clinic scale's weekly readings, in days ago, and the one with a month-only date. */
export const CLINIC_PREVIEW = {
  firstDaysAgo: 540,
  lastDaysAgo: 400,
  /** No clinic visit from `breakFrom` to `breakTo` days ago. */
  breakFrom: 480,
  breakTo: 450,
  monthOnlyDaysAgo: 465,
  /** How far the clinic scale reads over the home scale's drift. */
  overLbs: 2.5,
} as const;

/** `new-phase`: the second lifter. */
export const NEW_PHASE_PREVIEW = {
  historyDays: 120,
  risingDays: 35,
  levelLbs: 204,
  riseLbs: 6,
  phaseDaysAgo: 1,
} as const;

/** A larger, lumpier wobble for the second lifter. */
const UNEVEN = [1.4, -0.9, 2.1, -1.6, 0.3, 1.1, -2.0, 0.6, -0.4, 1.8, -1.2, 0.2, -0.7];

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

/** `new-phase`: level, then rising over the last five weeks. */
export function newPhaseLbs(daysAgo: number): number {
  const { risingDays, levelLbs, riseLbs } = NEW_PHASE_PREVIEW;
  const rise = daysAgo >= risingDays ? 0 : ((risingDays - daysAgo) / risingDays) * riseLbs;
  return Math.round((levelLbs + rise + UNEVEN[daysAgo % UNEVEN.length]) * 10) / 10;
}

/** `new-phase`: about every other day, with the odd extra one. */
function newPhaseDays(): number[] {
  const days: number[] = [];
  for (let daysAgo = NEW_PHASE_PREVIEW.historyDays; daysAgo >= 0; daysAgo--) {
    if (daysAgo % 2 === 0 || daysAgo % 9 === 5) days.push(daysAgo);
  }
  return days;
}

function inBreak(state: WeightPreviewState, daysAgo: number): boolean {
  const { breakFrom, breakTo } = WEIGHT_PREVIEW;
  return state === 'settling' && daysAgo <= breakFrom && daysAgo >= breakTo;
}

function readingDays(state: WeightPreviewState): number[] {
  if (state === 'empty') return [];
  if (state === 'new-phase') return newPhaseDays();
  const days: number[] = [];
  const last = state === 'gap' ? WEIGHT_PREVIEW.gapEndsDaysAgo : 0;
  for (let daysAgo = WEIGHT_PREVIEW.historyDays; daysAgo >= last; daysAgo--) {
    if (weighsIn(daysAgo) && !inBreak(state, daysAgo)) days.push(daysAgo);
  }
  if (state === 'gap') days.push(0);
  return days;
}

/** `settling`: the lift over the drift after the break, easing from 4 lb to 1 lb today. */
function settlingOverLbs(state: WeightPreviewState, daysAgo: number): number {
  const backOn = WEIGHT_PREVIEW.breakTo - 1;
  if (state !== 'settling' || daysAgo > backOn) return 0;
  return 1 + ((WEIGHT_PREVIEW.backOverLbs - 1) * daysAgo) / backOn;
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

/** `new-phase`: 10 to 15% under today's level, two at one value. */
function newPhaseMilestones(startsOn: string): NewWeightMilestone[] {
  return [
    { kind: 'held_below', valueLbs: 189, startsOn, windowDays: 28, minReadings: 16 },
    { kind: 'trend_at_or_below', valueLbs: 185, startsOn },
    { kind: 'reading_below', valueLbs: 185, startsOn },
    { kind: 'trend_at_or_below', valueLbs: 179, startsOn },
  ];
}

function normalMilestones(startsOn: string): NewWeightMilestone[] {
  return [
    { kind: 'trend_at_or_below', valueLbs: 183, startsOn },
    { kind: 'trend_at_or_below', valueLbs: 180, startsOn },
    { kind: 'reading_below', valueLbs: 186, startsOn },
    { kind: 'held_below', valueLbs: 187, startsOn, windowDays: 28, minReadings: 16 },
  ];
}

/** A `normal`, `gap` or `settling` row: the weight, and a waist or body fat when taken. */
function normalRow(state: WeightPreviewState, daysAgo: number) {
  const waistIn = waistOn(daysAgo);
  const lbs = weightPreviewLbs(daysAgo) + settlingOverLbs(state, daysAgo);
  return {
    bodyweightLbs: Math.round(lbs * 10) / 10,
    ...(waistIn === undefined ? {} : { waistIn }),
    ...bodyFatOn(daysAgo),
  };
}

/** `clinic`: the clinic scale's weekly readings, before and into the home history. */
async function seedClinicReadings(store: WeightPreviewStore, now: Date): Promise<number> {
  const { firstDaysAgo, lastDaysAgo, breakFrom, breakTo, monthOnlyDaysAgo, overLbs } =
    CLINIC_PREVIEW;
  const days: number[] = [];
  for (let daysAgo = firstDaysAgo; daysAgo >= lastDaysAgo; daysAgo -= 7) {
    if (daysAgo > breakFrom || daysAgo < breakTo) days.push(daysAgo);
  }
  days.push(monthOnlyDaysAgo);
  for (const daysAgo of days) {
    const earlier = 196 + ((420 - daysAgo) / 7) * 0.12;
    await store.putBodyMetric({
      userId: LOCAL_USER_ID,
      measuredAt: new Date(now.getTime() - daysAgo * DAY_MS).toISOString(),
      bodyweightLbs: Math.round((earlier + overLbs + WOBBLE[daysAgo % WOBBLE.length]) * 10) / 10,
      source: 'clinic_scale',
      ...(daysAgo === monthOnlyDaysAgo ? { datePrecision: 'month' as const } : {}),
    });
  }
  return days.length;
}

async function seedPhaseAndMilestones(
  store: WeightPreviewStore,
  state: WeightPreviewState,
  now: Date,
): Promise<void> {
  const newPhase = state === 'new-phase';
  const daysAgo = newPhase ? NEW_PHASE_PREVIEW.phaseDaysAgo : WEIGHT_PREVIEW.phaseDaysAgo;
  const phaseStart = new Date(now.getTime() - daysAgo * DAY_MS);
  await store.declareDietPhase({
    userId: LOCAL_USER_ID,
    phase: 'fat-loss',
    startedAt: phaseStart.toISOString(),
    declaredAt: phaseStart.toISOString(),
  });
  const startsOn = localDate(phaseStart.toISOString());
  await store.replaceWeightMilestones(
    LOCAL_USER_ID,
    newPhase ? newPhaseMilestones(startsOn) : normalMilestones(startsOn),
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
      ...(state === 'new-phase'
        ? { bodyweightLbs: newPhaseLbs(daysAgo) }
        : normalRow(state, daysAgo)),
    });
  }
  await seedPhaseAndMilestones(store, state, now);
  if (state === 'clinic') await seedClinicReadings(store, now);
  return { weighIns: days.length };
}
