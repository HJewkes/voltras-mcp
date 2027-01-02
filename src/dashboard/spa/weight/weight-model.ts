/**
 * The `#/weight` page's labels and numbers (VW-1010). Pure: the read model carries every
 * number, and this only formats it.
 *
 * The rules the page keeps (plan §2.5, as amended by the owner): a gain and a loss read in
 * the same words and the same colour; no streak, no "you missed", no verdict on a rate, and
 * no claim about what a change is made of. A projected date is always a range. After a gap
 * the page leads with the reading, then says what a trend needs.
 */
import type {
  PlannedRateLine,
  ProjectedCrossing,
  WeightMilestoneView,
  WeightOverview,
} from '../../read-models/weight-overview.js';
import { convertMass, type MassUnit } from '../../../ui/live/mass.js';
import type { TrendChartModel } from './trend-chart-model.js';

/** The line after a gap, and wherever there is no trend to show. */
export const TREND_NEEDS_LINE = 'A trend needs 3 weigh-ins in a week';
export const NOT_ENOUGH_WEIGH_INS = 'Not enough weigh-ins';

export function unitLabel(unit: MassUnit): string {
  return unit === 'kg' ? 'kg' : 'lb';
}

/** A weight in the display unit, one decimal like a bathroom scale, without the unit. */
export function massNumber(lbs: number, unit: MassUnit): string {
  return convertMass(lbs, unit).toFixed(1);
}

/** A weight in the display unit with its unit. */
export function massText(lbs: number, unit: MassUnit): string {
  return `${massNumber(lbs, unit)} ${unitLabel(unit)}`;
}

/** A change with its sign, the same shape either way: "-0.8", "+0.4", "0.0". */
export function signedNumber(value: number, digits = 1): string {
  const shown = value.toFixed(digits);
  if (Number(shown) === 0) return (0).toFixed(digits);
  return value > 0 ? `+${shown}` : shown;
}

export function signedMass(lbs: number, unit: MassUnit): string {
  return signedNumber(convertMass(lbs, unit));
}

/** 'YYYY-MM-DD' as "Dec 5", with the year only when it is not the current one. */
export function dayText(day: string, today: string): string {
  const options: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', timeZone: 'UTC' };
  if (day.slice(0, 4) !== today.slice(0, 4)) options.year = 'numeric';
  return new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', options);
}

/**
 * A date known only to its month, as "Jan 2025": always with its year, and never a day, since
 * the day the source wrote is not known (VW-1101).
 */
export function monthText(day: string): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', {
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/**
 * A day on a series' axis: with the year whenever the series reaches outside the current
 * year, so "Aug 14" under a chart that starts two years back cannot be read as this August.
 */
export function seriesDayText(day: string, seriesStart: string, today: string): string {
  const options: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', timeZone: 'UTC' };
  const thisYear = today.slice(0, 4);
  if (seriesStart.slice(0, 4) !== thisYear || day.slice(0, 4) !== thisYear) {
    options.year = 'numeric';
  }
  return new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', options);
}

/** Past this many days a small card's latest reading is shown muted: it is not "now". */
export const STALE_READING_DAYS = 60;

export function isStaleReading(day: string, today: string): boolean {
  const days = (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)) / 86_400_000;
  return days > STALE_READING_DAYS;
}

/** A projected crossing as a span, never one day: "Jan 25 – Feb 3". */
export function crossingText(crossing: ProjectedCrossing): string {
  return `${monthDay(crossing.earliestOn)} – ${monthDay(crossing.latestOn)}`;
}

/** The band's claim, in the words of the replay it rests on. */
export const BAND_LEGEND = '8 in 10 of your past 4-week projections landed inside the shaded band.';
export const SPREAD_LEGEND = "The faint band around the line is a typical day's spread.";
export const PHASE_START_LEGEND = "In a phase's first 4 weeks the dashed line is held flat.";
export const WEEKLY_LEGEND =
  'Where weigh-ins are weekly, a finely dashed line joins each to the one before, at most 16 days apart.';
export const SETTLING_LEGEND =
  'After 5 or more days between weigh-ins, the rates and the projection wait 2 weeks while readings settle.';
export const CLINIC_LEGEND =
  'Grey is a clinic scale. It reads differently from the home scale, so it is drawn on its own and no trend, rate or projection uses it.';
export const MONTH_ONLY_LEGEND = 'A hollow point has a date known only to its month.';

/**
 * What the planned line is, in the owner's own rate: "planned: 0.5% a week down". It names no
 * gap to the trend, and says nothing about being over or under it.
 */
export function plannedLegend(line: PlannedRateLine): string {
  const pct = Number(Math.abs(line.pctPerWeek).toFixed(2));
  const way = line.pctPerWeek < 0 ? 'down' : 'up';
  const from = line.from === 'phase' ? 'the phase began' : 'the goal was set';
  return `The thin solid line is planned: ${pct}% a week ${way}, from the trend when ${from}.`;
}

/** The lines under the main chart saying what its shapes mean; only those drawn. */
export function chartLegend(overview: WeightOverview): string[] {
  const { projection, dailySpreadLbs, waterWeeks, settling, weeklyLine, plannedRate } =
    overview.chart;
  return [
    ...(plannedRate === null ? [] : [plannedLegend(plannedRate)]),
    ...(weeklyLine.length === 0 ? [] : [WEEKLY_LEGEND]),
    ...(projection === null ? [] : [BAND_LEGEND]),
    ...(dailySpreadLbs === null ? [] : [SPREAD_LEGEND]),
    ...(projection === null || waterWeeks === null ? [] : [PHASE_START_LEGEND]),
    ...(settling === null ? [] : [SETTLING_LEGEND]),
  ];
}

