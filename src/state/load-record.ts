// The load each unit was last seen with, kept in the store (VW-1281).
//
// A unit holds its load with no link and with no server, so what this process knew must outlive
// it. A record is written before a load goes on and while one is seen. Only the unit's own report
// of a release removes it: never a disconnect, a restart or its age.
//
// Nothing here ever says "unloaded". A unit with no record is one nobody can vouch for.

import { TrainingMode, TrainingModeNames } from '@voltras/node-sdk';

import { quietTimer } from '../host/timers.js';
import { log } from '../logger.js';
import type { SessionStore, StoredLoadRecord } from '../store/types.js';
import {
  isGuidedLoadPreEngaged,
  isGuidedLoadTriggerInFlight,
  loadUnknownNote,
  readSlotLoadState,
  type LoadState,
  type LoadStateSlot,
} from './load-state.js';
import { isSlotEngaged, type ServerState, type SlotState } from './server-state.js';
import { isPhysicalSide, type PhysicalSide } from './slot-bindings.js';

/** Between two readings. A report that comes in with the unit's settings is read at once. */
const SWEEP_MS = 1000;
/** How old a record may get while its load is still seen. */
export const RECORD_REFRESH_MS = 10_000;

/** What is known of the units' loads, apart from the live connections. */
export interface LoadMemory {
  /** The stored records, by device id. */
  readonly records: Map<string, StoredLoadRecord>;
  /** The records as this process found them, which says what the one before it last saw. */
  readonly atStart: readonly StoredLoadRecord[];
  /** The last reading of every unit connected since this process started. */
  readonly seen: Map<string, { load: LoadState; slotId: string; atMs: number }>;
  /** The stored records could not be read, so every unit not seen since is in doubt. */
  readonly isUnread: boolean;
}

/** A unit that is not connected and may hold a load. Null fields are not known. */
export interface RememberedLoad {
  side: PhysicalSide | null;
  weightLbs: number | null;
  /** How long ago the load was last seen, by the server's clock. */
  ageMs: number | null;
}

export async function readLoadMemory(
  store: SessionStore,
  adapter: ServerState['config']['adapter'],
): Promise<LoadMemory> {
  const seen: LoadMemory['seen'] = new Map();
  try {
    const stored = await store.listLoadRecords();
    const records = stored.filter(
      ({ isPractice }) => isPractice === null || isPractice === (adapter === 'mock'),
    );
    const byDevice = new Map(records.map((one) => [one.deviceId, one]));
    return { records: byDevice, atStart: records, seen, isUnread: false };
  } catch (err) {
    log.warn('the stored load records could not be read, so every unit may be loaded', err);
    return { records: new Map(), atStart: [], seen, isUnread: true };
  }
}

/** Read every connected unit now and once a second. Returns what stops it. */
export function startLoadRecorder(state: ServerState): () => void {
  const timer = quietTimer(setInterval(() => recordLoads(state), SWEEP_MS));
  return () => clearInterval(timer);
}

/** `isLast` also renews a record that is recent, for a process that is about to end. */
export function recordLoads(state: ServerState, isLast = false): void {
  for (const slot of state.slots.values()) recordLoad(state, slot, isLast);
}

/** Bring one unit's record in line with what it reads now. A unit with no link says nothing. */
export function recordLoad(state: ServerState, slot: SlotState, isLast = false): void {
  const { loadMemory } = state;
  const { client, slotId } = slot;
  const deviceId = client.connectedDeviceId;
  if (loadMemory === undefined || !client.isConnected || typeof deviceId !== 'string') return;
  const load = readSlotLoadState(slot);
  loadMemory.seen.set(deviceId, { load, slotId, atMs: Date.now() });
  if (load === 'unloaded' && !isLoadOnItsWay(slot)) forget(state, loadMemory, deviceId);
  if (load !== 'loaded') return;
  const weightLbs = weightOn(slot);
  const last = loadMemory.records.get(deviceId);
  const isRecent = last !== undefined && Date.now() - Date.parse(last.at) < RECORD_REFRESH_MS;
  if (isRecent && !isLast && last.weightLbs === weightLbs && last.slotId === slotId) return;
  remember(state, slot, weightLbs);
}

/** Before the write that puts a load on: the process may end before the unit reports it. */
export function recordLoadStarting(
  state: ServerState,
  slot: SlotState,
  weightLbs: number | null = weightOn(slot),
): void {
  remember(state, slot, weightLbs);
}

/** A unit still reads released between a start and its report. */
function isLoadOnItsWay({ client, setStartInFlight }: SlotState): boolean {
  return (
    setStartInFlight === true ||
    isGuidedLoadTriggerInFlight(client) ||
    isGuidedLoadPreEngaged(client.guidedLoadState?.phase)
  );
}

/** The weight the unit has reported, where a weight is what loads the cable. */
function weightOn({ live }: SlotState): number | null {
  if (live.isStale()) return null;
  const { weightLbs, trainingMode } = live.snapshotDevice();
  const isWeight =
    trainingMode === undefined || trainingMode === TrainingModeNames[TrainingMode.WeightTraining];
  return isWeight ? (weightLbs ?? null) : null;
}

function remember(state: ServerState, slot: SlotState, weightLbs: number | null): void {
  const deviceId = slot.client.connectedDeviceId;
  if (state.loadMemory === undefined || typeof deviceId !== 'string') return;
  const record: StoredLoadRecord = {
    deviceId,
    slotId: slot.slotId,
    weightLbs,
    at: new Date().toISOString(),
    isPractice: state.config.adapter === 'mock',
  };
  state.loadMemory.records.set(deviceId, record);
  void inStore(() => state.store.putLoadRecord(record), 'stored');
}

