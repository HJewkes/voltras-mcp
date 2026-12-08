/**
 * Body-scan tests as fat mass and lean mass (VW-1100): the `#/weight` page's lab panel.
 *
 * Only air-displacement (`bodpod`) tests count. Each becomes two masses in pounds, fat as the
 * test's weight times its percentage and lean as the rest, with two error figures: how far
 * one test can sit from the truth, and the smallest change a repeat test on the same machine
 * can see. Nothing is estimated between two tests; the page gets the change from one test to
 * the next, and a change no larger than a repeat test can see is "too small to tell", never a
 * gain or a loss.
 *
 * A test's machine is its `measurementProtocol` as written, compared without case or spacing.
 * A test without one is never taken to share a machine with another, since the repeat figure
 * holds only on one machine. A row whose note or protocol says it was estimated is not a test.
 *
 * PURE. Days are LOCAL calendar days ('YYYY-MM-DD'). This module never asks for a test.
 */
import { BODY_FAT_SOURCE_TIERS } from '../../analytics/body-fat-sources.js';
import { localDate } from '../../analytics/training-days.js';
import type { BodyRow } from './weight-series.js';

/** One test's error against a reference method, in points (C15, via `BODY_FAT_SOURCE_TIERS`). */
export const LAB_ACCURACY_PCT_POINTS = BODY_FAT_SOURCE_TIERS.bodpod.absoluteSeePctPoints!;

/**
 * The smallest change a repeat test can see, in points: VW-370's smallest real change derived
 * from a 1.7% test-retest CV (C1). It holds for one machine and protocol only. It is a
 * detection threshold, not a change SEE, so `BODY_FAT_SOURCE_TIERS` does not carry it.
 */
export const LAB_REPEAT_PCT_POINTS = 1.6;

const ESTIMATED = /\bestimat/i;

/** How much of a test's date is known: the stored reading's `date_precision` (VW-1101). */
export type LabDatePrecision = 'day' | 'month';

export interface LabTest {
  on: string;
  datePrecision: LabDatePrecision;
  weightLbs: number;
  fatPct: number;
  fatLbs: number;
  leanLbs: number;
  /** Half-width of one test's error, in pounds of either mass. */
  accuracyLbs: number;
  /** The smallest change a repeat test on this machine can see, in pounds. */
  repeatLbs: number;
}

export type MassVerdict = 'gain' | 'loss' | 'too_small_to_tell';

export interface MassChange {
  lbs: number;
  verdict: MassVerdict;
}

/** From one test to the next. Weight is the scale's, read on both test days. */
export interface LabChange {
  fromOn: string;
  toOn: string;
  /** How much of each end's date is known (VW-1101); a month-only end never prints a day. */
  fromDatePrecision: LabDatePrecision;
  toDatePrecision: LabDatePrecision;
  weightLbs: number;
  fat: MassChange;
  lean: MassChange;
  /** The repeat figure at the heavier of the two tests: a change this size or less is noise. */
  smallestLbs: number;
  /**
   * `same` when both tests name one machine. Otherwise the repeat figure is a floor, not a
   * promise: `different` machines, or `not_stated` when either test names none.
   */
  machine: MachineMatch;
}

export type MachineMatch = 'same' | 'different' | 'not_stated';

export interface LabMasses {
  tests: LabTest[];
  changes: LabChange[];
}

interface ScanRow {
  on: string;
  measuredAt: string;
  machine: string | null;
  weightLbs: number;
  fatPct: number;
  datePrecision: LabDatePrecision;
}

function machineOf(row: BodyRow): string | null {
  const text = row.measurementProtocol?.trim().replace(/\s+/g, ' ').toLowerCase();
  return text === undefined || text === '' ? null : text;
}

function isEstimate(row: BodyRow): boolean {
  return ESTIMATED.test(row.note ?? '') || ESTIMATED.test(row.measurementProtocol ?? '');
}

function scanRows(rows: readonly BodyRow[], today: string): ScanRow[] {
  return rows
    .filter((row) => row.bodyFatSource === 'bodpod' && row.bodyFatPct !== undefined)
    .filter((row) => !isEstimate(row) && localDate(row.measuredAt) <= today)
    .sort((a, b) => a.measuredAt.localeCompare(b.measuredAt))
    .map((row) => ({
      on: localDate(row.measuredAt),
      measuredAt: row.measuredAt,
      machine: machineOf(row),
      weightLbs: row.bodyweightLbs,
      fatPct: row.bodyFatPct!,
      datePrecision: row.datePrecision ?? 'day',
    }));
}

function pointsToLbs(points: number, weightLbs: number): number {
  return (points / 100) * weightLbs;
}

function testOf(row: ScanRow): LabTest {
  const fatLbs = pointsToLbs(row.fatPct, row.weightLbs);
  return {
    on: row.on,
    datePrecision: row.datePrecision,
    weightLbs: row.weightLbs,
    fatPct: row.fatPct,
    fatLbs,
    leanLbs: row.weightLbs - fatLbs,
    accuracyLbs: pointsToLbs(LAB_ACCURACY_PCT_POINTS, row.weightLbs),
    repeatLbs: pointsToLbs(LAB_REPEAT_PCT_POINTS, row.weightLbs),
  };
}

function massChange(lbs: number, smallestLbs: number): MassChange {
  if (Math.abs(lbs) <= smallestLbs) return { lbs, verdict: 'too_small_to_tell' };
  return { lbs, verdict: lbs > 0 ? 'gain' : 'loss' };
}

function machineMatch(a: string | null, b: string | null): MachineMatch {
  if (a === null || b === null) return 'not_stated';
  return a === b ? 'same' : 'different';
}

function changeBetween(earlier: ScanRow, later: ScanRow): LabChange {
  const [a, b] = [testOf(earlier), testOf(later)];
  const smallestLbs = Math.max(a.repeatLbs, b.repeatLbs);
  return {
    fromOn: a.on,
    toOn: b.on,
    fromDatePrecision: a.datePrecision,
    toDatePrecision: b.datePrecision,
    weightLbs: b.weightLbs - a.weightLbs,
    fat: massChange(b.fatLbs - a.fatLbs, smallestLbs),
    lean: massChange(b.leanLbs - a.leanLbs, smallestLbs),
    smallestLbs,
    machine: machineMatch(earlier.machine, later.machine),
  };
}

/** The tests up to `today`, oldest first, and the change from each to the next. */
export function labMasses(rows: readonly BodyRow[], today: string): LabMasses {
  const scans = scanRows(rows, today);
  return {
    tests: scans.map(testOf),
    changes: scans.slice(1).map((later, i) => changeBetween(scans[i], later)),
  };
}
