// The words beside a planned weight (VW-1176), shared by the plan page and the wall so the two
// cannot say different things about one number. Pure.

import type { PlannedWeightReading } from '../../plan/planned-weight-view.js';
import { formatMass, type MassUnit } from './live-page/mass.js';

/** `value` with what it counts: `80 lb total (40 each)`, or `80 lb, each or total?`. */
export function withWeightReading(
  value: string,
  reading: PlannedWeightReading | undefined,
  unit: MassUnit,
): string {
  if (reading?.counts === 'unclear') return `${value}, each or total?`;
  if (reading?.counts === 'each_or_pair') return `${value}, each or pair?`;
  if (reading?.counts === 'each' || reading?.counts === 'each_dumbbell') return `${value} each`;
  if (reading?.counts === 'pair') return `${value} pair${eachText(reading, unit)}`;
  if (reading?.counts !== 'total') return value;
  return `${value} total${eachText(reading, unit)}`;
}

const eachText = ({ eachLbs }: PlannedWeightReading, unit: MassUnit): string =>
  eachLbs === undefined ? '' : ` (${formatMass(eachLbs, unit).value} each)`;

/** The number a set of the lift is logged at: one dumbbell's for a pair, else the plan's own. */
export function loggedScaleLbs(
  weightLbs: number,
  reading: PlannedWeightReading | undefined,
): number {
  return reading?.counts === 'pair' ? (reading.eachLbs ?? weightLbs) : weightLbs;
}

/** On a wall of totals, one unit's number needs the mark as much as one nobody explained. */
const MARKED_ON_WALL: ReadonlySet<PlannedWeightReading['counts']> = new Set([
  'each',
  'unclear',
  'each_or_pair',
]);

/** Whether a wall that shows a shared bar's total may show this number with no mark on it. */
export function isWallNumberClear(reading: PlannedWeightReading | undefined): boolean {
  return reading === undefined || !MARKED_ON_WALL.has(reading.counts);
}

/** The planned load a screen names: on a shared bar, what the two units add up to once set. */
export function shownPlannedLbs(
  weightLbs: number,
  reading: PlannedWeightReading | undefined,
): number {
  const isSettable = reading?.counts === 'total' && reading.eachLbs !== undefined;
  return isSettable ? reading.eachLbs! * 2 : weightLbs;
}

/**
 * A planned load as the cells of titan's `SetsRepsLoad`: `140` and `lb`, or `80` and
 * `lb total (40 each)`. A dash for no load. Always pounds, as on the load card. A total is what the
 * two units add up to once set, so 45 on a bar reads `44 lb total (22 each)`.
 */
export function plannedLoadCells(
  weightLbs: number | null | undefined,
  reading: PlannedWeightReading | undefined,
): { load: number | string; unit: string } {
  if (weightLbs == null) return { load: '—', unit: 'lb' };
  return {
    load: shownPlannedLbs(weightLbs, reading),
    unit: withWeightReading('lb', reading, 'lbs'),
  };
}
