/**
 * One lane for a bar two units share (VW-1105).
 *
 * When the active exercise's units are joined rigidly (`snapshot.unitCoupling`, VW-1097)
 * and both units are bound, the two cables cannot move apart, so the wall reads them as one
 * lift: one lane of bar speed, one count, one load, and a "units agree" chip in place of a
 * left/right comparison. A gap between the two units is the instrument, never the lifter.
 *
 * Display only. Nothing here arms, loads or releases a unit, and nothing that does reads it.
 * Every readout that tells the lifter the bar is loaded takes the WORST case of the two
 * units: a unit that is not reporting is treated as loaded, and the readout says so.
 *
 * Pure projection of the `/api/snapshot` view model; no protocol detail.
 */
import { getRepRangeOfMotion, type Rep } from '@voltras/workout-analytics';
import {
  repMeanVelocityMps,
  settledReps,
  type Snapshot,
  type SnapshotBarRig,
  type SnapshotDevice,
  type SnapshotDeviceEntry,
} from './adapter';
import { estimateFromCables } from '../../analytics/bar-load.js';
import {
  approxBarFigure,
  BAR_WEIGHT_NOT_MEASURED,
  barSourceNote,
} from '../../analytics/bar-load-text.js';
import { findLimbEntry, type LimbSide } from './limb';
import { formatMass, type MassUnit } from '../../ui/live/mass';

/** A rep's speed gap between the units that counts against agreement, m/s (engineering default). */
export const BAR_SPEED_GAP_MPS = 0.08;
/** A rep's cable-travel gap between the units that counts against agreement, metres. */
export const BAR_TRAVEL_GAP_M = 0.04;
/** How many reps must show a gap before the chip turns amber. */
export const BAR_GAP_REPS = 3;

/** The two units of a shared bar, by the slot each is bound to. */
export interface BarUnits {
  left: SnapshotDeviceEntry;
  right: SnapshotDeviceEntry;
}

/**
 * The two units of a bar they share, or null when this is not one: the exercise is not
 * rigidly coupled, or the two unit slots are not both bound. A unit that dropped keeps its
 * slot (and so its entry), so a bar with one silent unit is still a bar here.
 */
export function sharedBarUnits(snapshot: Snapshot | null): BarUnits | null {
  if (snapshot?.unitCoupling !== 'rigid') return null;
  const left = findLimbEntry(snapshot.devices, 'left');
  const right = findLimbEntry(snapshot.devices, 'right');
  return left !== undefined && right !== undefined ? { left, right } : null;
}

/** Whether a unit is reporting now: connected, and not showing a cached pre-drop state. */
export function unitReporting(device: SnapshotDevice): boolean {
  return device.connected !== false && device.isStale !== true;
}

/** The units that are not reporting, in left-then-right order. */
export function silentUnits(units: BarUnits): LimbSide[] {
  const sides: LimbSide[] = [];
  if (!unitReporting(units.left.device)) sides.push('left');
  if (!unitReporting(units.right.device)) sides.push('right');
  return sides;
}

function settledOf(entry: SnapshotDeviceEntry): readonly Rep[] {
  return settledReps(entry.sets?.active?.reps ?? []);
}

/** The mean of two unit readings, or the one that exists. */
function meanOf(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return (a + b) / 2;
}

/**
 * The bar's per-rep speed, m/s: for each rep, the mean of the two units' mean concentric
 * speeds. A rep only one unit has reported is plotted once that unit has settled the next
 * rep too, so a late event from the other unit does not draw a rep twice or hold the lane
 * back for a whole set; with the other unit not reporting, at once. A rep with no speed on
 * either unit draws at 0, as on one unit.
 */
export function mergeBarVelocities(units: BarUnits): number[] {
  const left = settledOf(units.left);
  const right = settledOf(units.right);
  const both = Math.min(left.length, right.length);
  const ahead = left.length >= right.length ? left : right;
  // A unit that is not reporting will send nothing more, so the lane stops waiting for it.
  const waitFor = silentUnits(units).length === 0 ? 1 : 0;
  const plotted = Math.max(both, ahead.length - waitFor);
  const out: number[] = [];
  for (let i = 0; i < plotted; i += 1) {
    const l = left[i] === undefined ? null : repMeanVelocityMps(left[i]);
    const r = right[i] === undefined ? null : repMeanVelocityMps(right[i]);
    out.push(meanOf(l, r) ?? 0);
  }
  return out;
}

