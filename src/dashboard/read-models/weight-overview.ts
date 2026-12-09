/**
 * The `#/weight` page's read model (VW-1010): where the weight is, which way it has moved
 * over 4 and 8 weeks, how many weigh-ins the last 28 days hold, the declared phase, each
 * milestone with its state, and the series the charts draw: the counted readings, the trend
 * broken at gaps, the projection (half the 8-week rate, inside a band from the lifter's own
 * past misses), the change each week, the waist with its 4-week mean, and body-scan tests as fat and lean
 * mass.
 *
 * Where there is no 7-day trend, weekly weigh-ins get a line of their own: each the mean of it
 * and the one before, at most 16 days apart on one scale family. With 4 of its points in the
 * span, a rate is read from it and says so; a daily rate always wins where there is one.
 *
 * After 5 or more days between weigh-ins, the first readings back often sit well off the
 * trend and mostly settle within weeks, so for 14 days from the first one back the rates and
 * the projection are held: a rate says so instead of giving a number, and the chart marks the
 * window. The dots and the trend are drawn as always.
 *
 * Nothing here judges a reading. The trend is `daily-weight.ts`'s 7-day mean and the
 * milestones are `weight-milestones.ts`'s rules; this module only asks them about given days.
 * A change carries no direction word and no verdict: the page says "up" or "down" in the
 * same words and colour either way.
 *
 * PURE apart from {@link readWeightOverview}. `today` is a LOCAL calendar day.
 */
import { localDate, localMidnightIso } from '../../analytics/training-days.js';
import {
  trendWeight,
  TREND_WEIGHT_WINDOW_DAYS,
  type SourcedWeightReading,
  type TrendWeight,
} from '../../analytics/daily-weight.js';
import {
  HELD_BELOW_DEFAULT_WINDOW_DAYS,
  weightMilestoneState,
  type WeightMilestoneState,
} from '../../analytics/weight-milestones.js';
import {
  projectedCrossing,
  weightProjection,
  type DayValue,
  type ProjectedCrossing,
  type WeightProjection,
} from '../../analytics/weight-projection.js';
import { PHASE_FLAT_DAYS } from '../../analytics/projection-misses.js';
import { addDays } from '../../plan/block-calendar.js';
import {
  LOCAL_USER_ID,
  type SessionStore,
  type StoredDietPhase,
  type StoredGoalTarget,
  type StoredWeightMilestone,
} from '../../store/types.js';
import { labMasses, type LabMasses } from './lab-masses.js';
import {
  clinicRuns,
  countedReadings,
  dailySpread,
  dailyTrends,
  heldWindowDays,
  monthOnlyReadings,
  settlingWindow,
  trendSegments,
  waistMeanSegments,
  waistReadings,
  weeklyChanges,
  weeklyLine,
  weeklyLineChange,
  type BodyRow,
  type ClinicPoint,
  type HeldDay,
  type SettlingWindow,
  type WaistReading,
  type WeeklyChange,
} from './weight-series.js';

export type { DayValue, ProjectedCrossing, WeightProjection };
export type { ClinicPoint, HeldDay, LabMasses, SettlingWindow, WaistReading, WeeklyChange };

/** The two spans a rate is read over. Nothing shorter: a 1-week rate swings too much day to day. */
export const WEIGHT_RATE_WEEKS = [4, 8] as const;
export type WeightRateWeeks = (typeof WEIGHT_RATE_WEEKS)[number];

/** Readings counted toward "weigh-ins in the last 28 days". */
export const WEIGH_IN_COUNT_DAYS = 28;

/** More days than this between two counted readings and no change is read across them. */
export const MAX_DAYS_WITHOUT_READING = 14;

/** The first weeks of a phase marked as including water. */
export const WATER_WEEKS_DAYS = 14;

/** How far either side of the exact earlier day a change may take its earlier trend. */
const EARLIER_POINT_SLACK_DAYS = 1;

const DAY_MS = 24 * 60 * 60 * 1000;

