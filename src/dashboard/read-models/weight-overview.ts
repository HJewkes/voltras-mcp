/**
 * The `#/weight` page's read model (VW-1010, slice V1): where the weight is, which way it
 * has moved over 4 and 8 weeks, how many weigh-ins the last 28 days hold, the declared phase,
 * and each milestone with its state.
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
  dailyWeights,
  trendWeight,
  TREND_WEIGHT_WINDOW_DAYS,
  type SourcedWeightReading,
  type TrendWeight,
} from '../../analytics/daily-weight.js';
import {
  weightMilestoneState,
  type WeightMilestoneState,
} from '../../analytics/weight-milestones.js';
import { addDays } from '../../plan/block-calendar.js';
import {
  LOCAL_USER_ID,
  type SessionStore,
  type StoredDietPhase,
  type StoredWeightMilestone,
} from '../../store/types.js';

/** The two spans a rate is read over. Nothing shorter: a 1-week rate swings too much day to day. */
export const WEIGHT_RATE_WEEKS = [4, 8] as const;
export type WeightRateWeeks = (typeof WEIGHT_RATE_WEEKS)[number];

/** Readings counted toward "weigh-ins in the last 28 days". */
export const WEIGH_IN_COUNT_DAYS = 28;

/** More days than this between two counted readings and no change is read across them. */
export const MAX_DAYS_WITHOUT_READING = 14;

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
    }
  | { kind: 'not_enough_weigh_ins' };

export interface WeightRate {
  weeks: WeightRateWeeks;
  change: WeightChange;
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
}

export interface WeightOverviewInput {
  readings: readonly SourcedWeightReading[];
  milestones: readonly StoredWeightMilestone[];
  phases: readonly StoredDietPhase[];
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
  const changeLbs = ctx.now.lbs - earlier.trend.lbs;
  const lbsPerWeek = changeLbs / (daysBetween(earlier.on, ctx.today) / 7);
  return {
    kind: 'change',
    fromOn: earlier.on,
    toOn: ctx.today,
    fromLbs: earlier.trend.lbs,
    toLbs: ctx.now.lbs,
    changeLbs,
    lbsPerWeek,
    pctPerWeek: (lbsPerWeek / earlier.trend.lbs) * 100,
  };
}

function openPhase(phases: readonly StoredDietPhase[], today: string): StoredDietPhase | null {
  const open = phases.filter((p) => p.endedAt === undefined && localDate(p.startedAt) <= today);
  return open.at(-1) ?? null;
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

function milestoneViews(input: WeightOverviewInput): WeightMilestoneView[] {
  return input.milestones.map((m) => ({
    id: m.id,
    kind: m.kind,
    valueLbs: m.valueLbs,
    startsOn: m.startsOn,
    ...(m.windowDays === undefined ? {} : { windowDays: m.windowDays }),
    ...(m.minReadings === undefined ? {} : { minReadings: m.minReadings }),
    state: weightMilestoneState(m, input.readings, input.today),
  }));
}

/** The page's whole payload from the stored rows. */
export function buildWeightOverview(input: WeightOverviewInput): WeightOverview {
  const counted = dailyWeights(input.readings).filter(
    (r) => localDate(r.measuredAt) <= input.today,
  );
  const countedDays = counted.map((r) => localDate(r.measuredAt));
  const last = counted.at(-1);
  const ctx: ChangeContext = {
    readings: input.readings,
    countedDays,
    today: input.today,
    now: trendOnDay(input.readings, input.today),
  };
  const countFrom = addDays(input.today, 1 - WEIGH_IN_COUNT_DAYS);
  return {
    today: input.today,
    trend: ctx.now,
    lastReading:
      last === undefined ? null : { on: localDate(last.measuredAt), lbs: last.bodyweightLbs },
    rates: WEIGHT_RATE_WEEKS.map((weeks) => ({
      weeks,
      change: changeSince(ctx, addDays(input.today, -7 * weeks)),
    })),
    weighInsLast28Days: countedDays.filter((day) => day >= countFrom).length,
    phase: phaseView(ctx, input.phases),
    milestones: milestoneViews(input),
  };
}

export type WeightOverviewStore = Pick<
  SessionStore,
  'listBodyMetrics' | 'listWeightMilestones' | 'listDietPhases'
>;

/** The earliest local day any part of the page reads a reading from. */
function earliestDayNeeded(
  today: string,
  milestones: readonly StoredWeightMilestone[],
  phase: StoredDietPhase | null,
): string {
  const longest = WEIGHT_RATE_WEEKS[WEIGHT_RATE_WEEKS.length - 1];
  const reach = EARLIER_POINT_SLACK_DAYS + TREND_WEIGHT_WINDOW_DAYS;
  const starts = [
    addDays(today, -7 * longest - reach),
    ...(phase === null ? [] : [addDays(localDate(phase.startedAt), -reach)]),
    ...milestones.map((m) => m.startsOn),
  ];
  return starts.reduce((min, day) => (day < min ? day : min));
}

/** Read the store and build the page for the local day of `now`. */
export async function readWeightOverview(
  store: WeightOverviewStore,
  now: Date,
): Promise<WeightOverview> {
  const today = localDate(now.toISOString());
  const [milestones, phases] = await Promise.all([
    store.listWeightMilestones(LOCAL_USER_ID),
    store.listDietPhases(LOCAL_USER_ID),
  ]);
  const from = earliestDayNeeded(today, milestones, openPhase(phases, today));
  const sinceDays = daysBetween(from, today) + 2;
  const readings = await store.listBodyMetrics(LOCAL_USER_ID, { sinceDays });
  return buildWeightOverview({ readings, milestones, phases, today });
}
