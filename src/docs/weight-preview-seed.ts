// The store seed behind `npm run dashboard:preview -- weight` (VW-1010).
//
// One synthetic lifter, every number invented: fourteen months of morning weigh-ins on most
// days. The first stretch drifts slowly up, then three weeks pass with no weigh-in, then the
// weight comes down for six months. A fat-loss phase was declared three and a half weeks ago
// and four milestones count from it. A waist measurement comes every ten days, apart from six
// weeks without one, and three air-displacement body scans on one machine, plus a row that is
// an estimate and not a test.
//
// Seven states, picked with `--state`:
// - `normal`: the history above, weighed up to today.
// - `gap`: the same history stopping five weeks ago, then one reading today. The page leads
//   with that reading and says what a trend needs.
// - `weekly`: a third lifter who weighs in once a week for ten months, losing about half a
//   pound a week, with one fortnight between two weigh-ins and one break of three weeks. No
//   day has a 7-day trend, so the weekly line carries the chart and the rates.
// - `settling`: the same history with a week off ending six days ago. The first readings back
//   sit about 4 lb over the trend before the break and ease back down, so the rates and the
//   projection are held and the chart marks the 2 weeks settling.
// - `new-phase`: a different lifter. Four months of uneven weigh-ins about every other day,
//   level until five weeks ago and rising since; a fat-loss phase declared yesterday; four
//   milestones 10 to 15% under today's weight, two of them at the same value; no waist and
//   no body fat.
// - `planned`: the `new-phase` lifter, who has also accepted the coach's default bodyweight goal
//   for the cut, so the chart draws the planned rate from the phase start (VW-1103).
// - `steady-loss`: a fourth lifter, fourteen months of loss with four body scans and a waist
//   every five days (`weight-preview-steady-loss.ts`). No phase and no milestones.
// - `empty`: nothing at all.
// - `clinic`: the `normal` history, with a clinic scale's weekly readings for four months
//   before the home scale began and a few weeks into it, reading a little over it, with a month
//   off in the middle and one reading known only to its month (VW-1101), and one more lab scan
//   known only to its month.
//
// Only readings, the phase, the milestones and (`planned`) the accepted goal are written. Every trend, rate, projection and
// milestone state on the page is the server's own, derived at read time.

import { GOAL_BAND_CONSTANTS } from '../analytics/goal-band.js';
import { localDate } from '../analytics/training-days.js';
import { steadyLossDays, steadyLossRow } from './weight-preview-steady-loss.js';
import { LOCAL_USER_ID, type NewWeightMilestone, type SessionStore } from '../store/types.js';

export const WEIGHT_PREVIEW_STATES = [
  'normal',
  'gap',
  'settling',
  'weekly',
  'new-phase',
  'planned',
  'steady-loss',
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
  /** The newest lab scan, known only to its month and naming no machine: days ago and body fat. */
  monthOnlyScan: [30, 23.6],
} as const;

/** `new-phase`: the second lifter. */
export const NEW_PHASE_PREVIEW = {
  historyDays: 120,
  risingDays: 35,
  levelLbs: 204,
  riseLbs: 6,
  phaseDaysAgo: 1,
} as const;

/** `weekly`: the third lifter. */
export const WEEKLY_PREVIEW = {
  historyDays: 301,
  startLbs: 197,
  lbsPerWeek: 0.5,
  /** Weigh-ins skipped, in days ago: one week, then two in a row. */
  skipped: [154, 84, 77],
} as const;

/** A larger, lumpier wobble for the second lifter. */
const UNEVEN = [1.4, -0.9, 2.1, -1.6, 0.3, 1.1, -2.0, 0.6, -0.4, 1.8, -1.2, 0.2, -0.7];

/** A wobble of up to about a pound, the same every run. */
const WOBBLE = [0.4, -0.3, 0.8, -0.6, 0.1, 0.5, -0.9, 0.2, -0.2, 0.7, -0.4];

/** Waist every 10 days, in inches, apart from a six-week stretch without one. */
const WAIST_EVERY_DAYS = 10;
const NO_WAIST_DAYS = { from: 130, to: 90 } as const;

/** Body scans: days ago, percent, the machine as written, and the odd note. */
const BODY_SCANS: readonly [number, number, string, string?][] = [
  [350, 27.4, 'Bod Pod, city gym'],
  [250, 26.2, 'Bod Pod, city gym', 'estimated from a home scale'],
  [160, 27.0, 'Bod Pod, city gym'],
  [60, 24.1, 'Bod Pod, city gym'],
];

const DAY_MS = 24 * 60 * 60 * 1000;

export type WeightPreviewStore = Pick<
  SessionStore,
  'putBodyMetric' | 'declareDietPhase' | 'replaceWeightMilestones' | 'putPriority' | 'putGoalTarget'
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

/** `weekly`: one weigh-in every 7 days, bar the skipped ones. */
function weeklyDays(): number[] {
  const days: number[] = [];
  for (let daysAgo = WEEKLY_PREVIEW.historyDays; daysAgo >= 0; daysAgo -= 7) {
    if (!(WEEKLY_PREVIEW.skipped as readonly number[]).includes(daysAgo)) days.push(daysAgo);
  }
  return days;
}

/** `weekly`: losing steadily, with the uneven wobble. */
export function weeklyLbs(daysAgo: number): number {
  const { historyDays, startLbs, lbsPerWeek } = WEEKLY_PREVIEW;
  const lbs = startLbs - ((historyDays - daysAgo) / 7) * lbsPerWeek;
  return Math.round((lbs + UNEVEN[(daysAgo / 7) % UNEVEN.length]) * 10) / 10;
}

