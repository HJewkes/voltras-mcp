/**
 * The words for a change between two body-scan tests (VW-1100), on the chart and in the
 * table the page falls back to. A mass change is signed, or "too small to tell" when it is no
 * larger than a repeat test can see; nothing says better or worse. Pure.
 */
import type { LabChange, MachineMatch, MassChange } from '../../read-models/lab-masses.js';
import type { MassUnit } from '../live-page/mass.js';
import { massNumber, seriesDayText, signedMass } from './weight-model.js';

export const TOO_SMALL_TO_TELL = 'too small to tell';

const MACHINE_NOTE: Record<MachineMatch, string | null> = {
  same: null,
  different: 'different machines',
  not_stated: 'machine not stated',
};

/** A mass change in the display unit, without the unit. */
export function massChangeText(change: MassChange, unit: MassUnit): string {
  return change.verdict === 'too_small_to_tell' ? TOO_SMALL_TO_TELL : signedMass(change.lbs, unit);
}

export function machineNote(change: LabChange): string | null {
  return MACHINE_NOTE[change.machine];
}

/** What a repeat test can see, as "±3.2". */
export function repeatText(change: LabChange, unit: MassUnit): string {
  return `±${massNumber(change.smallestLbs, unit)}`;
}

/** The lines printed on the chart between two tests; the band's title carries the unit. */
export function changeLines(change: LabChange, unit: MassUnit): string[] {
  const note = machineNote(change);
  return [
    `weight ${signedMass(change.weightLbs, unit)}`,
    `fat ${massChangeText(change.fat, unit)}`,
    `lean ${massChangeText(change.lean, unit)}`,
    `a repeat test sees ${repeatText(change, unit)}`,
    ...(note === null ? [] : [note]),
  ];
}

export interface LabChangeRow {
  from: string;
  to: string;
  note: string | null;
  weight: string;
  fat: string;
  lean: string;
  repeat: string;
}

/** One table row per pair of tests, oldest first. */
export function labChangeRows(
  changes: readonly LabChange[],
  unit: MassUnit,
  today: string,
): LabChangeRow[] {
  const first = changes[0]?.fromOn ?? today;
  const day = (on: string) => seriesDayText(on, first, today);
  return changes.map((c) => ({
    from: day(c.fromOn),
    to: day(c.toOn),
    note: machineNote(c),
    weight: signedMass(c.weightLbs, unit),
    fat: massChangeText(c.fat, unit),
    lean: massChangeText(c.lean, unit),
    repeat: repeatText(c, unit),
  }));
}
