/**
 * The fat-and-lean band of the `#/weight` body-scan chart (VW-1100). Each test is two points,
 * each with a wide pale bar (how far one test can be off) and a narrow solid one (the smallest
 * change a repeat test can see). When fat and lean sit so far apart that one scale would
 * flatten both, lean gets a row above fat at the same pounds per pixel, so equal changes look
 * equal. The change from one test to the next is printed between them, or left to a table
 * when it does not fit. Pure.
 */
import type { LabMasses } from '../../read-models/lab-masses.js';
import { convertMass, type MassUnit } from '../live-page/mass.js';
import { dayMs, labelWidth, type Domain } from './chart-geometry.js';
import {
  bandTitle,
  centredDomain,
  LAB_INSET,
  valueAxis,
  valueDomain,
  type Frame,
  type GridLine,
} from './lab-chart-axes.js';
import { changeLines } from './lab-change-text.js';
import type { PlacedText } from './trend-chart-model.js';
import { unitLabel } from './weight-model.js';

export const CHANGE_FONT_PX = 11;
const CHANGE_LINE_PX = 14;
const TITLE_ROOM = 22;
const ROW_GAP = 14;
/** The smallest span a mass row covers, in the display unit. */
const MIN_ROW_SPAN = 6;

export interface MassRow {
  top: number;
  bottom: number;
  grid: GridLine[];
  /** Which mass a row holds, when lean and fat have a row each. */
  name: PlacedText | null;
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
  fat: MassMark;
  lean: MassMark;
}

export interface MassBand {
  title: PlacedText;
  top: number;
  bottom: number;
  /** One row for both masses, or lean above fat at one scale. */
  rows: MassRow[];
  tests: LabMark[];
  /** The change between each pair of tests, or `null` when it does not fit: a table instead. */
  changes: { lines: PlacedText[] }[] | null;
}

interface Shown {
  x: number;
  hollow: boolean;
  fat: number;
  lean: number;
  accuracy: number;
  repeat: number;
}

function shownTests(lab: LabMasses, unit: MassUnit, frame: Frame): Shown[] {
  const shown = (lbs: number) => convertMass(lbs, unit);
  return lab.tests.map((t) => ({
    x: frame.x(dayMs(t.on)),
    hollow: t.datePrecision !== 'day',
    fat: shown(t.fatLbs),
    lean: shown(t.leanLbs),
    accuracy: shown(t.accuracyLbs),
    repeat: shown(t.repeatLbs),
  }));
}

function extent(values: readonly number[]): number {
  return Math.max(...values) - Math.min(...values);
}

/** Both masses with each test's error either side. */
function reach(tests: readonly Shown[], mass: 'fat' | 'lean'): number[] {
  return tests.flatMap((t) => [t[mass] - t.accuracy, t[mass] + t.accuracy]);
}

/** One domain for both, or one each at the same width when one would flatten both. */
export function massDomains(fat: readonly number[], lean: readonly number[]): Domain[] {
  const own = Math.max(extent(fat), extent(lean));
  if (extent([...fat, ...lean]) <= 2 * own) return [valueDomain([...fat, ...lean], MIN_ROW_SPAN)];
  const width = Math.max(MIN_ROW_SPAN, own * 1.25);
  return [centredDomain(lean, width), centredDomain(fat, width)];
}

function rowHeight(frame: Frame): number {
  return frame.compact ? 92 : 118;
}

/** The lines between each pair of tests, from `top`, or `null` if any pair is too close. */
function changeLabels(
  lab: LabMasses,
  tests: readonly Shown[],
  unit: MassUnit,
  frame: Frame,
): { lines: PlacedText[] }[] | null {
  if (frame.compact) return null;
  const labels = lab.changes.map((change, i) => {
    const lines = changeLines(change, unit);
    const room = tests[i + 1].x - tests[i].x;
    const fits = room >= Math.max(...lines.map((l) => labelWidth(l, CHANGE_FONT_PX))) + 12;
    const mid = (tests[i].x + tests[i + 1].x) / 2;
    const placed = lines.map(
      (text, k): PlacedText => ({ x: mid, y: 11 + k * CHANGE_LINE_PX, text, anchor: 'middle' }),
    );
    return fits ? { lines: placed } : null;
  });
  return labels.every((l) => l !== null) ? labels : null;
}

