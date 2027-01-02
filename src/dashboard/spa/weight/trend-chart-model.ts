/**
 * The main `#/weight` chart as positions and paths (VW-1010): the daily readings as dots, the
 * trend as lines broken at gaps, a today marker, the projection's centre and band, the
 * milestone lines with their labels and projected spans, and the planned rate when there is
 * one. Pure over the read model, the display unit, the range and the box.
 *
 * The future always runs 4 weeks past today, the projection's horizon, with or without a
 * projection, so the history keeps the same width from day to day. A faint band of one typical
 * day's spread sits around the trend, in the first 4 weeks of a phase its weeks 1 and 2
 * are hatched as including water, the 2 weeks after a break in weigh-ins are marked as
 * settling (the projection is held then, so none is drawn), and where there is no trend a
 * finely dashed line joins weekly weigh-ins. A clinic scale's readings are a grey line of
 * their own that never meets the home readings, and a reading whose date is known only to its
 * month is drawn hollow (VW-1101).
 *
 * A compact box (the phone) gives the history most of the width: the plot runs edge to edge
 * with its value ticks inside it, and each milestone carries just its value in a gutter at the
 * right. The names and projected spans go in a list under the chart instead (`milestoneRows`
 * in `weight-model.ts`).
 */
import { PROJECTION_HORIZON_DAYS } from '../../../analytics/weight-projection.js';
import type {
  ClinicPoint,
  DayValue,
  PlannedRateLine,
  WeightMilestoneView,
  WeightOverview,
} from '../../read-models/weight-overview.js';
import { convertMass, type MassUnit } from '../../../ui/live/mass.js';
import {
  clampLabelX,
  dayMs,
  labelWidth,
  linePath,
  paddedDomain,
  scale,
  spreadLabels,
  timeTicks,
  valueTicks,
  type Domain,
} from './chart-geometry.js';
import { crossingText, milestoneLabel, milestoneShortLabel, reachedText } from './weight-model.js';

export const WEIGHT_RANGES = ['3M', '1Y', 'All'] as const;
export type WeightRange = (typeof WEIGHT_RANGES)[number];

const RANGE_DAYS: Record<Exclude<WeightRange, 'All'>, number> = { '3M': 91, '1Y': 365 };
const LABEL_GAP_PX = 17;
const DAY_MS = 86_400_000;

export const TREND_CHART_INSET = { left: 40, right: 12, top: 18, bottom: 24 } as const;
/** No left gutter: the value ticks sit inside the plot. The right gutter holds milestone values. */
export const COMPACT_TREND_CHART_INSET = { left: 0, right: 40, top: 18, bottom: 22 } as const;

export interface TrendChartBox {
  width: number;
  height: number;
  compact?: boolean;
}

export interface PlacedText {
  x: number;
  y: number;
  text: string;
  anchor: 'start' | 'middle' | 'end';
}

export interface MilestoneMark {
  id: string;
  y: number;
  /** `null` for a compact milestone sharing its value with one already labelled. */
  label: PlacedText | null;
  /** The crossing marker; its `label` is `null` on a compact chart, where the list says it. */
  crossing: { x: number; y: number; label: PlacedText | null } | null;
}

export interface TrendChartModel {
  width: number;
  height: number;
  plot: { left: number; right: number; top: number; bottom: number };
  yTicks: { y: number; label: PlacedText }[];
  xTicks: { x: number; label: string }[];
  dots: { x: number; y: number }[];
  dotRadius: number;
  trendPaths: string[];
  /** The line through weekly weigh-ins, one path per unbroken run in view. */
  weeklyPaths: string[];
  today: { x: number; label: PlacedText };
  projection: { centre: string; band: string } | null;
  /** One closed path per trend line: the trend plus and minus a typical day's spread. */
  dailySpread: string[];
  /** Weeks 1 and 2 of a new phase, hatched, with their label. */
  water: { x: number; width: number; label: PlacedText } | null;
  /** The 2 weeks after a break in weigh-ins, while the projection and rates are held. */
  settling: { x: number; width: number; label: PlacedText } | null;
  planned: string | null;
  milestones: MilestoneMark[];
  /** A clinic scale's readings: a grey line per run, and a ring per reading. */
  clinic: { paths: string[]; points: { x: number; y: number; hollow: boolean }[] };
  /** Home readings with a month-only date, drawn hollow. */
  monthOnlyDots: { x: number; y: number }[];
  /** The clinic rings and month-only points: smaller on a phone, where they would crowd. */
  ringRadius: number;
}

