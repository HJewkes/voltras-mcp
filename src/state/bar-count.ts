// One rep count for a bar that two units share (VW-1102).
//
// On a rigid bar both cables move together, so the two units should count the same reps.
// When they do not, the set keeps the LOWER count, unless the extra rep shows as a full
// rep on both cables at that moment: then one unit missed a rep the bar really made.
// Both units' own counts stay on their rows, untouched; this module only reads them.
//
// The gap between the units is an instrument note, never a finding about the lifter: the
// bar holds both cables at one position, so a difference is the units, not the body.
//
// Nothing that arms, releases or unloads a unit reads this module.

import { getRepRangeOfMotion } from '@voltras/workout-analytics';
import type { Rep } from '@voltras/workout-analytics';

import { countDeviceRepList } from './rep-count-disagreement.js';
import type { SetHead, StoredSet, StoredSide } from '../store/types.js';

/** Two rep events on the two cables within this many ms are the same bar rep. */
export const BAR_REP_MATCH_WINDOW_MS = 500;

/** A cable rep is full travel when it covers at least this share of the set's median travel. */
export const FULL_TRAVEL_SHARE = 0.8;

/** One cable rep as the server segmented it: when its lift ended and how far it travelled. */
export interface CableRep {
  endMs: number;
  travelM: number;
}

/** One unit's reading of a bar set. */
export interface BarUnitReading {
  setId: string;
  /** Where the unit stood, when known. Names the unit, never the lifter's limb. */
  side?: StoredSide;
  deviceId?: string;
  /** The unit's own count, absent when it reported none. */
  deviceCount?: number;
  /** When the unit reported each rep, when its per-rep list was kept. */
  deviceRepTimesMs?: readonly number[];
  /** The server's own reps on this cable, which show where the cable really went. */
  cableReps: readonly CableRep[];
}

/**
 * How the count was reached:
 * - `units_agree`: both units counted the same.
 * - `lower_unit`: they differed and the extra rep did not show on both cables.
 * - `extra_rep_on_both_cables`: they differed and the extra rep showed as a full rep on both.
 * - `one_unit_count`: only one unit reported a count.
 * - `server_count`: neither did; the lower of the server's two counts.
 */
export type BarCountBasis =
  | 'units_agree'
  | 'lower_unit'
  | 'extra_rep_on_both_cables'
  | 'one_unit_count'
  | 'server_count';

/** What one unit read, for the note. `count` is null when the unit reported nothing. */
export interface BarUnitCount {
  setId: string;
  side: StoredSide | null;
  deviceId: string | null;
  count: number | null;
}

export interface BarCount {
  count: number;
  basis: BarCountBasis;
  /** True when the two units' readings differ, including one unit reporting none. */
  unitsDisagree: boolean;
  /** Left unit first, then right, then a unit of unknown position; ties by set id. */
  units: [BarUnitCount, BarUnitCount];
  /** The set id of the unit that read higher, when one did. */
  higherSetId: string | null;
}

/** The section 3.3 rule: one count for the bar from its two units' readings. */
export function countBarReps(first: BarUnitReading, second: BarUnitReading): BarCount {
  const [a, b] = orderUnits(first, second);
  if (a.deviceCount !== undefined && b.deviceCount !== undefined) {
    return countFromDevices(a, b, a.deviceCount, b.deviceCount);
  }
  if (a.deviceCount !== undefined || b.deviceCount !== undefined) {
    const count = a.deviceCount ?? b.deviceCount ?? 0;
    const counted = a.deviceCount !== undefined ? a : b;
    return result(a, b, count, 'one_unit_count', [a.deviceCount, b.deviceCount], counted.setId);
  }
  const serverA = a.cableReps.length;
  const serverB = b.cableReps.length;
  const higher = serverA === serverB ? null : serverA > serverB ? a.setId : b.setId;
  return result(a, b, Math.min(serverA, serverB), 'server_count', [serverA, serverB], higher);
}

function countFromDevices(
  a: BarUnitReading,
  b: BarUnitReading,
  countA: number,
  countB: number,
): BarCount {
  if (countA === countB) return result(a, b, countA, 'units_agree', [countA, countB], null);
  const [high, low] = countA > countB ? [a, b] : [b, a];
  const lower = Math.min(countA, countB);
  const extras = Math.min(confirmedExtraReps(high, low), Math.abs(countA - countB));
  const basis = extras > 0 ? 'extra_rep_on_both_cables' : 'lower_unit';
  return result(a, b, lower + extras, basis, [countA, countB], high.setId);
}

/**
 * The higher unit's reps the lower unit's list has no partner for, kept only when both
 * cables show a full rep at that moment. With either per-rep list missing nothing can be
 * checked, so no extra rep is credited.
 */
function confirmedExtraReps(high: BarUnitReading, low: BarUnitReading): number {
  if (high.deviceRepTimesMs === undefined || low.deviceRepTimesMs === undefined) return 0;
  const unmatched = unmatchedTimes(high.deviceRepTimesMs, low.deviceRepTimesMs);
  return unmatched.filter(
    (t) => fullCableRepAt(high.cableReps, t) && fullCableRepAt(low.cableReps, t),
  ).length;
}

/** Times in `from` with no unused partner in `against` within the match window. */
function unmatchedTimes(from: readonly number[], against: readonly number[]): number[] {
  const used = new Set<number>();
  return [...from]
    .sort((x, y) => x - y)
    .filter((t) => {
      const partner = nearestUnused(against, used, t);
      if (partner === undefined) return true;
      used.add(partner);
      return false;
    });
}

