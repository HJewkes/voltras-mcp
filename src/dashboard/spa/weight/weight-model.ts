/**
 * The `#/weight` page's words (VW-1010, V1). Pure: the read model carries every number, and
 * this only says it.
 *
 * The rules the page keeps (plan §2.5): a gain and a loss read in the same words and the same
 * colour; no streak, no "you missed", no verdict, no target rate, no projected date, and no
 * claim about what a change is made of. After a gap the page leads with the reading, then says
 * what a trend needs.
 */
import type {
  WeightChange,
  WeightMilestoneView,
  WeightOverview,
  WeightRateWeeks,
} from '../../read-models/weight-overview.js';
import { convertMass, type MassUnit } from '../live-page/mass.js';

/** The line after a gap, and wherever there is no trend to show. */
export const TREND_NEEDS_LINE = 'A trend needs 3 weigh-ins in a week.';
export const NOT_ENOUGH_WEIGH_INS = 'Not enough weigh-ins';

const DAY_MS = 86_400_000;

/**
 * The one text colour every change uses, whichever way it went. A Typography colour role,
 * deliberately not `success` or `error`.
 */
export const CHANGE_COLOR = 'primary' as const;

export function unitLabel(unit: MassUnit): string {
  return unit === 'kg' ? 'kg' : 'lb';
}

/** A weight in the display unit, one decimal like a bathroom scale. */
export function massText(lbs: number, unit: MassUnit): string {
  return `${convertMass(lbs, unit).toFixed(1)} ${unitLabel(unit)}`;
}

/** 'YYYY-MM-DD' as "Dec 5", with the year only when it is not the current one. */
export function dayText(day: string, today: string): string {
  const options: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', timeZone: 'UTC' };
  if (day.slice(0, 4) !== today.slice(0, 4)) options.year = 'numeric';
  return new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', options);
}

/** "today", "yesterday" or the date. */
export function whenText(day: string, today: string): string {
  if (day === today) return 'today';
  const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - DAY_MS).toISOString();
  if (day === yesterday.slice(0, 10)) return 'yesterday';
  return dayText(day, today);
}

/** "Up 4.2 lb", "Down 4.2 lb" or "No change": the same shape either way. */
function movedText(changeLbs: number, unit: MassUnit): string {
  const shown = convertMass(Math.abs(changeLbs), unit).toFixed(1);
  if (Number(shown) === 0) return 'No change';
  return `${changeLbs > 0 ? 'Up' : 'Down'} ${shown} ${unitLabel(unit)}`;
}

/** "Up 4.2 lb over 4 weeks", or "Not enough weigh-ins". */
export function rateHeadline(change: WeightChange, weeks: WeightRateWeeks, unit: MassUnit): string {
  if (change.kind === 'not_enough_weigh_ins') return NOT_ENOUGH_WEIGH_INS;
  return `${movedText(change.changeLbs, unit)} over ${String(weeks)} weeks`;
}

/** "1.1 lb a week, 0.5% a week", or `null` when there is no change to state. */
export function rateDetail(change: WeightChange, unit: MassUnit): string | null {
  if (change.kind === 'not_enough_weigh_ins') return null;
  const perWeek = convertMass(Math.abs(change.lbsPerWeek), unit).toFixed(1);
  const pct = Math.abs(change.pctPerWeek).toFixed(1);
  return `${perWeek} ${unitLabel(unit)} a week, ${pct}% a week`;
}

/** "Down 3.0 lb since Nov 16", or "Not enough weigh-ins". */
export function sinceHeadline(change: WeightChange, unit: MassUnit, today: string): string {
  if (change.kind === 'not_enough_weigh_ins') return NOT_ENOUGH_WEIGH_INS;
  return `${movedText(change.changeLbs, unit)} since ${dayText(change.fromOn, today)}`;
}

const PHASE_NAMES: Record<string, string> = {
  'fat-loss': 'Fat loss',
  gain: 'Gain',
  maintenance: 'Maintenance',
  recomposition: 'Recomposition',
};

export function phaseName(phase: string): string {
  return PHASE_NAMES[phase] ?? phase;
}

/** "Fat loss phase, 3 weeks in": named as a phase, so the change under it reads as the scale's. */
export function phaseLabel(phase: string, weeksIn: number): string {
  return `${phaseName(phase)} phase, ${weeksInText(weeksIn)}`;
}

export function weeksInText(weeks: number): string {
  if (weeks === 0) return 'under a week in';
  return `${String(weeks)} ${weeks === 1 ? 'week' : 'weeks'} in`;
}

export function weighInsText(count: number): string {
  return `${String(count)} ${count === 1 ? 'weigh-in' : 'weigh-ins'}`;
}

/** What the milestone asks for, in the lifter's terms. */
export function milestoneTitle(m: WeightMilestoneView, unit: MassUnit): string {
  const value = massText(m.valueLbs, unit);
  switch (m.kind) {
    case 'trend_at_or_below':
      return `Trend at or below ${value}`;
    case 'reading_below':
      return `A reading under ${value}`;
    case 'held_below':
      return `Every reading under ${value} for ${String(m.windowDays ?? 0)} days`;
  }
}

/** Where it stands today: the facts of its own rule, never a streak. */
export function milestoneCurrent(m: WeightMilestoneView, unit: MassUnit, today: string): string {
  const { current } = m.state;
  switch (m.kind) {
    case 'trend_at_or_below':
      return current.trendLbs == null
        ? `Trend now: none. ${TREND_NEEDS_LINE}`
        : `Trend now ${massText(current.trendLbs, unit)}`;
    case 'reading_below':
      return current.latestReading == null
        ? `No reading since ${dayText(m.startsOn, today)}`
        : `Latest reading ${massText(current.latestReading.lbs, unit)}, ${whenText(current.latestReading.on, today)}`;
    case 'held_below':
      return heldCurrent(m, unit, today);
  }
}

/**
 * The window the held rule counts. Until a whole window has passed since the start it holds
 * fewer days than its name, so it says where the count begins instead.
 */
function heldWindowText(m: WeightMilestoneView, today: string): string {
  const days = m.windowDays ?? 0;
  const windowStart = new Date(Date.parse(`${today}T00:00:00Z`) - (days - 1) * DAY_MS)
    .toISOString()
    .slice(0, 10);
  if (m.startsOn > windowStart) return `Since ${dayText(m.startsOn, today)}`;
  return `Last ${String(days)} days`;
}

function heldCurrent(m: WeightMilestoneView, unit: MassUnit, today: string): string {
  const window = m.state.current.window ?? { readingCount: 0, highestLbs: null };
  const head = `${heldWindowText(m, today)}: ${weighInsText(window.readingCount)}`;
  const floor = `, at least ${String(m.minReadings ?? 0)} needed`;
  if (window.highestLbs === null) return `${head}${floor}`;
  return `${head}, highest ${massText(window.highestLbs, unit)}${floor}`;
}

export function milestoneReached(m: WeightMilestoneView, today: string): string {
  return m.state.reachedOn === null
    ? 'Not reached'
    : `Reached ${dayText(m.state.reachedOn, today)}`;
}

/** The page's top line: the trend, or after a gap the reading itself. */
export type WeightLead =
  | { kind: 'empty' }
  | { kind: 'trend'; trendLbs: number }
  | { kind: 'reading_only'; on: string; lbs: number };

export function weightLead(overview: WeightOverview): WeightLead {
  if (overview.trend !== null) return { kind: 'trend', trendLbs: overview.trend.lbs };
  if (overview.lastReading !== null) return { kind: 'reading_only', ...overview.lastReading };
  return { kind: 'empty' };
}