interface Frame {
  x: (ms: number) => number;
  y: (lbs: number) => number;
  plot: TrendChartModel['plot'];
  domain: { x: Domain; y: Domain };
  compact: boolean;
  width: number;
}

/** Every reading the chart draws as a point, counted or not. */
function drawnReadings(data: WeightOverview): DayValue[] {
  return [...data.chart.readings, ...data.chart.clinic.flat(), ...data.chart.monthOnly];
}

function xDomain(data: WeightOverview, range: WeightRange): Domain {
  const today = dayMs(data.today);
  const firstMs = Math.min(today, ...drawnReadings(data).map((p) => dayMs(p.on)));
  const start =
    range === 'All' ? Math.min(firstMs, today - 28 * DAY_MS) : today - RANGE_DAYS[range] * DAY_MS;
  return { min: start, max: today + PROJECTION_HORIZON_DAYS * DAY_MS };
}

function yDomain(data: WeightOverview, x: Domain): Domain {
  const inRange = (p: DayValue) => dayMs(p.on) >= x.min;
  const values = [
    ...drawnReadings(data)
      .filter(inRange)
      .map((p) => p.lbs),
    ...[...data.chart.trendSegments, ...data.chart.weeklyLine]
      .flat()
      .filter(inRange)
      .map((p) => p.lbs),
    ...(data.chart.projection?.points
      .filter((p) => dayMs(p.on) <= x.max)
      .flatMap((p) => [p.lowLbs, p.highLbs]) ?? []),
    ...data.milestones.map((m) => m.valueLbs),
    ...(data.chart.plannedRate === null
      ? []
      : plannedPoints(data.chart.plannedRate, x).map((p) => p.lbs)),
  ];
  const raw = paddedDomain(values, 0) ?? { min: 0, max: 1 };
  const pad = Math.max(0.5, (raw.max - raw.min) * 0.06);
  return { min: raw.min - pad, max: raw.max + pad };
}

function frameFor(data: WeightOverview, range: WeightRange, box: TrendChartBox): Frame {
  const compact = box.compact === true;
  const inset = compact ? COMPACT_TREND_CHART_INSET : TREND_CHART_INSET;
  const plot = {
    left: inset.left,
    right: box.width - inset.right,
    top: inset.top,
    bottom: box.height - inset.bottom,
  };
  const x = xDomain(data, range);
  const domain = { x, y: yDomain(data, x) };
  return {
    plot,
    domain,
    compact,
    width: box.width,
    x: scale(domain.x, plot.left, plot.right),
    y: scale(domain.y, plot.bottom, plot.top),
  };
}

function trendPaths(data: WeightOverview, f: Frame): string[] {
  return trendInView(data, f).map((seg) =>
    linePath(seg.map((p) => ({ x: f.x(dayMs(p.on)), y: f.y(p.lbs) }))),
  );
}

function trendInView(data: WeightOverview, f: Frame): DayValue[][] {
  return inView(data.chart.trendSegments, f);
}

function inView(runs: readonly DayValue[][], f: Frame): DayValue[][] {
  return runs
    .map((seg) => seg.filter((p) => dayMs(p.on) >= f.domain.x.min))
    .filter((seg) => seg.length > 1);
}

function weeklyPaths(data: WeightOverview, f: Frame): string[] {
  return inView(data.chart.weeklyLine, f).map((run) =>
    linePath(run.map((p) => ({ x: f.x(dayMs(p.on)), y: f.y(p.lbs) }))),
  );
}