/** A change between two trend values, or the reason there is none. */
export type WeightChange =
  | {
      kind: 'change';
      fromOn: string;
      toOn: string;
      fromLbs: number;
      toLbs: number;
      changeLbs: number;
      lbsPerWeek: number;
      pctPerWeek: number;
      /** `weekly` when read from the line through weekly weigh-ins, not the 7-day trend. */
      basis: 'daily' | 'weekly';
    }
  | { kind: 'not_enough_weigh_ins' };

/** A rate there is a number for, held back while readings settle after a break. */
export interface HeldChange {
  kind: 'held';
  /** The day the rate is read again. */
  resumesOn: string;
}

export interface WeightRate {
  weeks: WeightRateWeeks;
  change: WeightChange | HeldChange;
}

export interface WeightPhaseView {
  phase: string;
  startedOn: string;
  /** Whole weeks since the phase began. */
  weeksIn: number;
  /** The trend now against the trend when it began. */
  change: WeightChange;
}

export interface WeightMilestoneView {
  id: string;
  kind: StoredWeightMilestone['kind'];
  valueLbs: number;
  startsOn: string;
  windowDays?: number;
  minReadings?: number;
  state: WeightMilestoneState;
  /**
   * Where the projection meets the value. `null` once reached, for a held milestone, without
   * a projection, or when its centre does not reach the value within the horizon.
   */
  projected: ProjectedCrossing | null;
  /** `held_below` only: each day of the window ending today. */
  heldDays?: HeldDay[];
}

/**
 * The owner's planned rate, a reference line and never a forecast: from the trend when the open
 * phase began (or, with no trend there, the accepted goal's own start), compounding weekly.
 */
export interface PlannedRateLine {
  startOn: string;
  startLbs: number;
  /** Signed: below zero is a loss. Never zero; a corridor with no rate draws no line. */
  pctPerWeek: number;
  /** Where the line starts: the open phase's first day, or the accepted goal's start. */
  from: 'phase' | 'goal';
}

/** The first two weeks of a phase, whose readings carry water as well as tissue. */
export interface WaterWeeks {
  fromOn: string;
  /** The last day, inclusive. */
  toOn: string;
}

/** What the main chart draws. */
export interface WeightChart {
  /** One counted reading a day, oldest first. */
  readings: DayValue[];
  /** The 7-day trend, broken where more than 14 days pass between values. */
  trendSegments: DayValue[][];
  /** Where there is no trend: the line through weekly weigh-ins, in unbroken runs. */
  weeklyLine: DayValue[][];
  /**
   * `null` without a trend today or 60 past 4-week windows to draw the band from, and while
   * readings settle after a break.
   */
  projection: WeightProjection | null;
  /**
   * Present only with an accepted, live bodyweight target that has a weekly rate. Never read by
   * the trend, a rate, the projection or a milestone, and kept while readings settle.
   */
  plannedRate: PlannedRateLine | null;
  /** A typical morning's distance from the trend (SD, lb), drawn as a faint band around it. */
  dailySpreadLbs: number | null;
  /** Weeks 1 and 2 of the open phase, while it is in its first 4 weeks; otherwise `null`. */
  waterWeeks: WaterWeeks | null;
  /** The 14 days after a break of 5 or more days that today falls in; otherwise `null`. */
  settling: SettlingWindow | null;
  /**
   * A clinic scale's readings, in runs at most 16 days apart: their own grey series, never
   * joined to a home reading and never read by the trend, a rate, the projection or a milestone.
   */
  clinic: ClinicPoint[][];
  /** Home readings with a month-only date, drawn hollow; they never count. */
  monthOnly: DayValue[];
}