/** Velocity loss over the bar's merged speeds: best rep against the last, as one unit's is. */
export function barVelocityLossPct(velocities: readonly number[]): number | null {
  if (velocities.length < 2) return null;
  const best = Math.max(...velocities);
  if (best <= 0) return 0;
  return ((best - velocities[velocities.length - 1]) / best) * 100;
}

/** Reps both units have settled where `gap` reports a difference over `limit`. */
function gappedReps(
  units: BarUnits,
  gap: (left: Rep, right: Rep) => number | null,
  limit: number,
): number {
  const left = settledOf(units.left);
  const right = settledOf(units.right);
  let count = 0;
  for (let i = 0; i < Math.min(left.length, right.length); i += 1) {
    const g = gap(left[i], right[i]);
    if (g !== null && g > limit) count += 1;
  }
  return count;
}

function speedGap(left: Rep, right: Rep): number | null {
  const l = repMeanVelocityMps(left);
  const r = repMeanVelocityMps(right);
  return l === null || r === null ? null : Math.abs(l - r);
}

function travelGap(left: Rep, right: Rep): number | null {
  const l = getRepRangeOfMotion(left);
  const r = getRepRangeOfMotion(right);
  return Number.isFinite(l) && Number.isFinite(r) ? Math.abs(l - r) : null;
}

/** What the agreement chip says. `silent` outranks a disagreement: it is the safety case. */
export type BarChip =
  | { state: 'agree' }
  | { state: 'disagree' }
  | { state: 'silent'; sides: LimbSide[] };

/**
 * The chip in place of the left/right callout. Amber when a unit is not reporting, or when
 * the units' speed or cable travel differ beyond the thresholds on {@link BAR_GAP_REPS}
 * reps or more. An instrument note: it never blocks or triggers anything.
 */
export function barChip(units: BarUnits): BarChip {
  const sides = silentUnits(units);
  if (sides.length > 0) return { state: 'silent', sides };
  const speed = gappedReps(units, speedGap, BAR_SPEED_GAP_MPS);
  const travel = gappedReps(units, travelGap, BAR_TRAVEL_GAP_M);
  return speed >= BAR_GAP_REPS || travel >= BAR_GAP_REPS
    ? { state: 'disagree' }
    : { state: 'agree' };
}

function unitNames(sides: readonly LimbSide[]): string {
  return sides.length === 2 ? 'Units' : `${sides[0] === 'left' ? 'Left' : 'Right'} unit`;
}

/** The chip's words. */
export function barChipText(chip: BarChip): string {
  if (chip.state === 'agree') return 'Units agree';
  if (chip.state === 'disagree') return 'Units disagree: check the rig';
  const verb = chip.sides.length === 2 ? 'are' : 'is';
  return `${unitNames(chip.sides)} ${verb} not reporting: treat the bar as loaded`;
}

/**
 * The bar's load (VW-1105, VW-1112): the total large, the sum small under it. On a weighed bar
 * the total is the estimate on the bar, marked `≈`; on a bar nobody weighed it is the cables
 * only and the small text says the bar weight is not measured. With a unit not reporting
 * there is no total, and the small text says to treat the bar as loaded.
 */
export interface BarLoad {
  /**
   * The total in the display unit: the cables' sum, or `≈ 94` (or `≈ 92-96`) on a weighed bar.
   * Null when a unit's setting is unknown.
   */
  total: { value: number | string; unit: MassUnit } | null;
  /** The small text under the total. */
  caption: string;
}

function knownWeightLbs(device: SnapshotDevice): number | null {
  if (!unitReporting(device)) return null;
  return typeof device.weightLbs === 'number' && Number.isFinite(device.weightLbs)
    ? device.weightLbs
    : null;
}

/** The two cables' settings as `40 + 40`, a `?` for a unit whose setting is unknown. */
function partsText(parts: readonly (number | null)[], unit: MassUnit): string {
  return parts.map((lbs) => (lbs === null ? '?' : String(formatMass(lbs, unit).value))).join(' + ');
}

/** `+ 14 bar`, or `− 3 bar` for a counterweighted carriage. */
function rigMassText(massLbs: number, unit: MassUnit): string {
  const value = formatMass(Math.abs(massLbs), unit).value;
  return `${massLbs < 0 ? '−' : '+'} ${value} bar`;
}