function dailySpreadPaths(data: WeightOverview, f: Frame): string[] {
  const spread = data.chart.dailySpreadLbs;
  if (spread === null) return [];
  return trendInView(data, f).map((seg) => {
    const at = (p: DayValue, lbs: number) => ({ x: f.x(dayMs(p.on)), y: f.y(lbs) });
    const upper = seg.map((p) => at(p, p.lbs + spread));
    const lower = seg.map((p) => at(p, p.lbs - spread)).reverse();
    return `${linePath([...upper, ...lower])}Z`;
  });
}

/** A span of whole days across the plot, clipped to it, with a label centred over it. */
function daySpan(span: { fromOn: string; toOn: string }, text: string, y: number, f: Frame) {
  const left = Math.max(f.x(dayMs(span.fromOn)), f.plot.left);
  const right = Math.min(f.x(dayMs(span.toOn) + DAY_MS), f.plot.right);
  const x = clampLabelX((left + right) / 2, text, f.plot.left, f.plot.right);
  return {
    x: left,
    width: Math.max(0, right - left),
    label: { x, y, text, anchor: 'middle' as const },
  };
}

function waterMark(data: WeightOverview, f: Frame): TrendChartModel['water'] {
  const weeks = data.chart.waterWeeks;
  return weeks === null ? null : daySpan(weeks, 'includes water', f.plot.bottom - 6, f);
}

/** Under the today label, so the two never meet when today is inside the window. */
function settlingMark(data: WeightOverview, f: Frame): TrendChartModel['settling'] {
  const window = data.chart.settling;
  return window === null ? null : daySpan(window, 'settling', f.plot.top + 28, f);
}

function projectionPaths(data: WeightOverview, f: Frame): TrendChartModel['projection'] {
  const points = data.chart.projection?.points;
  if (points === undefined) return null;
  const at = (p: { on: string }, lbs: number) => ({ x: f.x(dayMs(p.on)), y: f.y(lbs) });
  const upper = points.map((p) => at(p, p.highLbs));
  const lower = points.map((p) => at(p, p.lowLbs)).reverse();
  return {
    centre: linePath(points.map((p) => at(p, p.centreLbs))),
    band: `${linePath([...upper, ...lower])}Z`,
  };
}

function clinicMarks(data: WeightOverview, f: Frame): TrendChartModel['clinic'] {
  const at = (p: ClinicPoint) => ({ x: f.x(dayMs(p.on)), y: f.y(p.lbs) });
  const runs = data.chart.clinic
    .map((run) => run.filter((p) => dayMs(p.on) >= f.domain.x.min))
    .filter((run) => run.length > 0);
  return {
    paths: runs.filter((run) => run.length > 1).map((run) => linePath(run.map(at))),
    points: runs.flat().map((p) => ({ ...at(p), hollow: p.monthOnly })),
  };
}

function monthOnlyDots(data: WeightOverview, f: Frame): TrendChartModel['monthOnlyDots'] {
  return data.chart.monthOnly
    .filter((p) => dayMs(p.on) >= f.domain.x.min)
    .map((p) => ({ x: f.x(dayMs(p.on)), y: f.y(p.lbs) }));
}

const WEEK_MS = 7 * DAY_MS;

/**
 * The planned line's days in the range, a point at each whole week from its start, and its
 * value on each: the weekly rate compounding from the start weight.
 */
function plannedPoints(line: PlannedRateLine, x: Domain): { ms: number; lbs: number }[] {
  const startMs = dayMs(line.startOn);
  const fromMs = Math.max(startMs, x.min);
  const at: number[] = [fromMs];
  const firstWeek = Math.floor((fromMs - startMs) / WEEK_MS) + 1;
  for (let k = firstWeek; startMs + k * WEEK_MS < x.max; k++) at.push(startMs + k * WEEK_MS);
  at.push(x.max);
  const factor = 1 + line.pctPerWeek / 100;
  return at.map((ms) => ({ ms, lbs: line.startLbs * factor ** ((ms - startMs) / WEEK_MS) }));
}

