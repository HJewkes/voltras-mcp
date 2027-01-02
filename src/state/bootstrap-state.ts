// Opens the parts of this server's state and builds it: the BLE adapter, the SQLite store and the
// saved sides. Only for a process on Node; `build-state.ts` is the half an app shares (VW-1301).
//
// ── Partial-init cleanup (EC-02) ──────────────────────────────────────────
//
// Cleanup follows reverse-acquisition order. The adapter manager opens
// first (synchronous construction); the SQLite store opens next
// (synchronous, may throw on schema mismatch or lock contention). If
// store-open throws, manager is disposed before rethrow. If a later
// construction step throws, both store and manager are released. The
// pre-existing manager release is `dispose()` (synchronous, void) — not
// `close()`, which is not part of the SDK's surface.

import type { VoltraManager } from '@voltras/node-sdk';

import { selectAdapter } from '../adapter/select.js';
import type { Config } from '../config.js';
import { writeSessionOutbox } from '../integrations/truecoach/outbox.js';
import { configureLogger, log } from '../logger.js';
import { SqliteSessionStore } from '../store/sqlite-store.js';
import { nudgeSync } from '../sync/host/node/mac-sync.js';
import { buildState } from './build-state.js';
import type { ServerState } from './server-state.js';
import { SlotBindingsStore } from './slot-bindings.js';
import { claimBeforeRadioUse, UnitOwner } from './unit-owner.js';

/**
 * Bring up every long-lived collaborator the server needs. On any failure,
 * roll back resources opened so far in reverse order before rethrowing
 * (EC-02). Returns a fully wired `ServerState`; subscribing the SDK event
 * bridge is the responsibility of `bootProcess` in `server.ts`.
 *
 * The primary slot is created with no `unwireBridge` set — `wireEventBridge`
 * (called by `runServer` after bootstrap) populates it. Test fixtures that
 * skip `runServer` must call `wireEventBridge(state)` themselves to get the
 * same wiring.
 */
export async function bootstrapState(
  config: Config,
  unitOwner: UnitOwner = new UnitOwner(config.unitLockPath, 'session'),
): Promise<ServerState> {
  configureLogger(config);
  const manager = selectAdapter(config);
  // A practice unit is not on the radio, so using one owns nothing.
  const usesRadio = config.adapter === 'node';
  if (usesRadio) claimBeforeRadioUse(manager, unitOwner);

  let store: SqliteSessionStore;
  try {
    store = SqliteSessionStore.open(config.dbPath);
  } catch (err) {
    log.debug('bootstrapState: SQLite open failed — disposing adapter manager');
    safeDisposeManager(manager);
    throw err;
  }

  try {
    return await buildState({
      config,
      manager,
      store,
      slotBindings: SlotBindingsStore.open(config.slotBindingsPath),
      ...(usesRadio ? { unitOwner } : {}),
      afterSessionEnd: [writeSessionOutbox, nudgeSync],
    });
  } catch (err) {
    log.debug('bootstrapState: post-store init failed — closing store + disposing manager');
    await safeCloseStore(store);
    safeDisposeManager(manager);
    throw err;
  }
}

function safeDisposeManager(manager: VoltraManager): void {
  try {
    manager.dispose();
  } catch (err) {
    log.warn('bootstrapState cleanup: manager.dispose() failed', err);
  }
}

async function safeCloseStore(store: SqliteSessionStore): Promise<void> {
  try {
    await store.close();
  } catch (err) {
    log.warn('bootstrapState cleanup: store.close() failed', err);
  }
}
