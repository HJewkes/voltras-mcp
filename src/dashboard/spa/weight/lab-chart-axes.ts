/**
 * Shapes and scales shared by the `#/weight` body-scan chart (VW-1100): the time domain from
 * the first test to today, value domains, and grid lines with at least three round values.
 * Pure.
 */
import type { LabTest } from '../../read-models/lab-masses.js';
import { dayMs, scale, valueTicks, type Domain } from './chart-geometry.js';
import type { PlacedText } from './trend-chart-model.js';

const DAY_MS = 86_400_000;
/** The shortest span the axis covers, so a test from last week still has room around it. */
const MIN_SPAN_DAYS = 56;

export const LAB_INSET = { left: 44, right: 16 };

export interface GridLine {
  y: number;
  label: PlacedText;
}

export interface Band {
  title: PlacedText;
  top: number;
  bottom: number;
  grid: GridLine[];
}

/** The time axis every band shares. */
export interface Frame {
  x: (ms: number) => number;
  domain: Domain;
  compact: boolean;
}

export function span(d: Domain): number {
  return d.max - d.min;
}

export function timeDomain(tests: readonly LabTest[], today: string): Domain {
  const first = dayMs(tests[0].on);
  const end = Math.max(dayMs(today), dayMs(tests[tests.length - 1].on));
  const start = Math.min(first, end - MIN_SPAN_DAYS * DAY_MS);
  const pad = Math.max(10 * DAY_MS, (end - start) * 0.04);
  return { min: start - pad, max: end + pad };
}

export function inDomain(domain: Domain, on: string): boolean {
  const ms = dayMs(on);
  return ms >= domain.min && ms <= domain.max;
}

/** A domain `width` wide, centred on the middle of `values`. */
export function centredDomain(values: readonly number[], width: number): Domain {
  const mid = (Math.min(...values) + Math.max(...values)) / 2;
  return { min: mid - width / 2, max: mid + width / 2 };
}

/** `values`' extent padded a tenth either side, and never narrower than `minSpan`. */
export function valueDomain(values: readonly number[], minSpan: number): Domain {
  const extent = Math.max(...values) - Math.min(...values);
  return centredDomain(values, Math.max(minSpan, extent * 1.2));
}

/** At least three round values inside `domain`. */
function gridValues(domain: Domain): number[] {
  const inside = (target: number) =>
    valueTicks(domain, target).filter((v) => v >= domain.min && v <= domain.max);
  for (let target = 3; target <= 12; target++) {
    if (inside(target).length >= 3) return inside(target);
  }
  return inside(12);
}

/** A value scale from `domain` onto `[bottom, top]` px, and its labelled grid lines. */
export function valueAxis(domain: Domain, top: number, bottom: number) {
  const y = scale(domain, bottom, top);
  const grid = gridValues(domain).map(
    (v): GridLine => ({
      y: y(v),
      label: { x: LAB_INSET.left - 6, y: y(v) + 4, text: String(v), anchor: 'end' },
    }),
  );
  return { y, grid };
}

export function bandTitle(text: string, top: number): PlacedText {
  return { x: LAB_INSET.left, y: top + 13, text, anchor: 'start' };
}
