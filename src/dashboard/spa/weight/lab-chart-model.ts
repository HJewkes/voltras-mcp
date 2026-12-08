/**
 * The `#/weight` body-scan chart as positions (VW-1100): three panels on one time axis, from
 * the first test to today. On top the weight trend with each test's own weight; in the middle
 * each test's fat and lean mass, with a wide faint bar for one test's error and a short thick
 * one for the smallest change a repeat test can see; below the waist with its 4-week mean.
 * Nothing is drawn between two tests, since nothing was measured there. Pure.
 */
import type { LabMasses, LabTest } from '../../read-models/lab-masses.js';
import type { WaistReading, WeightOverview } from '../../read-models/weight-overview.js';
import { convertMass, type MassUnit } from '../live-page/mass.js';
import {
  dayMs,
  linePath,
  paddedDomain,
  scale,
  timeTicks,
  valueTicks,
  type Domain,
} from './chart-geometry.js';
import type { PlacedText } from './trend-chart-model.js';
import { massNumber, seriesDayText, signedMass, unitLabel } from './weight-model.js';

const DAY_MS = 86_400_000;

/** What the bars mean, under the chart. */
export const LAB_LEGEND =
  'Each test: the wide bar is how far one test can be off, the thick bar the smallest change a repeat test can see. Nothing was measured between tests.';
const INSET = { left: 40, right: 14 };
const PANEL_GAP = 18;
const AXIS_ROOM = 20;
/** The shortest span the axis covers, so a test from last week still has room around it. */
const MIN_SPAN_DAYS = 56;

export const LAB_PANEL_HEIGHTS = { weight: 110, mass: 220, waist: 110 } as const;

export interface Panel {
  top: number;
  bottom: number;
  ticks: PlacedText[];
}

export interface MassMark {
  y: number;
  accuracy: { top: number; bottom: number };
  repeat: { top: number; bottom: number };
  label: PlacedText;
}

export interface LabMark {
  x: number;
  /** A date known only to the month is drawn hollow. */
  hollow: boolean;
  weightY: number;
  fat: MassMark;
  lean: MassMark;
}

export interface LabChartModel {
  width: number;
  height: number;
  /** Where each test sits, as a faint line through every panel. */
  testLines: { x: number; top: number; bottom: number }[];
  weightPanel: Panel & { trendPaths: string[] };
  massPanel: Panel & { tests: LabMark[]; fatLabel: PlacedText; leanLabel: PlacedText };
  /** `null` without a waist reading in view. */
  waistPanel: (Panel & { dots: { x: number; y: number }[]; meanPaths: string[] }) | null;
  xLabels: PlacedText[];
}

function timeDomain(tests: readonly LabTest[], today: string): Domain {
  const first = dayMs(tests[0].on);
  const end = Math.max(dayMs(today), dayMs(tests[tests.length - 1].on));
  const start = Math.min(first, end - MIN_SPAN_DAYS * DAY_MS);
  const pad = Math.max(10 * DAY_MS, (end - start) * 0.04);
  return { min: start - pad, max: end + pad };
}

function inDomain(domain: Domain, on: string): boolean {
  const ms = dayMs(on);
  return ms >= domain.min && ms <= domain.max;
}

function valueAxis(values: readonly number[], top: number, bottom: number) {
  const raw = paddedDomain(values, 0)!;
  const pad = Math.max(1, (raw.max - raw.min) * 0.08);
  const domain = { min: raw.min - pad, max: raw.max + pad };
  const y = scale(domain, bottom, top);
  const ticks = valueTicks(domain, 3).map(
    (v): PlacedText => ({ x: INSET.left - 6, y: y(v) + 4, text: String(v), anchor: 'end' }),
  );
  return { y, panel: { top, bottom, ticks } };
}

function weightPanel(
  data: WeightOverview,
  unit: MassUnit,
  x: (ms: number) => number,
  domain: Domain,
  top: number,
): LabChartModel['weightPanel'] & { yOf: (lbs: number) => number } {
  const bottom = top + LAB_PANEL_HEIGHTS.weight;
  const segments = data.chart.trendSegments
    .map((s) => s.filter((p) => inDomain(domain, p.on)))
    .filter((s) => s.length > 1);
  const values = [...segments.flat().map((p) => p.lbs), ...data.lab.tests.map((t) => t.weightLbs)];
  const axis = valueAxis(
    values.map((v) => convertMass(v, unit)),
    top,
    bottom,
  );
  const yOf = (lbs: number) => axis.y(convertMass(lbs, unit));
  return {
    ...axis.panel,
    yOf,
    trendPaths: segments.map((s) => linePath(s.map((p) => ({ x: x(dayMs(p.on)), y: yOf(p.lbs) })))),
  };
}

function massMark(
  massLbs: number,
  test: LabTest,
  yOf: (lbs: number) => number,
  labelBelow: boolean,
  x: number,
  unit: MassUnit,
): MassMark {
  const y = yOf(massLbs);
  const bar = (half: number) => ({ top: yOf(massLbs + half), bottom: yOf(massLbs - half) });
  const accuracy = bar(test.accuracyLbs);
  const text = convertMass(massLbs, unit).toFixed(0);
  const labelY = labelBelow ? accuracy.bottom + 13 : accuracy.top - 5;
  return {
    y,
    accuracy,
    repeat: bar(test.repeatLbs),
    label: { x, y: labelY, text, anchor: 'middle' },
  };
}

