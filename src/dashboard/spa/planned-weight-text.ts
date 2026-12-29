// The words beside a planned weight (VW-1176), shared by the plan page and the wall so the two
// cannot say different things about one number. Pure.

import type { PlannedWeightReading } from '../../plan/planned-weight-view';
import { formatMass, type MassUnit } from './live-page/mass';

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
