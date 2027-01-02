/**
 * The `#/weight` body-scan chart as positions (VW-1100): three titled bands on one time axis,
 * from the first test to today. Weight: the trend with each test's own scale weight. Fat and
 * lean mass: see `lab-mass-band.ts`. Waist: each reading under its 4-week mean. Each band
 * carries its unit in its title and at least three labelled grid lines. Nothing is drawn
 * between two tests, since nothing was measured there. Pure.
 */
import type { WaistReading, WeightOverview } from '../../read-models/weight-overview.js';
import { convertMass, type MassUnit } from '../../../ui/live/mass.js';
import { dayMs, linePath, scale, timeTicks } from './chart-geometry.js';
import {
  bandTitle,
  inDomain,
  LAB_INSET,
  timeDomain,
  valueAxis,
  valueDomain,
  type Band,
  type Frame,
} from './lab-chart-axes.js';
import { buildMassBand, type MassBand } from './lab-mass-band.js';
import type { PlacedText } from './trend-chart-model.js';
import { unitLabel } from './weight-model.js';

/** What the bars mean, under the chart. */
export const LAB_LEGEND =
  'Each test: the wide pale bar is how far one test can be off; the narrow solid bar is the smallest change a repeat test can see. Nothing was measured between tests.';

/** Narrower than this and the changes between tests go in a table under the chart. */
export const LAB_COMPACT_BELOW_PX = 560;

const TITLE_ROOM = 22;
const BAND_GAP = 18;
const AXIS_ROOM = 22;

export type WeightBand = Band & { trendPaths: string[]; scaleWeights: { x: number; y: number }[] };
export type WaistBand = Band & { dots: { x: number; y: number }[]; meanPaths: string[] };

export interface LabChartModel {
  width: number;
  height: number;
  plotLeft: number;
  plotRight: number;
  /** Where each test sits, as a faint line through every band. */
  testLines: { x: number; top: number; bottom: number }[];
  weightBand: WeightBand;
  massBand: MassBand;
  /** `null` without a waist reading in view. */
  waistBand: WaistBand | null;
  xLabels: PlacedText[];
}

function plotHeight(frame: Frame): number {
  return frame.compact ? 76 : 100;
}

function weightBand(data: WeightOverview, unit: MassUnit, frame: Frame, top: number): WeightBand {
  const plotTop = top + TITLE_ROOM;
  const bottom = plotTop + plotHeight(frame);
  const segments = data.chart.trendSegments
    .map((s) => s.filter((p) => inDomain(frame.domain, p.on)))
    .filter((s) => s.length > 1);
  const shown = (lbs: number) => convertMass(lbs, unit);
  const values = [...segments.flat().map((p) => p.lbs), ...data.lab.tests.map((t) => t.weightLbs)];
  const { y, grid } = valueAxis(valueDomain(values.map(shown), 4), plotTop, bottom);
  const at = (on: string, lbs: number) => ({ x: frame.x(dayMs(on)), y: y(shown(lbs)) });
  return {
    title: bandTitle(`Weight (${unitLabel(unit)})`, top),
    top,
    bottom,
    grid,
    trendPaths: segments.map((s) => linePath(s.map((p) => at(p.on, p.lbs)))),
    scaleWeights: data.lab.tests.map((t) => at(t.on, t.weightLbs)),
  };
}

function waistBand(data: WeightOverview, frame: Frame, top: number): WaistBand | null {
  const readings = data.waist.filter((r) => inDomain(frame.domain, r.on));
  if (readings.length === 0) return null;
  const plotTop = top + TITLE_ROOM;
  const bottom = plotTop + plotHeight(frame);
  const domain = valueDomain(
    readings.map((r) => r.inches),
    2,
  );
  const { y, grid } = valueAxis(domain, plotTop, bottom);
  const point = (r: WaistReading) => ({ x: frame.x(dayMs(r.on)), y: y(r.inches) });
  const means = data.waistMean
    .map((s) => s.filter((r) => inDomain(frame.domain, r.on)))
    .filter((s) => s.length > 1);
  return {
    title: bandTitle('Waist (in)', top),
    top,
    bottom,
    grid,
    dots: readings.map(point),
    meanPaths: means.map((s) => linePath(s.map(point))),
  };
}

function frameFor(data: WeightOverview, width: number): Frame {
  const domain = timeDomain(data.lab.tests, data.today);
  return {
    domain,
    x: scale(domain, LAB_INSET.left, width - LAB_INSET.right),
    compact: width < LAB_COMPACT_BELOW_PX,
  };
}

/** The chart, or `null` without a test to draw. */
export function buildLabChart(
  data: WeightOverview,
  unit: MassUnit,
  width: number,
): LabChartModel | null {
  if (data.lab.tests.length === 0) return null;
  const frame = frameFor(data, width);
  const weight = weightBand(data, unit, frame, 0);
  const mass = buildMassBand(data.lab, unit, frame, weight.bottom + BAND_GAP);
  const waist = waistBand(data, frame, mass.bottom + BAND_GAP);
  const plotBottom = waist?.bottom ?? mass.bottom;
  const plotTop = weight.top + TITLE_ROOM;
  return {
    width,
    height: plotBottom + AXIS_ROOM,
    plotLeft: LAB_INSET.left,
    plotRight: width - LAB_INSET.right,
    testLines: mass.tests.map((t) => ({ x: t.x, top: plotTop, bottom: plotBottom })),
    weightBand: weight,
    massBand: mass,
    waistBand: waist,
    xLabels: timeTicks(frame.domain, width - LAB_INSET.left - LAB_INSET.right).map((tick) => ({
      x: frame.x(tick.ms),
      y: plotBottom + 16,
      text: tick.label,
      anchor: 'middle',
    })),
  };
}