function nearestUnused(times: readonly number[], used: Set<number>, t: number): number | undefined {
  let best: number | undefined;
  times.forEach((candidate, index) => {
    const gap = Math.abs(candidate - t);
    if (used.has(index) || gap > BAR_REP_MATCH_WINDOW_MS) return;
    if (best === undefined || gap < Math.abs((times[best] ?? Infinity) - t)) best = index;
  });
  return best;
}

/** True when the cable made a full-travel rep ending within the match window of `t`. */
function fullCableRepAt(reps: readonly CableRep[], t: number): boolean {
  const full = FULL_TRAVEL_SHARE * medianTravel(reps);
  return reps.some(
    (rep) => Math.abs(rep.endMs - t) <= BAR_REP_MATCH_WINDOW_MS && rep.travelM >= full && full > 0,
  );
}

function medianTravel(reps: readonly CableRep[]): number {
  const sorted = reps.map((rep) => rep.travelM).sort((x, y) => x - y);
  if (sorted.length === 0) return 0;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[mid] ?? 0)
    : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

function result(
  a: BarUnitReading,
  b: BarUnitReading,
  count: number,
  basis: BarCountBasis,
  readings: [number | undefined, number | undefined],
  higherSetId: string | null,
): BarCount {
  const [readA, readB] = readings;
  return {
    count,
    basis,
    unitsDisagree: readA !== readB,
    units: [unitCount(a, readA), unitCount(b, readB)],
    higherSetId: readA === readB ? null : higherSetId,
  };
}

function unitCount(unit: BarUnitReading, count: number | undefined): BarUnitCount {
  return {
    setId: unit.setId,
    side: unit.side ?? null,
    deviceId: unit.deviceId ?? null,
    count: count ?? null,
  };
}

/**
 * Left unit first, then right, then unknown, ties by set id: whichever unit closed first,
 * the note reads alike.
 */
function orderUnits(x: BarUnitReading, y: BarUnitReading): [BarUnitReading, BarUnitReading] {
  const rank = (unit: BarUnitReading): number =>
    unit.side === 'left' ? 0 : unit.side === 'right' ? 1 : 2;
  const byRank = rank(x) - rank(y);
  const swap = byRank > 0 || (byRank === 0 && y.setId < x.setId);
  return swap ? [y, x] : [x, y];
}

/** `units 8/9, counted 8 (left unit 8, right unit 9)`: the instrument note, plain words. */
export function describeBarCount(bar: BarCount): string {
  const [a, b] = bar.units;
  const read = (unit: BarUnitCount): string =>
    unit.count === null ? 'no count' : String(unit.count);
  const detail = bar.units
    .map((unit, i) => `${unitName(unit, i)} ${unit.count === null ? 'sent no count' : unit.count}`)
    .join(', ');
  return `units ${read(a)}/${read(b)}, counted ${bar.count} (${detail})`;
}

function unitName(unit: BarUnitCount, index: number): string {
  if (unit.side === 'left' || unit.side === 'right') return `${unit.side} unit`;
  return index === 0 ? 'first unit' : 'second unit';
}

/** True when both rows of a pair say their units were joined on one bar or handle. */
export function isRigidPair(
  a: Pick<StoredSet, 'coupling'>,
  b: Pick<StoredSet, 'coupling'>,
): boolean {
  return a.coupling === 'rigid' && b.coupling === 'rigid';
}

const deviceCountOf = (set: SetHead): number | undefined =>
  set.firmwareRepCount ?? countDeviceRepList(set.firmwareRepsJson);

/** Whether the pair's count rests on the rep rows: the units differ, or neither counted. */
export function needsRepRows(a: SetHead, b: SetHead): boolean {
  const [countA, countB] = [deviceCountOf(a), deviceCountOf(b)];
  return countA === undefined ? countB === undefined : countB !== undefined && countA !== countB;
}

const hasRepRows = (set: SetHead): set is StoredSet => Array.isArray(set.reps);

/** One stored row as a unit reading. The unit's side is its own `side`, never a limb. */
export function barUnitFromStoredSet(set: SetHead): BarUnitReading {
  const deviceCount = deviceCountOf(set);
  const times = deviceRepTimes(set.firmwareRepsJson);
  return {
    setId: set.id,
    ...(set.side !== undefined ? { side: set.side } : {}),
    ...(set.deviceId !== undefined ? { deviceId: set.deviceId } : {}),
    ...(deviceCount !== undefined ? { deviceCount } : {}),
    ...(times !== undefined ? { deviceRepTimesMs: times } : {}),
    cableReps: hasRepRows(set)
      ? set.reps.map((rep: Rep) => ({
          endMs: rep.concentric.endTime,
          travelM: getRepRangeOfMotion(rep),
        }))
      : [],
  };
}

/** The bar count for a stored rigid pair. Throws rather than count without rows it needs. */
export function barCountOfStoredPair(a: SetHead, b: SetHead): BarCount {
  if (needsRepRows(a, b) && !(hasRepRows(a) && hasRepRows(b))) {
    throw new Error(`the bar count of '${a.id}' and '${b.id}' needs their rep rows`);
  }
  return countBarReps(barUnitFromStoredSet(a), barUnitFromStoredSet(b));
}

/** The times in a stored per-rep list, or undefined when it is absent or unreadable. */
function deviceRepTimes(json: string | undefined): number[] | undefined {
  if (json === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(json);
    if (!Array.isArray(parsed)) return undefined;
    const times = parsed.map((entry: unknown) =>
      typeof entry === 'object' && entry !== null ? (entry as { ts?: unknown }).ts : undefined,
    );
    return times.every((t): t is number => typeof t === 'number') ? times : undefined;
  } catch {
    return undefined;
  }
}
