// What the top bar says about each unit beside its Bluetooth logo (VW-1273): the load, "–" when the
// unit reports that its cable is free, and "?" whenever nobody knows. Pure.

import { UNIT_LINES as LINES } from '../../coach-copy/dashboard.js';
import { fillSlots } from '../../coach-copy/fill.js';
import type { Snapshot, SnapshotDeviceEntry } from '../../dashboard/spa/adapter';
import { sharedBarUnits, unitReporting } from '../../dashboard/spa/bar-lane';
import { limbSide, type LimbSide } from '../../dashboard/spa/limb';
import { formatMass, type MassUnit } from './mass';
import { loadStateOf } from './live-view';

type PollStatus = 'ok' | 'stale' | 'error';
/** `lost` was here and is not now; `none` is no unit at all. */
export type UnitLink = 'connected' | 'lost' | 'none';

export interface UnitReading {
  key: string;
  link: UnitLink;
  /** What stands beside the logo. Null when there is nothing to say of a load. */
  load: string | null;
  isDoubt: boolean;
  /** The whole of it in words, for a screen reader. */
  label: string;
}

/** Units that are away and may hold a load (VW-1281). Absent on an older server. */
type UnitSnapshot = Snapshot & { rememberedLoads?: readonly { side: LimbSide | null }[] };

export interface UnitStatusInput {
  snapshot: UnitSnapshot | null;
  status: PollStatus;
  /** The slots a tap changed a load on that nobody could confirm. */
  doubtedSlots: readonly string[];
  displayUnit: MassUnit;
}

interface Unit {
  key: string;
  side: LimbSide | null;
  link: UnitLink;
  state: 'free' | 'loaded' | 'unknown';
  weightLbs: number | null;
}

const NOBODY: Unit = { key: 'none', side: null, link: 'none', state: 'free', weightLbs: null };

/** One reading per unit, left first. Always at least one. */
export function unitReadings(input: UnitStatusInput): UnitReading[] {
  const { snapshot, status, displayUnit } = input;
  const known = snapshot === null ? [] : unitsIn(snapshot, input.doubtedSlots);
  const units = known.length === 0 ? [NOBODY] : known;
  const isServerSure = status === 'ok' && !isDoubtUnclaimed(snapshot, units);
  return units.map((unit) => readingOf(isServerSure ? unit : inDoubt(unit, status), displayUnit));
}

function unitsIn(snapshot: UnitSnapshot, doubtedSlots: readonly string[]): Unit[] {
  const isAllFree = snapshot.mayBeLoaded === false;
  const isBarUnknown = sharedBarUnits(snapshot) !== null && loadStateOf(snapshot) === 'unknown';
  const inSlots = snapshot.devices.filter(hasUnit).map((entry): Unit => {
    const isUnsure =
      doubtedSlots.includes(entry.slotId) || (isBarUnknown && !unitReporting(entry.device));
    return {
      key: entry.slotId,
      side: limbSide(entry),
      link: entry.device.connected === true ? 'connected' : 'lost',
      state: isUnsure ? 'unknown' : stateOf(entry, isAllFree),
      weightLbs: unitReporting(entry.device) ? (entry.device.weightLbs ?? null) : null,
    };
  });
  return withRemembered(inSlots, snapshot.rememberedLoads ?? []).sort((a, b) => rank(a) - rank(b));
}

/** Whether a slot has a unit, or had one: the empty first slot has neither. */
function hasUnit(entry: SnapshotDeviceEntry): boolean {
  const { connected, deviceId } = entry.device;
  return connected === true || deviceId !== undefined || limbSide(entry) !== null;
}

/** A slot with no link reads unknown until its unit was seen free, unless every cable is free. */
function stateOf({ device, loadState }: SnapshotDeviceEntry, isAllFree: boolean): Unit['state'] {
  if (loadState === 'loaded') return 'loaded';
  if (loadState === 'unloaded') return 'free';
  return device.connected !== true && (isAllFree || loadState === undefined) ? 'free' : 'unknown';
}

/** A unit that is away and may hold a load takes its side's place, or one of its own. */
function withRemembered(
  units: readonly Unit[],
  remembered: readonly { side: LimbSide | null }[],
): Unit[] {
  const away = remembered.map(
    ({ side }, index): Unit => ({
      key: `away-${side ?? index}`,
      side,
      link: 'lost',
      state: 'unknown',
      weightLbs: null,
    }),
  );
  const isAway = ({ link, side }: Unit): boolean =>
    link === 'lost' && away.some((unit) => unit.side === side);
  return [...units.filter((unit) => !isAway(unit)), ...away];
}

const rank = ({ side }: Unit): number => (side === 'right' ? 1 : 0);

/** The server says a cable may be loaded, and no unit here accounts for it. */
function isDoubtUnclaimed(snapshot: Snapshot | null, units: readonly Unit[]): boolean {
  return snapshot?.mayBeLoaded === true && units.every(({ state }) => state === 'free');
}

/** With no answer from the server, no logo may say that a unit is there. */
function inDoubt(unit: Unit, status: PollStatus): Unit {
  const link = unit.link === 'connected' && status === 'error' ? 'lost' : unit.link;
  return { ...unit, link, state: 'unknown' };
}

function readingOf({ key, side, link, state, weightLbs }: Unit, unit: MassUnit): UnitReading {
  const place = side === null ? LINES.unit.text : LINES[side].text;
  const where = link === 'none' ? LINES.none.text : fillSlots(LINES[link].text, { unit: place });
  const load = state === 'loaded' && weightLbs !== null ? massText(weightLbs, unit) : null;
  const isDoubt = state === 'unknown';
  const words = {
    free: link === 'connected' ? LINES.free.text : null,
    loaded: load === null ? LINES.loadedUnknown.text : fillSlots(LINES.loaded.text, { load }),
    unknown: LINES.mayBeLoaded.text,
  }[state];
  return {
    key,
    link,
    isDoubt: isDoubt || (state === 'loaded' && load === null),
    load: state === 'free' ? (link === 'connected' ? '–' : null) : (load ?? '?'),
    label: words === null ? where : `${where}, ${words}`,
  };
}

function massText(weightLbs: number, displayUnit: MassUnit): string {
  return `${formatMass(weightLbs, displayUnit).value} ${displayUnit === 'kg' ? 'kg' : 'lb'}`;
}
