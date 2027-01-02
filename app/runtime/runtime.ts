// Starts and stops the engine inside the app: what `bootProcess` in src/server.ts is to the server.
// On practice units, unless the build turns real ones on (real-units.ts).

import type { VoltraManager } from '@voltras/node-sdk';

import { loadConfig, type Config } from '../../src/config';
import { installDashboardControl } from '../../src/control/install';
import { configureLogger, log } from '../../src/logger';
import { carryLiftedWeights } from '../../src/plan/lifted-to-plan';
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
import { PracticePair } from './practice-units';
import { openUnitManager, UNIT_SETTINGS } from './real-units';
import { makeLeaving, makeUnits, OpenSets } from './unit-parts';
import type { Units } from './units';

/** What the runtime tells the sync. None of it may throw, and the engine works without a sync. */
export interface RuntimeSync {
  /** Runs once `session.end` has stored a session. */
  afterSessionEnd: AfterSessionEnd;
  /** The last thing in a start. Returns at once. */
  started(state: ServerState): void;
  /** Ends when no sync work touches the database any more. It stays open until then. */
  stopping(): Promise<void>;
  /** The app went to the background. `Leaving` is told first. */
  left(): Promise<void>;
  returned(): void;
}

export interface RuntimeParts {
  databaseName: string;
  /** Says a safety line now, over anything else. Without it a stall release would be silent. */
  speak: (text: string) => Promise<unknown>;
  /** Whether the app is in front. `appSignal` on a phone. */
  app: AppSignal;
  sync?: RuntimeSync;
}

/** What the screens use. */
export interface Runtime {
  readonly state: ServerState;
  /** The units, and the taps that connect, swap or go on without them. */
  readonly units: Units;
  /** What became of the units and the sets when the app was left. */
  readonly leaving: Leaving;
  /** What a lifter does by hand on the practice units. Null when real units are in use. */
  readonly practice: PracticePair | null;
}

interface Running {
  runtime: Runtime;
  sets: OpenSets;
  sync: RuntimeSync | undefined;
  /** In the order they started. */
  stops: (() => void)[];
}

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
  const config = loadConfig(UNIT_SETTINGS);
  configureLogger(config);
  const store = SqliteSessionStore.openOn(await openAppDriver(databaseName), databaseName);
  const built: { practice: PracticePair | null } = { practice: null };
  const manager = openUnitManager(() => (built.practice = new PracticePair()).manager);
  try {
    const state = await assemble(config, manager, store, parts);
    wireEventBridge(state);
    return run(state, parts, built.practice);
  } catch (error) {
    manager.dispose();
    await store.close();
    throw error;
  }
}

/** Last, so a unit is read only once everything that reports on it is wired. */
function run(
  state: ServerState,
  { app, sync }: RuntimeParts,
  practice: PracticePair | null,
): Running {
  const sets = new OpenSets(state);
  const units = makeUnits(state, sets, (onlySide) => practice?.haveOn(onlySide));
  const leaving = makeLeaving(state, app, units, sets);
  const stops = [startLoadRecorder(state), units.start(), leaving.start()];
  if (sync !== undefined) stops.push(tellSync(sync, app));
  sync?.started(state);
  return { runtime: { state, units, leaving, practice }, sets, sync, stops };
}

/** Tells the sync when the app is left and when it is back. Gives what ends that. */
function tellSync(sync: RuntimeSync, app: AppSignal): () => void {
  const tell = (isInFront: boolean): void => {
    if (isInFront) return sync.returned();
    sync.left().catch((error: unknown) => log.warn('the sync did not pause', error));
  };
  if (!app.isInFront()) tell(false);
  return app.onChange(tell);
}

async function assemble(
  config: Config,
  manager: VoltraManager,
  store: SqliteSessionStore,
  { speak, sync }: RuntimeParts,
): Promise<ServerState> {
  const slotBindings = SlotBindingsStore.open(config.slotBindingsPath);
  // First, so that a sync sends the plan with its new weights.
  const afterSessionEnd = [
    carryLiftedWeights,
    ...(sync === undefined ? [] : [sync.afterSessionEnd]),
  ];
  const state = await buildState({ config, manager, store, slotBindings, afterSessionEnd });
  const events = new EventHub(state.clients);
  state.channels = events;
  state.server = events;
  state.control = installDashboardControl(state);
  state.rememberedLoads = () => rememberedLoads(state);
  state.safetySpeak = speak;
  return state;
}

async function close({ runtime: { state }, sets, sync, stops }: Running): Promise<void> {
  state.isStopping = true;
  for (const stop of stops.reverse()) stop();
  const slots = [...state.slots.values()];
  await Promise.all(slots.map(({ slotId }) => saveOpenSet(sets, slotId)));
  // One that began when the app was left, or a unit left out, may still be running.
  await sets.settled();
  recordLoads(state, true);
  for (const slot of slots) slot.unwireBridge?.();
  await endLinks(state.manager);
  await sync
    ?.stopping()
    .catch((error: unknown) => log.warn('the sync did not stop cleanly', error));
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