function inBreak(state: WeightPreviewState, daysAgo: number): boolean {
  const { breakFrom, breakTo } = WEIGHT_PREVIEW;
  return state === 'settling' && daysAgo <= breakFrom && daysAgo >= breakTo;
}

function readingDays(state: WeightPreviewState): number[] {
  if (state === 'empty') return [];
  if (state === 'weekly') return weeklyDays();
  if (state === 'new-phase' || state === 'planned') return newPhaseDays();
  if (state === 'steady-loss') return steadyLossDays();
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

/** The waist taken that day, if one was: down about two inches over the loss, tape wobble on top. */
function waistOn(daysAgo: number): number | undefined {
  if (daysAgo % WAIST_EVERY_DAYS !== 0 || daysAgo > 360) return undefined;
  if (daysAgo > NO_WAIST_DAYS.to && daysAgo < NO_WAIST_DAYS.from) return undefined;
  const tape = WOBBLE[(daysAgo / WAIST_EVERY_DAYS) % WOBBLE.length] * 0.6;
  return Math.round((38.4 + Math.min(daysAgo, 180) / 90 + tape) * 10) / 10;
}

function bodyScanOn(daysAgo: number) {
  const found = BODY_SCANS.find(([day]) => day === daysAgo);
  if (found === undefined) return {};
  const [, bodyFatPct, measurementProtocol, note] = found;
  return {
    bodyFatPct,
    bodyFatSource: 'bodpod' as const,
    measurementProtocol,
    ...(note === undefined ? {} : { note }),
  };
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

/** A `normal`, `gap` or `settling` row: the weight, and a waist or body scan when taken. */
function normalRow(state: WeightPreviewState, daysAgo: number) {
  const waistIn = waistOn(daysAgo);
  const lbs = weightPreviewLbs(daysAgo) + settlingOverLbs(state, daysAgo);
  return {
    bodyweightLbs: Math.round(lbs * 10) / 10,
    ...(waistIn === undefined ? {} : { waistIn }),
    ...bodyScanOn(daysAgo),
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
  const [scanDaysAgo, scanPct] = CLINIC_PREVIEW.monthOnlyScan;
  await store.putBodyMetric({
    userId: LOCAL_USER_ID,
    measuredAt: new Date(now.getTime() - scanDaysAgo * DAY_MS).toISOString(),
    bodyweightLbs: weightPreviewLbs(scanDaysAgo),
    bodyFatPct: scanPct,
    bodyFatSource: 'bodpod',
    source: 'lab',
    datePrecision: 'month',
  });
  return days.length;
}

function rowFor(state: WeightPreviewState, daysAgo: number) {
  if (state === 'new-phase' || state === 'planned') return { bodyweightLbs: newPhaseLbs(daysAgo) };
  if (state === 'weekly') return { bodyweightLbs: weeklyLbs(daysAgo) };
  return state === 'steady-loss' ? steadyLossRow(daysAgo) : normalRow(state, daysAgo);
}

async function seedPhaseAndMilestones(
  store: WeightPreviewStore,
  state: WeightPreviewState,
  now: Date,
): Promise<void> {
  const newPhase = state === 'new-phase' || state === 'planned';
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

/**
 * `planned`: the bodyweight goal accepted at the coach's default for a cut, the committed edge
 * of the fat-loss band, derived the day the phase began.
 */
async function seedPlannedGoal(store: WeightPreviewStore, now: Date): Promise<void> {
  const derivedAt = new Date(now.getTime() - NEW_PHASE_PREVIEW.phaseDaysAgo * DAY_MS).toISOString();
  const startValue = newPhaseLbs(NEW_PHASE_PREVIEW.phaseDaysAgo);
  const { low, high } = GOAL_BAND_CONSTANTS.bodyweightFatLossPctPerWeek;
  const weeks = 12;
  const priority = await store.putPriority({
    id: 'preview-bodyweight',
    userId: LOCAL_USER_ID,
    horizonWeeks: weeks,
    kind: 'muscle',
    ref: 'bodyweight',
    level: 'maintain',
    declaredAt: derivedAt,
    mesosHeld: 1,
  });
  await store.putGoalTarget({
    id: 'preview-bodyweight-target',
    priorityId: priority.id,
    metric: 'bodyweight',
    startValue,
    startMeasuredAt: derivedAt,
    bandLowPctPerWeek: low,
    bandHighPctPerWeek: high,
    committedValue: startValue * (1 + (low * weeks) / 100),
    stretchValue: startValue * (1 + (high * weeks) / 100),
    basis: 'rp_ramp',
    infoLevel: 'ramp',
    tierUsed: 'intermediate',
    tierProvisional: false,
    dietPhaseAtDerivation: 'fat-loss',
    acceptedBy: 'user',
    acknowledgedStretch: false,
    derivedAt,
    endsAt: new Date(Date.parse(derivedAt) + weeks * 7 * DAY_MS).toISOString(),
  });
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
      ...rowFor(state, daysAgo),
    });
  }
  if (state !== 'steady-loss') await seedPhaseAndMilestones(store, state, now);
  if (state === 'clinic') await seedClinicReadings(store, now);
  if (state === 'planned') await seedPlannedGoal(store, now);
  return { weighIns: days.length };
}