function forget(state: ServerState, { records }: LoadMemory, deviceId: string): void {
  if (!records.delete(deviceId)) return;
  void inStore(() => state.store.removeLoadRecord(deviceId), 'removed');
}

async function inStore(write: () => Promise<void>, done: string): Promise<void> {
  try {
    await write();
  } catch (err) {
    log.warn(`a load record could not be ${done}`, err);
  }
}

/** The units that are not connected now and may hold a load. */
export function rememberedLoads(state: ServerState, now = Date.now()): RememberedLoad[] {
  const found = new Map(
    lastKnown(state).map(({ deviceId, slotId, weightLbs, atMs }) => [
      deviceId,
      {
        side: sideOf(state, deviceId, slotId),
        weightLbs,
        ageMs: Number.isNaN(atMs) ? null : Math.max(0, now - atMs),
      },
    ]),
  );
  for (const { client } of state.slots.values()) {
    if (client.isConnected && client.connectedDeviceId) found.delete(client.connectedDeviceId);
  }
  return [...found.values()].sort((a, b) => rank(a) - rank(b));
}

interface LastKnown {
  deviceId: string;
  slotId: string;
  weightLbs: number | null;
  atMs: number;
}

/** One entry a unit may repeat; the last one, its record, says the most. */
function lastKnown(state: ServerState): LastKnown[] {
  const { loadMemory, slots, stowedLoadMarks } = state;
  if (loadMemory === undefined) return [];
  const { records, seen } = loadMemory;
  const marked = [...(stowedLoadMarks ?? [])].map(([deviceId, { since }]) => ({
    deviceId,
    slotId: '',
    weightLbs: null,
    atMs: since,
  }));
  const dropped = [...slots.values()].flatMap(({ slotId, live, loadUncertainty }) => {
    const { deviceId } = live.snapshotDevice();
    if (loadUncertainty === undefined || deviceId === undefined) return [];
    return [{ deviceId, slotId, weightLbs: null, atMs: loadUncertainty.since }];
  });
  const unsettled = [...seen]
    .filter(([, { load }]) => load !== 'unloaded')
    .map(([deviceId, { slotId, atMs }]) => ({ deviceId, slotId, weightLbs: null, atMs }));
  const recorded = [...records.values()].map(({ at, ...one }) => ({
    ...one,
    atMs: Date.parse(at),
  }));
  return [...unreadUnits(state, loadMemory), ...marked, ...dropped, ...unsettled, ...recorded];
}

/** With the records unreadable: every unit with a saved side, or one nameless unit. */
function unreadUnits(state: ServerState, { isUnread, seen }: LoadMemory): LastKnown[] {
  if (!isUnread) return [];
  const saved = state.slotBindings.list().map(({ deviceId }) => deviceId);
  const known = saved.length > 0 ? saved : seen.size > 0 ? [] : [''];
  return known
    .filter((deviceId) => !seen.has(deviceId))
    .map((deviceId) => ({ deviceId, slotId: '', weightLbs: null, atMs: NaN }));
}

function sideOf(state: ServerState, deviceId: string, slotId: string): PhysicalSide | null {
  const saved = state.slotBindings.get(deviceId)?.physicalSide;
  return saved ?? (isPhysicalSide(slotId) ? slotId : null);
}

const rank = ({ side }: RememberedLoad): number => (side === 'right' ? 1 : 0);

/**
 * What a screen may say of a slot's load. A slot with no link reads unloaded only when its unit
 * reported that before the link closed. The empty first slot says nothing once a unit has been
 * connected on another.
 */
export function shownLoadState(
  { loadMemory }: { loadMemory?: LoadMemory },
  slot: LoadStateSlot & { live: Pick<SlotState['live'], 'snapshotDevice'> },
): LoadState {
  const load = readSlotLoadState(slot);
  if (loadMemory === undefined || slot.client.isConnected || load !== 'unloaded') return load;
  const { deviceId } = slot.live.snapshotDevice();
  if (deviceId === undefined) return loadMemory.seen.size === 0 ? 'unknown' : 'unloaded';
  const isReleased = loadMemory.seen.get(deviceId)?.load === 'unloaded';
  return isReleased && !loadMemory.records.has(deviceId) ? 'unloaded' : 'unknown';
}

/** `device.get_state`'s words for an `unknown` from `shownLoadState`. */
export function shownLoadNote(state: ServerState, slot: SlotState): string {
  if (readSlotLoadState(slot) !== 'unloaded') return loadUnknownNote(slot);
  const seen = rememberedLoads(state).map(({ side, weightLbs, ageMs }) => {
    const weight = weightLbs === null ? 'a load' : `${String(weightLbs)} lb`;
    const ago = ageMs === null ? '' : `, ${String(Math.floor(ageMs / 60_000))} min ago`;
    return `${side ?? 'a unit'}: ${weight}${ago}`;
  });
  const last = seen.length === 0 ? '' : ` Last seen: ${seen.join('; ')}.`;
  return `No unit is connected here, so its load is not known and the cable may be loaded.${last}`;
}

export interface HeldUnit {
  side: PhysicalSide | null;
  isConnected: boolean;
}

/** Every unit that may hold a load, connected or not. Empty before any unit was ever heard of. */
export function unitsThatMayBeLoaded(state: ServerState): HeldUnit[] {
  const connected = [...state.slots.values()]
    .filter(({ client }) => client.isConnected)
    .filter((slot) => isSlotEngaged(slot))
    .map(({ client, slotId }) => ({
      side: sideOf(state, client.connectedDeviceId ?? '', slotId),
      isConnected: true,
    }));
  const away = rememberedLoads(state).map(({ side }) => ({ side, isConnected: false }));
  return [...connected, ...away];
}
