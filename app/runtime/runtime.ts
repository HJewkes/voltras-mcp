// Starts and stops the engine inside the app: what `bootProcess` in src/server.ts is to the server.
// Practice units only. Nothing here can open the radio.

import type { VoltraManager } from '@voltras/node-sdk';

import { reportingMockManager } from '../../src/adapter/reporting-mock';
import { loadConfig, type Config } from '../../src/config';
import { installDashboardControl } from '../../src/control/install';
import { configureLogger, log } from '../../src/logger';
import type { AfterSessionEnd } from '../../src/state/after-session-end';
import { buildState } from '../../src/state/build-state';
import { wireEventBridge } from '../../src/state/event-bridge';
import { EventHub } from '../../src/state/event-hub';
import { recordLoads, rememberedLoads, startLoadRecorder } from '../../src/state/load-record';
import type { ServerState } from '../../src/state/server-state';
import { SlotBindingsStore } from '../../src/state/slot-bindings';
import { SqliteSessionStore } from '../../src/store/sqlite-store';
import { openAppDriver } from '../store/expo-driver';
import type { AppSignal, Leaving } from './leaving';
import { makeLeaving, makeUnits, OpenSets } from './unit-parts';
import type { Units } from './units';

/** The sync, as the runtime needs it. */
export interface SyncParts {
  /** Runs once `session.end` has stored a session. */
  afterSessionEnd: AfterSessionEnd;
  /**
   * Called last in a start, with the signal `Leaving` listens to. `Leaving` is told first. Gives
   * what stops it, and the database stays open until that has ended.
   */
  start: (state: ServerState, app: AppSignal) => () => Promise<void>;
}

export interface RuntimeParts {
  databaseName: string;
  /** Says a safety line now, over anything else. Without it a stall release would be silent. */
  speak: (text: string) => Promise<unknown>;
  /** Whether the app is in front. `appSignal` on a phone. */
  app: AppSignal;
  sync?: SyncParts;
}

/** What the screens use. */
export interface Runtime {
  readonly state: ServerState;
  /** The units, and the taps that connect, swap or go on without them. */
  readonly units: Units;
  /** What became of the units and the sets when the app was left. */
  readonly leaving: Leaving;
}

interface Running {
  runtime: Runtime;
  sets: OpenSets;
  stopSync: () => Promise<void>;
  /** In the order they started. */
  stops: (() => void)[];
}

const SETTINGS = {
  VOLTRA_ADAPTER: 'mock',
  VMCP_MOCK_REPORTS_LOAD: 'on',
  VMCP_DASHBOARD_CONTROL: 'load',
};

let started: Promise<Running> | undefined;
/** Ends when nothing is open any more, so that a start never meets the stop before it. */
let stopped: Promise<void> = Promise.resolve();

/**
 * Opens the database and builds the engine on it. It connects nothing. A second start gives the
 * same engine, whatever its parts. Null when a stop came before it was ready. After a start that
 * failed, the next one tries again.
 */
export async function startRuntime(parts: RuntimeParts): Promise<Runtime | null> {
  const own = (started ??= stopped.then(() => open(parts)));
  try {
    const { runtime } = await own;
    return started === own ? runtime : null;
  } catch (error) {
    if (started === own) started = undefined;
    throw error;
  }
}

/**
 * Saves a set that is open, ends the links and closes the database. Sessions stay open, for the
 * next start to find. Resolves once all of that is done, also for a start that was on its way.
 */
export function stopRuntime(): Promise<void> {
  const own = started;
  if (own === undefined) return stopped;
  started = undefined;
  // A start that failed has closed what it opened, and its own caller has the error.
  stopped = own.then(close, () => undefined);
  return stopped;
}

async function open(parts: RuntimeParts): Promise<Running> {
  const { databaseName } = parts;
  const config = loadConfig(SETTINGS);
  configureLogger(config);
  const store = SqliteSessionStore.openOn(await openAppDriver(databaseName), databaseName);
  const manager = reportingMockManager();
  try {
    const state = await assemble(config, manager, store, parts);
    wireEventBridge(state);
    return run(state, parts);
  } catch (error) {
    manager.dispose();
    await store.close();
    throw error;
  }
}

/** Last, so a unit is read only once everything that reports on it is wired. */
function run(state: ServerState, { app, sync }: RuntimeParts): Running {
  const sets = new OpenSets(state);
  const units = makeUnits(state, sets);
  const leaving = makeLeaving(state, app, units, sets);
  const stops = [startLoadRecorder(state), units.start(), leaving.start()];
  const stopSync = startSync(state, app, sync);
  return { runtime: { state, units, leaving }, sets, stopSync, stops };
}

/** The app works without its sync, so one that cannot start is only logged. */
function startSync(state: ServerState, app: AppSignal, sync?: SyncParts): () => Promise<void> {
  const nothing = (): Promise<void> => Promise.resolve();
  try {
    return sync?.start(state, app) ?? nothing;
  } catch (error) {
    log.warn('the sync did not start', error);
    return nothing;
  }
}

async function assemble(
  config: Config,
  manager: VoltraManager,
  store: SqliteSessionStore,
  { speak, sync }: RuntimeParts,
): Promise<ServerState> {
  const slotBindings = SlotBindingsStore.open(config.slotBindingsPath);
  const afterSessionEnd = sync === undefined ? [] : [sync.afterSessionEnd];
  const state = await buildState({ config, manager, store, slotBindings, afterSessionEnd });
  const events = new EventHub(state.clients);
  state.channels = events;
  state.server = events;
  state.control = installDashboardControl(state);
  state.rememberedLoads = () => rememberedLoads(state);
  state.safetySpeak = speak;
  return state;
}

async function close({ runtime: { state }, sets, stopSync, stops }: Running): Promise<void> {
  state.isStopping = true;
  for (const stop of stops.reverse()) stop();
  const slots = [...state.slots.values()];
  await Promise.all(slots.map(({ slotId }) => saveOpenSet(sets, slotId)));
  // One that began when the app was left, or a unit left out, may still be running.
  await sets.settled();
  recordLoads(state, true);
  for (const slot of slots) slot.unwireBridge?.();
  await endLinks(state.manager);
  await stopSync().catch((error: unknown) => log.warn('the sync did not stop cleanly', error));
  await state.store.close();
}

/** `dispose` alone does not wait, and the next start would find a unit still connected. */
async function endLinks(manager: VoltraManager): Promise<void> {
  await manager
    .disconnectAll()
    .catch((error: unknown) => log.warn('a unit did not disconnect', error));
  manager.dispose();
}

async function saveOpenSet(sets: OpenSets, slotId: string): Promise<void> {
  try {
    await sets.keep(slotId, 'app_left');
  } catch (error) {
    log.error(`the open set on ${slotId} could not be saved`, error);
  }
}