export interface WeightOverview {
  today: string;
  /** Today's 7-day trend, or `null` with fewer than 3 counted readings in the week. */
  trend: TrendWeight | null;
  /** The latest counted reading on or before today. */
  lastReading: { on: string; lbs: number } | null;
  rates: WeightRate[];
  weighInsLast28Days: number;
  /** The open declared phase, or `null` when none is declared. */
  phase: WeightPhaseView | null;
  milestones: WeightMilestoneView[];
  /** Pounds from the trend down to the nearest milestone not yet reached, or `null`. */
  toNextMilestoneLbs: number | null;
  chart: WeightChart;
  weeklyChanges: WeeklyChange[];
  waist: WaistReading[];
  /** The waist's 4-week mean, broken where more than 21 days pass between readings. */
  waistMean: WaistReading[][];
  /** Body-scan tests as fat and lean mass, and the change from each test to the next. */
  lab: LabMasses;
}

export interface WeightOverviewInput {
  readings: readonly BodyRow[];
  milestones: readonly StoredWeightMilestone[];
  phases: readonly StoredDietPhase[];
  goalTargets?: readonly StoredGoalTarget[];
  today: string;
}

/** Whole days from local day `from` to local day `to`. */
function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
}

/** The trend over the 7 local days ending `day`. */
function trendOnDay(readings: readonly SourcedWeightReading[], day: string): TrendWeight | null {
  const endOfDay = Date.parse(localMidnightIso(addDays(day, 1))) - 1;
  return trendWeight(readings, new Date(endOfDay).toISOString());
}

/** True when some stretch between `from` and `to` runs longer than the limit without a reading. */
function hasGap(countedDays: readonly string[], from: string, to: string): boolean {
  const inSpan = countedDays.filter((day) => day >= from && day <= to);
  return inSpan.some(
    (day, i) => i > 0 && daysBetween(inSpan[i - 1], day) > MAX_DAYS_WITHOUT_READING,
  );
}

/** The trend on `target`, or a day either side, exact day first. */
function earlierPoint(
  readings: readonly SourcedWeightReading[],
  target: string,
  before: string,
): { on: string; trend: TrendWeight } | null {
  for (const offset of [0, -EARLIER_POINT_SLACK_DAYS, EARLIER_POINT_SLACK_DAYS]) {
    const on = addDays(target, offset);
    if (on >= before) continue;
    const trend = trendOnDay(readings, on);
    if (trend !== null) return { on, trend };
  }
  return null;
}

interface ChangeContext {
  readings: readonly SourcedWeightReading[];
  countedDays: readonly string[];
  today: string;
  now: TrendWeight | null;
}

/** The trend today against the trend on `target` (a day either side), or not enough weigh-ins. */
function changeSince(ctx: ChangeContext, target: string): WeightChange {
  if (ctx.now === null) return { kind: 'not_enough_weigh_ins' };
  const earlier = earlierPoint(ctx.readings, target, ctx.today);
  if (earlier === null) return { kind: 'not_enough_weigh_ins' };
  const windowStart = addDays(earlier.on, 1 - TREND_WEIGHT_WINDOW_DAYS);
  if (hasGap(ctx.countedDays, windowStart, ctx.today)) return { kind: 'not_enough_weigh_ins' };
  const span = { fromOn: earlier.on, toOn: ctx.today, fromLbs: earlier.trend.lbs };
  return changeOver({ ...span, toLbs: ctx.now.lbs }, 'daily');
}

function changeOver(
  span: { fromOn: string; toOn: string; fromLbs: number; toLbs: number },
  basis: 'daily' | 'weekly',
): WeightChange {
  const changeLbs = span.toLbs - span.fromLbs;
  const lbsPerWeek = changeLbs / (daysBetween(span.fromOn, span.toOn) / 7);
  const pctPerWeek = (lbsPerWeek / span.fromLbs) * 100;
  return { kind: 'change', ...span, changeLbs, lbsPerWeek, pctPerWeek, basis };
}

/** The daily rate over `weeks`, or with none, the weekly line's. */
function rateOver(ctx: ChangeContext, weekly: readonly DayValue[][], weeks: number): WeightChange {
  const daily = changeSince(ctx, addDays(ctx.today, -7 * weeks));
  if (daily.kind === 'change') return daily;
  const span = weeklyLineChange(weekly, ctx.today, 7 * weeks);
  return span === null ? daily : changeOver(span, 'weekly');
}