/**
 * The legend lines for readings that never count, from what the chart draws in its range, so a
 * clinic reading outside the range claims nothing (VW-1101).
 */
export function sourceLegend(model: Pick<TrendChartModel, 'clinic' | 'monthOnlyDots'>): string[] {
  const hollow = model.monthOnlyDots.length > 0 || model.clinic.points.some((p) => p.hollow);
  return [
    ...(model.clinic.points.length === 0 ? [] : [CLINIC_LEGEND]),
    ...(hollow ? [MONTH_ONLY_LEGEND] : []),
  ];
}

/** "Jan 7": a projected day is at most 4 weeks out, and the chart's axis names the year. */
function monthDay(day: string): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

/** The milestone as a chart label: what it asks for, in a few words. */
export function milestoneLabel(m: WeightMilestoneView, unit: MassUnit): string {
  const value = massNumber(m.valueLbs, unit);
  switch (m.kind) {
    case 'trend_at_or_below':
      return `Trend ${value}`;
    case 'reading_below':
      return `A reading under ${value}`;
    case 'held_below':
      return `Every reading under ${value}, ${String(m.windowDays ?? 28)} days`;
  }
}

/** The same milestone in as few words as a narrow chart has room for. */
export function milestoneShortLabel(m: WeightMilestoneView, unit: MassUnit): string {
  const value = massNumber(m.valueLbs, unit);
  switch (m.kind) {
    case 'trend_at_or_below':
      return `Trend ${value}`;
    case 'reading_below':
      return `Reading ${value}`;
    case 'held_below':
      return `Held ${value}`;
  }
}

/** "Reached Nov 20", or `null` while it is not. */
export function reachedText(m: WeightMilestoneView, today: string): string | null {
  return m.state.reachedOn === null ? null : `Reached ${dayText(m.state.reachedOn, today)}`;
}

/** One row of the phone's milestone list: the name, and its reached date or projected span. */
export interface MilestoneRow {
  id: string;
  name: string;
  detail: string | null;
}

/**
 * The milestones a compact chart marks by value alone, named in full. A held milestone has its
 * own strip, so it is left out here.
 */
export function milestoneRows(overview: WeightOverview, unit: MassUnit): MilestoneRow[] {
  return overview.milestones
    .filter((m) => m.kind !== 'held_below')
    .map((m) => {
      const reached = reachedText(m, overview.today);
      const span = m.projected === null ? null : crossingText(m.projected);
      return { id: m.id, name: milestoneShortLabel(m, unit), detail: reached ?? span };
    });
}

/** The top-left figure: the trend, or after a gap the reading itself. */
export type WeightLead =
  | { kind: 'empty' }
  | { kind: 'trend'; trendLbs: number }
  | { kind: 'reading_only'; on: string; lbs: number };

export function weightLead(overview: WeightOverview): WeightLead {
  if (overview.trend !== null) return { kind: 'trend', trendLbs: overview.trend.lbs };
  if (overview.lastReading !== null) return { kind: 'reading_only', ...overview.lastReading };
  return { kind: 'empty' };
}

/** The 4-week rate: a signed number a week and whether weekly weigh-ins gave it, held while
 * readings settle, or none. */
export type FourWeekRate =
  | { kind: 'rate'; value: string; weekly: boolean }
  | { kind: 'held'; resumesOn: string }
  | { kind: 'none' };

export function fourWeekRate(overview: WeightOverview, unit: MassUnit): FourWeekRate {
  const four = overview.rates.find((r) => r.weeks === 4)?.change;
  if (four?.kind === 'change') {
    return {
      kind: 'rate',
      value: signedMass(four.lbsPerWeek, unit),
      weekly: four.basis === 'weekly',
    };
  }
  if (four?.kind === 'held') return { kind: 'held', resumesOn: four.resumesOn };
  return { kind: 'none' };
}

/** Said after a rate read from the line through weekly weigh-ins. */
export const FROM_WEEKLY = 'from weekly weigh-ins';
/** A held rate's line: when it is read again, and why, in as few words as the card has room. */
export function heldRateText(resumesOn: string, today: string, narrow: boolean): string {
  const until = dayText(resumesOn, today);
  return narrow
    ? `4 weeks: held until ${until}`
    : `Last 4 weeks: held until ${until} while readings settle after a break`;
}

/** The change-each-week headline: since the phase began, else over 8 weeks, or that it is held. */
export function weeklyHeadline(
  overview: WeightOverview,
  unit: MassUnit,
): { value: string | null; label: string } | null {
  const phase = overview.phase?.change;
  if (phase?.kind === 'change') {
    return { value: massChange(phase.changeLbs, unit), label: 'since phase start' };
  }
  const eight = overview.rates.find((r) => r.weeks === 8)?.change;
  if (eight?.kind === 'change') {
    const label = eight.basis === 'weekly' ? `8 weeks, ${FROM_WEEKLY}` : '8 weeks';
    return { value: massChange(eight.changeLbs, unit), label };
  }
  if (eight?.kind === 'held') {
    return {
      value: null,
      label: `8 weeks: held until ${dayText(eight.resumesOn, overview.today)}`,
    };
  }
  return null;
}

function massChange(lbs: number, unit: MassUnit): string {
  return `${signedMass(lbs, unit)} ${unitLabel(unit)}`;
}
