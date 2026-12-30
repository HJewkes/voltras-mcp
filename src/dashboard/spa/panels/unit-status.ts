// What the top bar says about the units beside the Bluetooth icon (VW-1273). The weight is given
// only while a cable is loaded. Anything the server has not said reads as "May be loaded". Pure.

import { UNIT_LINES as LINES } from '../../../coach-copy/dashboard.js';
import { fillSlots } from '../../../coach-copy/fill.js';
import type { Snapshot, SnapshotDeviceEntry } from '../adapter';
import { sharedBarUnits, unitReporting } from '../bar-lane';
import { limbSide } from '../limb';
import { formatMass, type MassUnit } from '../live-page/mass';
import { loadStateOf } from './live-view';

type PollStatus = 'ok' | 'stale' | 'error';
type LoadState = NonNullable<SnapshotDeviceEntry['loadState']>;
export type UnitTone = 'quiet' | 'loaded' | 'doubt' | 'missing';

export interface UnitLine {
  text: string;
  tone: UnitTone;
}

export interface UnitStatusInput {
  snapshot: Snapshot | null;
  status: PollStatus;
  /** A tap changed a load and nobody could confirm it. */
  hasLoadDoubt: boolean;
  displayUnit: MassUnit;
}

const DOUBT: UnitLine = { text: LINES.mayBeLoaded.text, tone: 'doubt' };
const SIDES = { left: LINES.left.text, right: LINES.right.text };

/** One line, or two when the units do not agree. Empty before the first answer. */
export function unitLines(input: UnitStatusInput): UnitLine[] {
  const { snapshot, status, hasLoadDoubt } = input;
  if (status !== 'ok' || hasLoadDoubt) return [DOUBT];
  if (snapshot === null) return [];
  const load = loadLines(snapshot, input.displayUnit);
  const missing = missingLines(snapshot);
  if (load.length + missing.length > 0) return [...load, ...missing].slice(0, 2);
  return [
    isAnyConnected(snapshot)
      ? { text: LINES.connected.text, tone: 'quiet' }
      : { text: LINES.none.text, tone: 'missing' },
  ];
}

export function isAnyConnected(snapshot: Snapshot | null): boolean {
  return snapshot?.devices.some(({ device }) => device.connected === true) ?? false;
}

/** A unit that dropped off while loaded still counts: the server keeps it as unknown. */
function stateOf({ device, loadState }: SnapshotDeviceEntry): LoadState {
  return loadState ?? (device.connected === true ? 'unknown' : 'unloaded');
}

function loadLines(snapshot: Snapshot, unit: MassUnit): UnitLine[] {
  const units = [...snapshot.devices].sort((a, b) => rank(a) - rank(b));
  const held = units.filter((entry) => stateOf(entry) === 'loaded');
  const unsure = units.filter((entry) => stateOf(entry) === 'unknown');
  const isSplit = held.length + unsure.length === 1 && units.length > 1;
  if (held.length === 0) {
    if (unsure.length === 0) return isDoubtElsewhere(snapshot) ? [DOUBT] : [];
    return [isSplit ? sided(unsure[0]!, DOUBT) : DOUBT];
  }
  const text = [LINES.loaded.text, weightWords(held, unit)].filter(Boolean).join(' ');
  const loaded: UnitLine = { text, tone: 'loaded' };
  if (unsure.length > 0) return [sided(unsure[0]!, DOUBT), sided(held[0]!, loaded)];
  return [isSplit ? sided(held[0]!, loaded) : loaded];
}

/** The server's word for all units together, and the live page's for a bar with a silent unit. */
function isDoubtElsewhere(snapshot: Snapshot): boolean {
  if (snapshot.mayBeLoaded === true) return true;
  return sharedBarUnits(snapshot) !== null && loadStateOf(snapshot) === 'unknown';
}

const rank = (entry: SnapshotDeviceEntry): number => (limbSide(entry) === 'right' ? 1 : 0);

/** `Left: loaded 40 lb`, when the other unit is not in the same state. */
function sided(entry: SnapshotDeviceEntry, line: UnitLine): UnitLine {
  const side = limbSide(entry);
  if (side === null) return line;
  const state = line.text.charAt(0).toLowerCase() + line.text.slice(1);
  return { ...line, text: `${SIDES[side]}: ${state}` };
}

/** Empty when a loaded unit has not said its weight. */
function weightWords(held: readonly SnapshotDeviceEntry[], displayUnit: MassUnit): string {
  const loads = held.flatMap(({ device }) =>
    unitReporting(device) && device.weightLbs != null
      ? [String(formatMass(device.weightLbs, displayUnit).value)]
      : [],
  );
  if (loads.length < held.length) return '';
  const unit = displayUnit === 'kg' ? 'kg' : 'lb';
  const [left, right] = loads;
  if (right === undefined) return `${left} ${unit}`;
  if (left === right) return `${left} ${unit} each`;
  return `${fillSlots(LINES.both.text, { left: left!, right })} ${unit}`;
}

/** The side of a pair that has no unit on it, while the other side does. */
function missingLines(snapshot: Snapshot): UnitLine[] {
  if (!isAnyConnected(snapshot)) return [];
  return snapshot.devices.flatMap((entry) => {
    const side = limbSide(entry);
    if (side === null || entry.device.connected === true) return [];
    return [{ text: fillSlots(LINES.missing.text, { side: SIDES[side] }), tone: 'missing' }];
  });
}
