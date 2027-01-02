// Starts and stops the engine inside the app: what `bootProcess` in src/server.ts is to the server.
// Practice units only. Nothing here can open the radio.

import type { VoltraManager } from '@voltras/node-sdk';

import { reportingMockManager } from '../../src/adapter/reporting-mock';
import { loadConfig, type Config } from '../../src/config';
import { installDashboardControl } from '../../src/control/install';
import { configureLogger, log } from '../../src/logger';
import { buildState } from '../../src/state/build-state';
import { wireEventBridge } from '../../src/state/event-bridge';
import { EventHub } from '../../src/state/event-hub';
import { recordLoads, rememberedLoads, startLoadRecorder } from '../../src/state/load-record';
import type { ServerState } from '../../src/state/server-state';
import { SlotBindingsStore } from '../../src/state/slot-bindings';
import { SqliteSessionStore } from '../../src/store/sqlite-store';
import { finalizeSet } from '../../src/tools/set-tools';
import { openAppDriver } from '../store/expo-driver';

export interface RuntimeParts {
  databaseName: string;
  /** Says a safety line now, over anything else. Without it a stall release would be silent. */
  speak: (text: string) => Promise<unknown>;
}

interface Running {
  state: ServerState;
  stopRecorder: () => void;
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
export async function startRuntime(parts: RuntimeParts): Promise<ServerState | null> {
  const own = (started ??= stopped.then(() => open(parts)));
  try {
    const { state } = await own;
    return started === own ? state : null;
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

async function open({ databaseName, speak }: RuntimeParts): Promise<Running> {
  const config = loadConfig(SETTINGS);
  configureLogger(config);
  const store = SqliteSessionStore.openOn(await openAppDriver(databaseName), databaseName);
  const manager = reportingMockManager();
  try {
    const state = await assemble(config, manager, store);
    state.safetySpeak = speak;
    wireEventBridge(state);
    // Last, so a unit is read only once everything that reports on it is wired.
    return { state, stopRecorder: startLoadRecorder(state) };
  } catch (error) {
    manager.dispose();
    await store.close();
    throw error;
  }
}

async function assemble(
  config: Config,
  manager: VoltraManager,
  store: SqliteSessionStore,
): Promise<ServerState> {
  const slotBindings = SlotBindingsStore.open(config.slotBindingsPath);
  const state = await buildState({ config, manager, store, slotBindings });
  const events = new EventHub(state.clients);
  state.channels = events;
  state.server = events;
  state.control = installDashboardControl(state);
  state.rememberedLoads = () => rememberedLoads(state);
  return state;
}

async function close({ state, stopRecorder }: Running): Promise<void> {
  state.isStopping = true;
  stopRecorder();
  const slots = [...state.slots.values()];
  await Promise.all(slots.map(({ slotId }) => saveOpenSet(state, slotId)));
  recordLoads(state, true);
  for (const slot of slots) slot.unwireBridge?.();
  await endLinks(state.manager);
  await state.store.close();
}

/** `dispose` alone does not wait, and the next start would find a unit still connected. */
async function endLinks(manager: VoltraManager): Promise<void> {
  await manager
    .disconnectAll()
    .catch((error: unknown) => log.warn('a unit did not disconnect', error));
  manager.dispose();
}

async function saveOpenSet(state: ServerState, slotId: string): Promise<void> {
  try {
    await finalizeSet(state, slotId, { cause: 'tool', disengageMotor: false });
  } catch (error) {
    log.error(`the open set on ${slotId} could not be saved`, error);
  }
}
