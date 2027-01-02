// Builds the `ServerState` from parts its caller opened (VW-1301): this server through
// `bootstrap-state.ts`, or an app. Nothing here opens a file, a database or a radio, and nothing
// it imports needs Node.
//
// ── Why each slot's `client` is constructed parameter-less ───────────────
//
// Each `SlotState.client` is a `VoltraClient` allocated at bootstrap with no
// adapter. `manager.connect(device)` happens later, when the `device.connect`
// tool runs against the slot. Wave 3's `device.connect` assigns an adapter
// and calls `client.connect(device)` directly. Subscribing to events on a
// slot's client (via `wireEventBridge`) is safe because the
// listener slots persist across `setAdapter`. Step 1 of P0 dual-Voltras
// support seeds a single `PRIMARY_SLOT` so existing single-device flows are
// unchanged; later steps add slot allocation tools.

import { VoltraClient, type VoltraManager } from '@voltras/node-sdk';
import { setCatalog } from '@voltras/workout-analytics';

import type { ClientConnection, ClientId } from '../client-connection.js';
import type { Config } from '../config.js';
import { ExerciseService } from '../exercises/exercise-service.js';
import { HISTORY_SEED_EXERCISES } from '../exercises/history-seed-catalog.js';
import { SEED_CABLE_EXERCISES } from '../exercises/seed-catalog.js';
import { log } from '../logger.js';
import { SqliteSessionStore } from '../store/sqlite-store.js';
import type { SessionStore } from '../store/types.js';
import type { PushTimer } from '../tools/timer-tools.js';
import { makeCueSettings } from '../voice/cue-settings.js';
import type { AfterSessionEnd } from './after-session-end.js';
import { BilateralReconciler } from './bilateral-reconciler.js';
import { ChannelDeliveryTracker } from './channel-delivery.js';
import { noopChannelPublisher, type ChannelPublisher } from './channel-publisher.js';
import { CoercionWatch } from './coercion-watch.js';
import { readEarlierMarks } from './guided-load-marks.js';
import { closeIdleSessionsAtBoot } from './idle-session-close.js';
import { LiveSignalHub } from './live-signal.js';
import { LiveState, type DeviceSnapshot } from './live-state.js';
import { readLoadMemory } from './load-record.js';
import { ModeRevertGuard } from './mode-revert-guard.js';
import { createPassiveScanState } from './passive-scanner.js';
import { RestAdjustment } from './rest-adjustment.js';
import { RestTimerRegistry } from './rest-timer.js';
import {
  isDeviceEngaged,
  mayUnitInUseBeLoaded,
  PRIMARY_SLOT,
  type ServerState,
  type SlotState,
} from './server-state.js';
import { SetWatchdog } from './set-watchdog.js';
import type { SlotBindingsStore } from './slot-bindings.js';
import type { UnitOwner } from './unit-owner.js';
import { makeVoiceHolder } from './voice-holder.js';
import { WriteLease } from './write-lease.js';

/** What a state is made of. All of it is open already, and the caller closes it. */
export interface StateParts {
  config: Config;
  manager: VoltraManager;
  store: SessionStore;
  /** Which unit is on which side. */
  slotBindings: SlotBindingsStore;
  /** Only where another program could take the units. */
  unitOwner?: UnitOwner;
  afterSessionEnd?: readonly AfterSessionEnd[];
}

/**
 * The state at boot: stale velocity curves refitted, sessions left open long ago closed, and one
 * empty slot. It subscribes to no unit; `wireEventBridge(state)` does that.
 */
export async function buildState(parts: StateParts): Promise<ServerState> {
  const { config, manager, store, slotBindings, unitOwner, afterSessionEnd } = parts;
  // Seed the analytics exercise catalog before constructing the service so
  // the first `exercise.search` call has data to return. The shipped
  // `@voltras/workout-analytics` catalog.json is empty (its collection
  // pipeline hasn't been run + published), so without this injection
  // every search returns []. `setCatalog` is global module-state inside
  // the analytics package; calling once at boot is sufficient. When the
  // upstream catalog ships, swap to `loadCatalog()` and drop the seed.
  setCatalog([...SEED_CABLE_EXERCISES, ...HISTORY_SEED_EXERCISES]);
  await refitStaleRirVelocityModels(store);
  await closeIdleSessionsAtBoot(store);
  if (config.adapter === 'mock' && store instanceof SqliteSessionStore) {
    store.markNewSessionsAsPractice();
  }
  const client = new VoltraClient();
  const live = new LiveState();
  const exercises = new ExerciseService();
  // Pushes go nowhere until the caller puts its event hub here, as `bootProcess` does.
  const channels: ChannelPublisher = noopChannelPublisher;
  const channelDelivery = new ChannelDeliveryTracker();
  const timers = new Map<string, PushTimer>();
  const setStartDeviceSnapshots = new Map<string, DeviceSnapshot>();
  const lastSetEndedAtMs = new Map<string, number>();
  const setWatchdog = new SetWatchdog();
  const restTimers = new RestTimerRegistry();
  const slots = new Map<string, SlotState>();
  slots.set(PRIMARY_SLOT, {
    slotId: PRIMARY_SLOT,
    client,
    live,
    modeRevertGuard: new ModeRevertGuard(),
    coercionWatch: new CoercionWatch(),
  });
  // The lease ASKS whether a set is in progress rather than being told at
  // set.start / set.end (see write-lease.ts), which needs a reference to the
  // state we are about to build — hence the box. Asking means a set that ends
  // by device, not by `set.end`, unpins the lease with no extra wiring.
  const stateRef: { value?: ServerState } = {};
  const lease = new WriteLease({
    isPinned: () => (stateRef.value === undefined ? false : isDeviceEngaged(stateRef.value)),
    mayBeLoaded: () => stateRef.value === undefined || mayUnitInUseBeLoaded(stateRef.value),
  });
  const state: ServerState = {
    config,
    manager,
    slots,
    clients: new Map<ClientId, ClientConnection>(),
    lease,
    store,
    exercises,
    channels,
    channelDelivery,
    timers,
    setStartDeviceSnapshots,
    lastSetEndedAtMs,
    lastIdleRepAtMs: new Map<string, number>(),
    setWatchdog,
    restTimers,
    restAdjustment: new RestAdjustment(),
    voice: makeVoiceHolder(),
    cueSettings: makeCueSettings(config),
    slotBindings,
    passiveScan: createPassiveScanState(),
    bilateralReconciler: new BilateralReconciler(),
    liveSignals: new LiveSignalHub(),
    ...(unitOwner === undefined ? {} : { unitOwner }),
    ...(afterSessionEnd === undefined ? {} : { afterSessionEnd }),
    ...(await readEarlierMarks(store)),
    loadMemory: await readLoadMemory(store, config.adapter),
  };
  stateRef.value = state;
  return state;
}

/**
 * A curve fitted under an older rule reads as untrusted until it is refitted, so
 * refit them here, once. A failure leaves them untrusted rather than failing the boot.
 */
async function refitStaleRirVelocityModels(store: SessionStore): Promise<void> {
  try {
    const counts = await store.refitStaleRirVelocityModels();
    if (counts.refitted + counts.removed === 0) return;
    log.info(
      `refitted ${String(counts.refitted)} and removed ${String(counts.removed)} of ` +
        `${String(counts.stored)} stored RIR-velocity curves under the current rules`,
    );
  } catch (err) {
    log.warn('bootstrapState: refitting stale RIR-velocity curves failed', err);
  }
}