function plannedPath(data: WeightOverview, f: Frame): string | null {
  const line = data.chart.plannedRate;
  if (line === null) return null;
  return linePath(plannedPoints(line, f.domain.x).map((p) => ({ x: f.x(p.ms), y: f.y(p.lbs) })));
}

function todayMark(data: WeightOverview, f: Frame): TrendChartModel['today'] {
  const x = f.x(dayMs(data.today));
  const fits = x + 6 + labelWidth('Today') <= f.plot.right;
  return {
    x,
    label: {
      x: fits ? x + 6 : x - 6,
      y: f.plot.top + 12,
      text: 'Today',
      anchor: fits ? 'start' : 'end',
    },
  };
}

function milestoneMarks(
  data: WeightOverview,
  unit: MassUnit,
  f: Frame,
  toUnit: (lbs: number) => number,
): MilestoneMark[] {
  const ys = data.milestones.map((m) => f.y(toUnit(m.valueLbs)));
  const labelYs = spreadLabels(
    ys.map((y) => y - 5),
    LABEL_GAP_PX,
    f.plot.top + 12,
    f.plot.bottom - 4,
  );
  if (f.compact) return compactMarks(data, ys, f, toUnit);
  const crossings = data.milestones.map((m, i) => crossingMark(m, ys[i], f));
  const crossingYs = spreadOver(crossings, (c) => c.y + 20, f);
  return data.milestones.map((m, i) => ({
    id: m.id,
    y: ys[i],
    label: {
      x: f.plot.left + 6,
      y: labelYs[i],
      text: titleOf(m, unit, data.today, f.plot.right - f.plot.left - 12),
      anchor: 'start',
    },
    crossing: placeCrossing(crossings[i], crossingYs[i], f),
  }));
}

/**
 * A compact milestone is its value in the right gutter, once per value, and an unlabelled
 * crossing marker.
 */
function compactMarks(
  data: WeightOverview,
  ys: readonly number[],
  f: Frame,
  toUnit: (lbs: number) => number,
): MilestoneMark[] {
  const firstOfValue = (i: number) =>
    data.milestones.findIndex((m) => m.valueLbs === data.milestones[i].valueLbs) === i;
  const labelled = data.milestones.map((_, i) => (firstOfValue(i) ? ys[i] + 4 : null));
  const labelYs = spreadOver(labelled, (y) => y, f);
  return data.milestones.map((m, i) => {
    return {
      id: m.id,
      y: ys[i],
      label: firstOfValue(i)
        ? {
            x: f.width - 2,
            y: labelYs[i],
            text: toUnit(m.valueLbs).toFixed(1),
            anchor: 'end' as const,
          }
        : null,
      crossing:
        m.projected === null
          ? null
          : { x: f.x(dayMs(m.projected.centreOn)), y: ys[i], label: null },
    };
  });
}

/** Spread the labels of the present marks only; an absent mark keeps no place. */
function spreadOver<T>(marks: readonly (T | null)[], yOf: (mark: T) => number, f: Frame) {
  const present = marks.flatMap((m, i) => (m === null ? [] : [{ i, y: yOf(m) }]));
  const spread = spreadLabels(
    present.map((p) => p.y),
    LABEL_GAP_PX,
    f.plot.top + 12,
    f.plot.bottom - 4,
  );
  const out = marks.map(() => 0);
  present.forEach((p, k) => (out[p.i] = spread[k]));
  return out;
}

/** The milestone's label, in fewer words when the full one would run past the plot. */
function titleOf(m: WeightMilestoneView, unit: MassUnit, today: string, room: number): string {
  const reached = reachedText(m, today);
  const withReached = (label: string) => (reached === null ? label : `${label} · ${reached}`);
  const full = withReached(milestoneLabel(m, unit));
  return labelWidth(full) <= room ? full : withReached(milestoneShortLabel(m, unit));
}