function massPanel(
  lab: LabMasses,
  unit: MassUnit,
  x: (ms: number) => number,
  top: number,
): Omit<LabChartModel['massPanel'], 'tests'> & {
  marks: (weightY: (t: LabTest) => number) => LabMark[];
} {
  const bottom = top + LAB_PANEL_HEIGHTS.mass;
  const values = lab.tests.flatMap((t) => [
    t.fatLbs - t.accuracyLbs - 0.03 * t.weightLbs,
    t.leanLbs + t.accuracyLbs + 0.03 * t.weightLbs,
  ]);
  const axis = valueAxis(
    values.map((v) => convertMass(v, unit)),
    top,
    bottom,
  );
  const yOf = (lbs: number) => axis.y(convertMass(lbs, unit));
  const at = (t: LabTest) => x(dayMs(t.on));
  return {
    ...axis.panel,
    leanLabel: { x: INSET.left + 4, y: top + 10, text: 'lean mass', anchor: 'start' },
    fatLabel: { x: INSET.left + 4, y: bottom - 2, text: 'fat mass', anchor: 'start' },
    marks: (weightY) =>
      lab.tests.map((t) => ({
        x: at(t),
        hollow: t.datePrecision !== 'day',
        weightY: weightY(t),
        fat: massMark(t.fatLbs, t, yOf, true, at(t), unit),
        lean: massMark(t.leanLbs, t, yOf, false, at(t), unit),
      })),
  };
}

function waistPanel(
  data: WeightOverview,
  x: (ms: number) => number,
  domain: Domain,
  top: number,
): LabChartModel['waistPanel'] {
  const readings = data.waist.filter((r) => inDomain(domain, r.on));
  if (readings.length === 0) return null;
  const bottom = top + LAB_PANEL_HEIGHTS.waist;
  const axis = valueAxis(
    readings.map((r) => r.inches),
    top,
    bottom,
  );
  const point = (r: WaistReading) => ({ x: x(dayMs(r.on)), y: axis.y(r.inches) });
  const means = data.waistMean
    .map((s) => s.filter((r) => inDomain(domain, r.on)))
    .filter((s) => s.length > 1);
  return {
    ...axis.panel,
    dots: readings.map(point),
    meanPaths: means.map((s) => linePath(s.map(point))),
  };
}

/** The chart, or `null` without a test to draw. */
export function buildLabChart(
  data: WeightOverview,
  unit: MassUnit,
  width: number,
): LabChartModel | null {
  const { tests } = data.lab;
  if (tests.length === 0) return null;
  const domain = timeDomain(tests, data.today);
  const x = scale(domain, INSET.left, width - INSET.right);
  const weight = weightPanel(data, unit, x, domain, 4);
  const mass = massPanel(data.lab, unit, x, weight.bottom + PANEL_GAP);
  const waist = waistPanel(data, x, domain, mass.bottom + PANEL_GAP);
  const plotBottom = waist?.bottom ?? mass.bottom;
  const { yOf, ...weightOnly } = weight;
  const { marks, ...massOnly } = mass;
  return {
    width,
    height: plotBottom + AXIS_ROOM,
    testLines: tests.map((t) => ({ x: x(dayMs(t.on)), top: weight.top, bottom: plotBottom })),
    weightPanel: weightOnly,
    massPanel: { ...massOnly, tests: marks((t) => yOf(t.weightLbs)) },
    waistPanel: waist,
    xLabels: timeTicks(domain, width - INSET.left - INSET.right).map((tick) => ({
      x: x(tick.ms),
      y: plotBottom + 15,
      text: tick.label,
      anchor: 'middle',
    })),
  };
}

/** A mass change as the page says it: signed, or "too small to tell" when a test cannot see it. */
function massChangeText(change: LabMasses['changes'][number]['fat'], unit: MassUnit): string {
  if (change.verdict === 'too_small_to_tell') return 'too small to tell';
  return `${signedMass(change.lbs, unit)} ${unitLabel(unit)}`;
}

const MACHINE_NOTE: Record<LabMasses['changes'][number]['machine'], string> = {
  same: '',
  different: '; different machines',
  not_stated: '; machine not stated',
};

/**
 * One line per pair of tests: the scale's change beside the fat and lean change, and the
 * smallest change a repeat test sees. Never a word for better or worse.
 */
export function labChangeLines(lab: LabMasses, unit: MassUnit, today: string): string[] {
  const first = lab.tests[0]?.on ?? today;
  const u = unitLabel(unit);
  const day = (on: string) => seriesDayText(on, first, today);
  return lab.changes.map((c) => {
    const weight = `weight ${signedMass(c.weightLbs, unit)} ${u}`;
    const masses = `fat ${massChangeText(c.fat, unit)}, lean ${massChangeText(c.lean, unit)}`;
    const floor = `a repeat test sees ±${massNumber(c.smallestLbs, unit)} ${u}`;
    return `${day(c.fromOn)} to ${day(c.toOn)}: ${weight}, ${masses} (${floor}${MACHINE_NOTE[c.machine]})`;
  });
}