function stripHeight(labels: { lines: PlacedText[] }[] | null): number {
  if (labels === null || labels.length === 0) return ROW_GAP;
  return Math.max(...labels.map((l) => l.lines.length)) * CHANGE_LINE_PX + 10;
}

function shifted(labels: { lines: PlacedText[] }[] | null, by: number) {
  return labels?.map((l) => ({ lines: l.lines.map((t) => ({ ...t, y: t.y + by })) })) ?? null;
}

function massMark(value: number, t: Shown, y: (v: number) => number): MassMark {
  const bar = (half: number) => ({ top: y(value + half), bottom: y(value - half) });
  const text = value.toFixed(0);
  return {
    y: y(value),
    accuracy: bar(t.accuracy),
    repeat: bar(t.repeat),
    label: { x: t.x + 12, y: y(value) + 4, text, anchor: 'start' },
  };
}

function row(domain: Domain, top: number, height: number, name: string | null) {
  const { y, grid } = valueAxis(domain, top, top + height);
  const label: PlacedText | null =
    name === null ? null : { x: LAB_INSET.left + 4, y: top + 11, text: name, anchor: 'start' };
  return { y, row: { top, bottom: top + height, grid, name: label } };
}

interface Reach {
  fat: number[];
  lean: number[];
}

/** Lean above fat at one scale, with the changes between them. */
function splitRows(domains: Domain[], top: number, frame: Frame, strip: number) {
  const height = rowHeight(frame);
  const lean = row(domains[0], top, height, 'lean mass');
  const fat = row(domains[1], top + height + strip, height, 'fat mass');
  return { leanY: lean.y, fatY: fat.y, rows: [lean.row, fat.row], stripTop: top + height };
}

/** One row for both: the changes in the gap between lean and fat if they fit, else above. */
function singleRow(domain: Domain, top: number, frame: Frame, strip: number, reach: Reach) {
  const height = rowHeight(frame) * 2 + ROW_GAP * 3;
  const inRow = row(domain, top, height, null);
  const gapTop = inRow.y(Math.min(...reach.lean));
  const gapBottom = inRow.y(Math.max(...reach.fat));
  const both = gapBottom - gapTop >= strip + 8 ? inRow : row(domain, top + strip, height, null);
  const stripTop = both === inRow ? (gapTop + gapBottom - strip) / 2 : top;
  return { leanY: both.y, fatY: both.y, rows: [both.row], stripTop };
}

export function buildMassBand(lab: LabMasses, unit: MassUnit, frame: Frame, top: number): MassBand {
  const tests = shownTests(lab, unit, frame);
  const masses = { fat: reach(tests, 'fat'), lean: reach(tests, 'lean') };
  const domains = massDomains(masses.fat, masses.lean);
  const labels = changeLabels(lab, tests, unit, frame);
  const strip = stripHeight(labels);
  const layout =
    domains.length === 2
      ? splitRows(domains, top + TITLE_ROOM, frame, strip)
      : singleRow(domains[0], top + TITLE_ROOM, frame, strip, masses);
  return {
    title: bandTitle(`Fat and lean mass (${unitLabel(unit)})`, top),
    top,
    bottom: layout.rows[layout.rows.length - 1].bottom,
    rows: layout.rows,
    tests: tests.map((t) => ({
      x: t.x,
      hollow: t.hollow,
      fat: massMark(t.fat, t, layout.fatY),
      lean: massMark(t.lean, t, layout.leanY),
    })),
    changes: shifted(labels, layout.stripTop),
  };
}