function openPhase(phases: readonly StoredDietPhase[], today: string): StoredDietPhase | null {
  const open = phases.filter((p) => p.endedAt === undefined && localDate(p.startedAt) <= today);
  return open.at(-1) ?? null;
}

function phaseStartOn(phases: readonly StoredDietPhase[], today: string): string | undefined {
  const phase = openPhase(phases, today);
  return phase === null ? undefined : localDate(phase.startedAt);
}

function waterWeeks(phaseStartOn: string | undefined, today: string): WaterWeeks | null {
  if (phaseStartOn === undefined) return null;
  if (daysBetween(phaseStartOn, today) >= PHASE_FLAT_DAYS) return null;
  return { fromOn: phaseStartOn, toOn: addDays(phaseStartOn, WATER_WEEKS_DAYS - 1) };
}

function phaseView(ctx: ChangeContext, phases: readonly StoredDietPhase[]): WeightPhaseView | null {
  const phase = openPhase(phases, ctx.today);
  if (phase === null) return null;
  const startedOn = localDate(phase.startedAt);
  return {
    phase: phase.phase,
    startedOn,
    weeksIn: Math.floor(daysBetween(startedOn, ctx.today) / 7),
    change: changeSince(ctx, startedOn),
  };
}

function milestoneView(
  m: StoredWeightMilestone,
  input: WeightOverviewInput,
  series: { counted: readonly DayValue[]; projection: WeightProjection | null },
): WeightMilestoneView {
  const state = weightMilestoneState(m, input.readings, input.today);
  const projects = m.kind !== 'held_below' && state.reachedOn === null && series.projection;
  const windowDays = m.windowDays ?? HELD_BELOW_DEFAULT_WINDOW_DAYS;
  return {
    id: m.id,
    kind: m.kind,
    valueLbs: m.valueLbs,
    startsOn: m.startsOn,
    ...(m.windowDays === undefined ? {} : { windowDays: m.windowDays }),
    ...(m.minReadings === undefined ? {} : { minReadings: m.minReadings }),
    state,
    projected: projects ? projectedCrossing(projects, m.valueLbs) : null,
    ...(m.kind === 'held_below'
      ? { heldDays: heldWindowDays(series.counted, { ...m, windowDays }, input.today) }
      : {}),
  };
}

/**
 * Every milestone kind asks for a weight under its value, so the next one is the nearest
 * unreached value below the trend. One the trend already sits under, such as a held window
 * still filling, is not a distance away.
 */
function nearestUnreached(milestones: readonly WeightMilestoneView[], trend: TrendWeight | null) {
  if (trend === null) return null;
  const distances = milestones
    .filter((m) => m.state.reachedOn === null && m.valueLbs < trend.lbs)
    .map((m) => trend.lbs - m.valueLbs);
  return distances.length === 0 ? null : Math.min(...distances);
}

/**
 * The accepted, live bodyweight target's planned line. The rate is its committed edge, as the
 * weekly review reads it; a corridor (no rate) draws nothing. It starts from the trend when the
 * open phase began, so a pre-phase weight never sets where a plan begins.
 */
function plannedRateLine(
  input: WeightOverviewInput,
  phaseStartOn: string | undefined,
): PlannedRateLine | null {
  const target = (input.goalTargets ?? []).find(
    (t) => t.metric === 'bodyweight' && t.acceptedBy !== undefined && t.retiredAt === undefined,
  );
  if (target === undefined || target.bandLowPctPerWeek === 0) return null;
  const pctPerWeek = target.bandLowPctPerWeek;
  const atPhaseStart = phaseStartOn === undefined ? null : trendOnDay(input.readings, phaseStartOn);
  if (phaseStartOn !== undefined && atPhaseStart !== null) {
    return { startOn: phaseStartOn, startLbs: atPhaseStart.lbs, pctPerWeek, from: 'phase' };
  }
  const startOn = localDate(target.startMeasuredAt);
  return { startOn, startLbs: target.startValue, pctPerWeek, from: 'goal' };
}

