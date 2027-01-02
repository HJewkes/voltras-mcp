// Start the server on what the store had recorded by one past moment (VW-1060). Off unless
// VMCP_REPLAY_AT is set, and then `runServer` boots on what this returns instead of the
// configured store. What the store cannot answer is named on `ServerState.replay`.
//
// A replaying server must never act on hardware or on the record it replays:
//   - it refuses any adapter but `mock`, before an adapter is constructed;
//   - it opens the source read-only, once, to copy it into an owner-only temporary
//     directory that is removed on exit;
//   - `isolated` moves every path in the config into that directory and turns off everything
//     that leaves the process: the journal, the frame recorder, all of TrueCoach, and the
//     listener for paired devices. A new config path, listener or outbound switch belongs
//     there too.
//
// The copy still holds rows from after the moment, so pages that read the store directly
// show them.

import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { VoltraClient } from '@voltras/node-sdk';
import { setCatalog } from '@voltras/workout-analytics';

import type { Config } from '../config.js';
import { UserFacingError } from '../errors.js';
import { HISTORY_SEED_EXERCISES } from '../exercises/history-seed-catalog.js';
import { SEED_CABLE_EXERCISES } from '../exercises/seed-catalog.js';
import { log } from '../logger.js';
import { openReadOnly } from '../store/portable/snapshot.js';
import { SqliteSessionStore } from '../store/sqlite-store.js';
import { CoercionWatch } from './coercion-watch.js';
import { hydrateLiveStates, type HydratedSlot } from './live-state-hydrate.js';
import type { LiveState } from './live-state.js';
import { ModeRevertGuard } from './mode-revert-guard.js';
import type { ReplayRecord } from './replay-record.js';
import type { ServerState } from './server-state.js';
import { disableSessionRecorder } from './session-recorder.js';

/** An ISO 8601 date and time that names its own offset, so no local zone is assumed. */
const DATED_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

export interface Replay {
  /** The caller's config, pointed at the copy. */
  readonly config: Config;
  /** Put the rebuilt slots in place. Call before the event bridge is wired. */
  install(state: ServerState): void;
}

export async function prepareReplay(
  config: Config,
  env: NodeJS.ProcessEnv = process.env,
): Promise<Replay | undefined> {
  const at = replayMoment(env.VMCP_REPLAY_AT);
  if (at === undefined) return undefined;
  if (config.adapter !== 'mock') {
    throw new UserFacingError(
      'VMCP_REPLAY_AT replays a stored session and must never reach a device. ' +
        'Set VOLTRA_ADAPTER=mock, or unset VMCP_REPLAY_AT.',
    );
  }
  const dir = mkdtempSync(join(tmpdir(), 'vmcp-replay-'));
  process.once('exit', () => rmSync(dir, { recursive: true, force: true }));
  const replayConfig = isolated(config, dir);
  copyStore(config.dbPath, replayConfig.dbPath);
  // Copied so a device still resolves to its side. A user may never have bound one.
  if (existsSync(config.slotBindingsPath)) {
    copyFileSync(config.slotBindingsPath, replayConfig.slotBindingsPath);
  }
  // Its settings come from the environment, not the config.
  disableSessionRecorder();
  // Before bootstrap, whose idle-session rule may end the replayed session in the copy.
  const slots = await hydrateFrom(replayConfig.dbPath, at);
  // Rows from after the moment are pruned HERE, not sooner (R1b, not built yet): an open set
  // exists only as a row that ends later, so pruning before hydration loses it.
  return {
    config: replayConfig,
    install: (state) => installSlots(state, slots, at),
  };
}

function replayMoment(raw: string | undefined): Date | undefined {
  if (raw === undefined || raw === '') return undefined;
  const at = new Date(raw);
  if (!DATED_INSTANT.test(raw) || Number.isNaN(at.getTime())) {
    throw new UserFacingError(
      `Invalid VMCP_REPLAY_AT="${raw}". Must be an ISO 8601 instant such as 2026-01-05T10:00:00Z.`,
    );
  }
  return at;
}

/** `config` with nothing left that writes outside `dir` or reaches another service. */
function isolated(config: Config, dir: string): Config {
  return {
    ...config,
    dbPath: join(dir, 'store.sqlite'),
    slotBindingsPath: join(dir, 'slot-bindings.json'),
    // Without a host the paired-device listener never opens, nor reads its file.
    remoteHost: undefined,
    // A replayed set reads as open, and its page must offer no button for it (VW-848).
    dashboardControl: 'off',
    pairedDevicesPath: join(dir, 'paired-devices.json'),
    unitLockPath: join(dir, 'unit-owner.lock'),
    // Without an address the copy is never synced.
    syncServer: undefined,
    syncKeyPath: join(dir, 'sync-key.json'),
    journal: { ...config.journal, enabled: false, dir: join(dir, 'journal') },
    trueCoachOutbox: 'off',
    trueCoachSubmitOnEnd: 'off',
    trueCoachOutboxDir: join(dir, 'truecoach-outbox'),
    // No credentials, so an import is refused as not configured.
    trueCoach: {
      username: undefined,
      password: undefined,
      passwordCommand: undefined,
      clientId: undefined,
      tokenPath: join(dir, 'truecoach-token.json'),
      cacheDir: join(dir, 'truecoach-cache'),
    },
  };
}

function copyStore(sourcePath: string, copyPath: string): void {
  const source = openReadOnly(sourcePath);
  try {
    source.prepare('VACUUM INTO ?').run(copyPath);
  } finally {
    source.close();
  }
}

async function hydrateFrom(dbPath: string, at: Date): Promise<HydratedSlot[]> {
  // Bootstrap seeds it too, but later: without it every set reads as an unknown movement class.
  setCatalog([...SEED_CABLE_EXERCISES, ...HISTORY_SEED_EXERCISES]);
  const store = SqliteSessionStore.open(dbPath);
  try {
    return await hydrateLiveStates(store, at);
  } finally {
    await store.close();
  }
}

function installSlots(state: ServerState, slots: readonly HydratedSlot[], at: Date): void {
  const recorded: ReplayRecord = { at: at.toISOString(), slots: {} };
  for (const { slotId, live, lastKnown, unknown } of slots) {
    placeSlot(state, slotId, live);
    recorded.slots[slotId] = { unknown, lastKnown };
    log.info(
      `replay: slot ${slotId} rebuilt from the store as of ${recorded.at}; ` +
        `not in the store: ${unknown.join(', ')}`,
    );
  }
  state.replay = recorded;
}

function placeSlot(state: ServerState, slotId: string, live: LiveState): void {
  const slot = state.slots.get(slotId);
  if (slot !== undefined) {
    slot.live = live;
    return;
  }
  state.slots.set(slotId, {
    slotId,
    client: new VoltraClient(),
    live,
    modeRevertGuard: new ModeRevertGuard(),
    coercionWatch: new CoercionWatch(),
  });
}