function crossingMark(m: WeightMilestoneView, y: number, f: Frame) {
  if (m.projected === null) return null;
  const text = crossingText(m.projected);
  return { x: f.x(dayMs(m.projected.centreOn)), y, text };
}

function placeCrossing(
  mark: { x: number; y: number; text: string } | null,
  labelY: number,
  f: Frame,
): MilestoneMark['crossing'] {
  if (mark === null) return null;
  const x = clampLabelX(mark.x, mark.text, f.plot.left, f.plot.right);
  return { x: mark.x, y: mark.y, label: { x, y: labelY, text: mark.text, anchor: 'middle' } };
}

/** Convert every weight in the payload the chart reads to the display unit. */
function inUnit(data: WeightOverview, toUnit: (lbs: number) => number): WeightOverview {
  const day = (p: DayValue) => ({ on: p.on, lbs: toUnit(p.lbs) });
  const projection = data.chart.projection;
  const planned = data.chart.plannedRate;
  const spread = data.chart.dailySpreadLbs;
  return {
    ...data,
    chart: {
      ...data.chart,
      readings: data.chart.readings.map(day),
      clinic: data.chart.clinic.map((run) => run.map((p) => ({ ...p, lbs: toUnit(p.lbs) }))),
      monthOnly: data.chart.monthOnly.map(day),
      trendSegments: data.chart.trendSegments.map((seg) => seg.map(day)),
      weeklyLine: data.chart.weeklyLine.map((run) => run.map(day)),
      projection: projection && {
        ...projection,
        points: projection.points.map((p) => ({
          on: p.on,
          centreLbs: toUnit(p.centreLbs),
          lowLbs: toUnit(p.lowLbs),
          highLbs: toUnit(p.highLbs),
        })),
      },
      dailySpreadLbs: spread === null ? null : toUnit(spread),
      plannedRate: planned && { ...planned, startLbs: toUnit(planned.startLbs) },
    },
    milestones: data.milestones.map((m) => ({ ...m, valueLbs: toUnit(m.valueLbs) })),
  };
}

function yTickLabels(f: Frame): TrendChartModel['yTicks'] {
  return valueTicks(f.domain.y).map((v) => {
    const y = f.y(v);
    const label: PlacedText = f.compact
      ? { x: f.plot.left + 2, y: y - 4, text: String(v), anchor: 'start' }
      : { x: f.plot.left - 6, y: y + 4, text: String(v), anchor: 'end' };
    return { y, label };
  });
}

export function buildTrendChart(
  source: WeightOverview,
  unit: MassUnit,
  range: WeightRange,
  box: TrendChartBox,
): TrendChartModel {
  const toUnit = (lbs: number) => convertMass(lbs, unit);
  const data = inUnit(source, toUnit);
  const f = frameFor(data, range, box);
  const shown = data.chart.readings.filter((p) => dayMs(p.on) >= f.domain.x.min);
  return {
    width: box.width,
    height: box.height,
    plot: f.plot,
    yTicks: yTickLabels(f),
    xTicks: timeTicks(f.domain.x, f.plot.right - f.plot.left).map((t) => ({
      x: f.x(t.ms),
      label: t.label,
    })),
    dots: shown.map((p) => ({ x: f.x(dayMs(p.on)), y: f.y(p.lbs) })),
    dotRadius: shown.length > 200 || box.width < 500 ? 1.6 : 2.5,
    trendPaths: trendPaths(data, f),
    weeklyPaths: weeklyPaths(data, f),
    today: todayMark(data, f),
    projection: projectionPaths(data, f),
    dailySpread: dailySpreadPaths(data, f),
    water: waterMark(data, f),
    settling: settlingMark(data, f),
    planned: plannedPath(data, f),
    milestones: milestoneMarks(source, unit, f, toUnit),
    clinic: clinicMarks(data, f),
    monthOnlyDots: monthOnlyDots(data, f),
    ringRadius: f.compact ? 2.2 : 3.5,
  };
}