/**
 * The rate, or while readings settle the fact that it is held. A rate there is no number for
 * says so either way.
 */
function heldOr(change: WeightChange, settling: SettlingWindow | null): WeightChange | HeldChange {
  if (settling === null || change.kind !== 'change') return change;
  return { kind: 'held', resumesOn: addDays(settling.toOn, 1) };
}

function chartFor(
  input: WeightOverviewInput,
  series: { counted: DayValue[]; trends: DayValue[]; weekly: DayValue[][] },
  settling: SettlingWindow | null,
): WeightChart {
  const { counted, trends } = series;
  const phase = phaseStartOn(input.phases, input.today);
  const countedDays = counted.map((r) => r.on);
  const projection =
    settling === null
      ? weightProjection({ today: input.today, trends, countedDays, phaseStartOn: phase })
      : null;
  return {
    readings: counted,
    trendSegments: trendSegments(trends),
    weeklyLine: series.weekly,
    projection,
    plannedRate: plannedRateLine(input, phase),
    dailySpreadLbs: dailySpread(counted, trends, input.today),
    waterWeeks: waterWeeks(phase, input.today),
    settling,
    clinic: clinicRuns(input.readings, input.today),
    monthOnly: monthOnlyReadings(input.readings, input.today),
  };
}

/** The page's whole payload from the stored rows. */
export function buildWeightOverview(input: WeightOverviewInput): WeightOverview {
  const withFamily = countedReadings(input.readings, input.today);
  const counted = withFamily.map(({ on, lbs }) => ({ on, lbs }));
  const trends = dailyTrends(counted, input.today);
  const weekly = weeklyLine(withFamily, trends);
  const countedDays = counted.map((r) => r.on);
  const ctx: ChangeContext = {
    readings: input.readings,
    countedDays,
    today: input.today,
    now: trendOnDay(input.readings, input.today),
  };
  const settling = settlingWindow(counted, trends, input.today);
  const rates = WEIGHT_RATE_WEEKS.map((weeks) => ({
    weeks,
    change: heldOr(rateOver(ctx, weekly, weeks), settling),
  }));
  const chart = chartFor(input, { counted, trends, weekly }, settling);
  const { projection } = chart;
  const milestones = input.milestones.map((m) => milestoneView(m, input, { counted, projection }));
  const countFrom = addDays(input.today, 1 - WEIGH_IN_COUNT_DAYS);
  const waist = waistReadings(input.readings, input.today);
  return {
    today: input.today,
    trend: ctx.now,
    lastReading: counted.at(-1) ?? null,
    rates,
    weighInsLast28Days: countedDays.filter((day) => day >= countFrom).length,
    phase: phaseView(ctx, input.phases),
    milestones,
    toNextMilestoneLbs: nearestUnreached(milestones, ctx.now),
    chart,
    weeklyChanges: weeklyChanges(trends, input.today),
    waist,
    waistMean: waistMeanSegments(waist),
    lab: labMasses(input.readings, input.today),
  };
}

export type WeightOverviewStore = Pick<
  SessionStore,
  'listBodyMetrics' | 'listWeightMilestones' | 'listDietPhases' | 'listGoalTargets'
>;

/**
 * Read the store and build the page for the local day of `now`. Every reading is read: the
 * chart's All range starts at the first one.
 */
export async function readWeightOverview(
  store: WeightOverviewStore,
  now: Date,
): Promise<WeightOverview> {
  const today = localDate(now.toISOString());
  const [milestones, phases, goalTargets, readings] = await Promise.all([
    store.listWeightMilestones(LOCAL_USER_ID),
    store.listDietPhases(LOCAL_USER_ID),
    store.listGoalTargets({ userId: LOCAL_USER_ID }),
    store.listBodyMetrics(LOCAL_USER_ID),
  ]);
  return buildWeightOverview({ readings, milestones, phases, goalTargets, today });
}