/**
 * The rig a bar's load is read against: null when the bar names none, `'not_carried'` when the
 * snapshot does not say which rig it was, so nothing may be claimed about its weight.
 */
export type BarRigSource = SnapshotBarRig | null | 'not_carried';

/** Both settings known: the estimate on a weighed bar, else the cables with the bar unknown. */
function knownBarLoad(cableLbs: number, sum: string, unit: MassUnit, rig: BarRigSource): BarLoad {
  if (rig === 'not_carried') {
    return { total: formatMass(cableLbs, unit), caption: `${sum} · cables only` };
  }
  const estimate = estimateFromCables(cableLbs, rig ?? undefined);
  if (estimate.kind !== 'estimate') {
    return {
      total: formatMass(cableLbs, unit),
      caption: `${sum} · cables only, ${BAR_WEIGHT_NOT_MEASURED}`,
    };
  }
  const figure = (lbs: number) => String(formatMass(lbs, unit).value);
  const range = estimate.range === undefined ? '' : `, ${approxBarFigure(estimate, figure)}`;
  return {
    total: { value: `≈ ${figure(estimate.barLbs)}`, unit },
    caption:
      `on the bar${barSourceNote(estimate)}${range} · ` +
      `${sum} cables ${rigMassText(estimate.rigMassLbs, unit)}`,
  };
}

/**
 * The load readout from two per-unit settings in lbs (null = unknown or not reporting).
 * `silent` names the units not reporting; an unknown setting on a reporting unit is still
 * unknown, so it never reads as an unloaded cable. `rig` is the bar's rig; only a weighed
 * rig adds a bar weight.
 */
export function barLoadFrom(
  parts: readonly [number | null, number | null],
  silent: readonly LimbSide[],
  unit: MassUnit,
  rig: BarRigSource = null,
): BarLoad {
  const sum = `${partsText(parts, unit)} ${unit}`;
  const [left, right] = parts;
  if (left !== null && right !== null) return knownBarLoad(left + right, sum, unit, rig);
  const why =
    silent.length > 0 ? `${unitNames(silent).toLowerCase()} not reporting` : 'unit setting unknown';
  return { total: null, caption: `${sum} · ${why}: treat the bar as loaded` };
}

/**
 * The session's live load on a shared bar, in lbs: the cables' total, or null when either
 * unit's setting is unknown, so no readout falls back to one cable's lighter number.
 * `undefined` when the snapshot is not a shared bar.
 */
export function barTotalLbs(snapshot: Snapshot | null): number | null | undefined {
  const units = sharedBarUnits(snapshot);
  if (units === null) return undefined;
  const left = knownWeightLbs(units.left.device);
  const right = knownWeightLbs(units.right.device);
  return left === null || right === null ? null : left + right;
}

/** The live load of a bar from its two units' current settings. */
export function barLoad(
  units: BarUnits,
  unit: MassUnit,
  rig: SnapshotBarRig | null = null,
): BarLoad {
  return barLoadFrom(
    [knownWeightLbs(units.left.device), knownWeightLbs(units.right.device)],
    silentUnits(units),
    unit,
    rig,
  );
}

/** What the wall draws for a shared bar: the chip and the live load. */
export interface BarView {
  chip: BarChip;
  load: BarLoad;
}

/** The bar's chip and load, or null when the snapshot is not a shared bar. */
export function deriveBarView(snapshot: Snapshot | null, unit: MassUnit): BarView | null {
  const units = sharedBarUnits(snapshot);
  if (units === null) return null;
  return { chip: barChip(units), load: barLoad(units, unit, snapshot?.barRig ?? null) };
}

/** The bar's one live lane: per-rep speeds, the count they make, and the loss over them. */
export interface BarLane {
  velocitiesMps: number[];
  repCount: number;
  velocityLossPct: number | null;
}

/** The bar's lane while either unit has a set open, else null. */
export function deriveBarLane(snapshot: Snapshot | null): BarLane | null {
  const units = sharedBarUnits(snapshot);
  if (units === null) return null;
  if (!units.left.sets?.active && !units.right.sets?.active) return null;
  const velocitiesMps = mergeBarVelocities(units);
  return {
    velocitiesMps,
    repCount: velocitiesMps.length,
    velocityLossPct: barVelocityLossPct(velocitiesMps),
  };
}
