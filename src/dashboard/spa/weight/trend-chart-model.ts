/**
 * The main `#/weight` chart as positions and paths (VW-1010): the daily readings as dots, the
 * trend as lines broken at gaps, a today marker, the projection's centre and band, the
 * milestone lines with their labels and projected spans, and the planned rate when there is
 * one. Pure over the read model, the display unit, the range and the box.
 */
import type {
  DayValue,
  WeightMilestoneView,
  WeightOverview,
} from '../../read-models/weight-overview.js';
import { convertMass, type MassUnit } from '../live-page/mass.js';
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
/** Room past today when there is no projection to fill it. */
const FUTURE_PAD_DAYS = 7;
const LABEL_GAP_PX = 17;
const DAY_MS = 86_400_000;

export const TREND_CHART_INSET = { left: 40, right: 12, top: 18, bottom: 24 } as const;

export interface PlacedText {
  x: number;
  y: number;
  text: string;
  anchor: 'start' | 'middle' | 'end';
}

export interface MilestoneMark {
  id: string;
  y: number;
  label: PlacedText;
  crossing: { x: number; y: number; label: PlacedText } | null;
}

export interface TrendChartModel {
  width: number;
  height: number;
  plot: { left: number; right: number; top: number; bottom: number };
  yTicks: { y: number; label: string }[];
  xTicks: { x: number; label: string }[];
  dots: { x: number; y: number }[];
  dotRadius: number;
  trendPaths: string[];
  today: { x: number; label: PlacedText };
  projection: { centre: string; band: string } | null;
  planned: string | null;
  milestones: MilestoneMark[];
}

interface Frame {
  x: (ms: number) => number;
  y: (lbs: number) => number;
  plot: TrendChartModel['plot'];
  domain: { x: Domain; y: Domain };
}

function xDomain(data: WeightOverview, range: WeightRange): Domain {
  const today = dayMs(data.today);
  const first = data.chart.readings[0];
  const start =
    range === 'All'
      ? Math.min(first === undefined ? today : dayMs(first.on), today - 28 * DAY_MS)
      : today - RANGE_DAYS[range] * DAY_MS;
  const end = data.chart.projection
    ? dayMs(data.chart.projection.horizonOn)
    : today + FUTURE_PAD_DAYS * DAY_MS;
  return { min: start, max: end };
}

function yDomain(data: WeightOverview, x: Domain): Domain {
  const inRange = (p: DayValue) => dayMs(p.on) >= x.min;
  const values = [
    ...data.chart.readings.filter(inRange).map((p) => p.lbs),
    ...data.chart.trendSegments
      .flat()
      .filter(inRange)
      .map((p) => p.lbs),
    ...(data.chart.projection?.points.flatMap((p) => [p.lowLbs, p.highLbs]) ?? []),
    ...data.milestones.map((m) => m.valueLbs),
  ];
  const raw = paddedDomain(values, 0) ?? { min: 0, max: 1 };
  const pad = Math.max(0.5, (raw.max - raw.min) * 0.06);
  return { min: raw.min - pad, max: raw.max + pad };
}

function frameFor(data: WeightOverview, range: WeightRange, width: number, height: number) {
  const inset = TREND_CHART_INSET;
  const plot = {
    left: inset.left,
    right: width - inset.right,
    top: inset.top,
    bottom: height - inset.bottom,
  };
  const domain = { x: xDomain(data, range), y: yDomain(data, xDomain(data, range)) };
  return {
    plot,
    domain,
    x: scale(domain.x, plot.left, plot.right),
    y: scale(domain.y, plot.bottom, plot.top),
  } satisfies Frame;
}

function trendPaths(data: WeightOverview, f: Frame): string[] {
  return data.chart.trendSegments
    .map((seg) => seg.filter((p) => dayMs(p.on) >= f.domain.x.min))
    .filter((seg) => seg.length > 1)
    .map((seg) => linePath(seg.map((p) => ({ x: f.x(dayMs(p.on)), y: f.y(p.lbs) }))));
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

function plannedPath(data: WeightOverview, f: Frame): string | null {
  const line = data.chart.plannedRate;
  if (line === null) return null;
  const fromMs = Math.max(dayMs(line.startOn), f.domain.x.min);
  const lbsAt = (ms: number) =>
    line.startLbs + (line.lbsPerWeek * (ms - dayMs(line.startOn))) / (7 * DAY_MS);
  return linePath([fromMs, f.domain.x.max].map((ms) => ({ x: f.x(ms), y: f.y(lbsAt(ms)) })));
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
  const crossings = data.milestones.map((m, i) => crossingMark(data, m, ys[i], f));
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

function crossingMark(data: WeightOverview, m: WeightMilestoneView, y: number, f: Frame) {
  const projection = data.chart.projection;
  if (m.projected === null || projection === null) return null;
  const text = crossingText(m.projected, projection.horizonOn);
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
  return {
    ...data,
    chart: {
      readings: data.chart.readings.map(day),
      trendSegments: data.chart.trendSegments.map((seg) => seg.map(day)),
      projection: projection && {
        ...projection,
        points: projection.points.map((p) => ({
          on: p.on,
          centreLbs: toUnit(p.centreLbs),
          lowLbs: toUnit(p.lowLbs),
          highLbs: toUnit(p.highLbs),
        })),
      },
      plannedRate: planned && {
        ...planned,
        startLbs: toUnit(planned.startLbs),
        lbsPerWeek: toUnit(planned.lbsPerWeek),
      },
    },
    milestones: data.milestones.map((m) => ({ ...m, valueLbs: toUnit(m.valueLbs) })),
  };
}

export function buildTrendChart(
  source: WeightOverview,
  unit: MassUnit,
  range: WeightRange,
  box: { width: number; height: number },
): TrendChartModel {
  const toUnit = (lbs: number) => convertMass(lbs, unit);
  const data = inUnit(source, toUnit);
  const f = frameFor(data, range, box.width, box.height);
  const shown = data.chart.readings.filter((p) => dayMs(p.on) >= f.domain.x.min);
  return {
    ...box,
    plot: f.plot,
    yTicks: valueTicks(f.domain.y).map((v) => ({ y: f.y(v), label: String(v) })),
    xTicks: timeTicks(f.domain.x, f.plot.right - f.plot.left).map((t) => ({
      x: f.x(t.ms),
      label: t.label,
    })),
    dots: shown.map((p) => ({ x: f.x(dayMs(p.on)), y: f.y(p.lbs) })),
    dotRadius: shown.length > 200 || box.width < 500 ? 1.6 : 2.5,
    trendPaths: trendPaths(data, f),
    today: todayMark(data, f),
    projection: projectionPaths(data, f),
    planned: plannedPath(data, f),
    milestones: milestoneMarks(source, unit, f, toUnit),
  };
}
