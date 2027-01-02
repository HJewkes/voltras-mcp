/**
 * The words for a change between two body-scan tests (VW-1100), on the chart and in the
 * table the page falls back to. A mass change is signed, or "too small to tell" when it is no
 * larger than a repeat test can see; nothing says better or worse. Pure.
 */
import type {
  LabChange,
  LabDatePrecision,
  MachineMatch,
  MassChange,
} from '../../read-models/lab-masses.js';
import type { MassUnit } from '../../../ui/live/mass.js';
import { massNumber, monthText, signedMass } from './weight-model.js';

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

/** The table's short form of "too small to tell"; {@link TOO_SMALL_NOTE} says what it means. */
export const TOO_SMALL = 'too small';
export const TOO_SMALL_NOTE = '"too small" means too small for the test to tell.';

export interface LabChangeRow {
  from: string;
  to: string;
  note: string | null;
  weight: string;
  fat: string;
  lean: string;
  repeat: string;
}

function shortDay(on: string, withYear: boolean): string {
  const options: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', timeZone: 'UTC' };
  if (withYear) options.year = 'numeric';
  return new Date(`${on}T00:00:00Z`).toLocaleDateString('en-US', options);
}

/**
 * Each pair of tests as "May 5" and "Oct 14", read top to bottom: a date carries its year
 * only where the year changes from the date before it, and the first only outside this year.
 * A date known only to its month is "Jan 2025", always with its year (VW-1101).
 */
function shortSpans(changes: readonly LabChange[], today: string): [string, string][] {
  let year = today.slice(0, 4);
  const day = (on: string, precision: LabDatePrecision) => {
    const text = precision === 'month' ? monthText(on) : shortDay(on, on.slice(0, 4) !== year);
    year = on.slice(0, 4);
    return text;
  };
  return changes.map((c) => [day(c.fromOn, c.fromDatePrecision), day(c.toOn, c.toDatePrecision)]);
}

function tableMass(change: MassChange, unit: MassUnit): string {
  return change.verdict === 'too_small_to_tell' ? TOO_SMALL : signedMass(change.lbs, unit);
}

/** One table row per pair of tests, oldest first. */
export function labChangeRows(
  changes: readonly LabChange[],
  unit: MassUnit,
  today: string,
): LabChangeRow[] {
  const spans = shortSpans(changes, today);
  return changes.map((c, i) => ({
    from: spans[i][0],
    to: spans[i][1],
    note: machineNote(c),
    weight: signedMass(c.weightLbs, unit),
    fat: tableMass(c.fat, unit),
    lean: tableMass(c.lean, unit),
    repeat: repeatText(c, unit),
  }));
}
