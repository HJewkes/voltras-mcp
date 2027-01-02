// The words beside a planned weight (VW-1176), shared by the plan page and the wall so the two
// cannot say different things about one number. Pure.

import type { PlannedWeightReading } from '../../plan/planned-weight-view';
import { formatMass, type MassUnit } from '../../ui/live/mass';

/** `value` with what it counts: `80 lb total (40 each)`, or `80 lb, each or total?`. */
export function withWeightReading(
  value: string,
  reading: PlannedWeightReading | undefined,
  unit: MassUnit,
): string {
  if (reading?.counts === 'unclear') return `${value}, each or total?`;
  if (reading?.counts === 'each') return `${value} each`;
  if (reading?.counts !== 'total') return value;
  if (reading.eachLbs === undefined) return `${value} total`;
  return `${value} total (${formatMass(reading.eachLbs, unit).value} each)`;
}

/** Whether a wall that shows a shared bar's total may show this number with no mark on it. */
export function isWallNumberClear(reading: PlannedWeightReading | undefined): boolean {
  return reading === undefined || reading.counts === 'total' || reading.counts === 'plain';
}

/** The planned load a screen names: on a shared bar, what the two units add up to once set. */
export function shownPlannedLbs(
  weightLbs: number,
  reading: PlannedWeightReading | undefined,
): number {
  return reading?.eachLbs === undefined ? weightLbs : reading.eachLbs * 2;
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
