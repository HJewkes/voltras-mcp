// Start the server as it stood at one past moment (VW-1060). Off unless VMCP_REPLAY_AT is
// set, and then `runServer` boots on what this returns instead of the configured store.
//
// A replaying server must never act on hardware or on the record it replays:
//   - it refuses any adapter but `mock`, before an adapter is constructed;
//   - it opens the source read-only, once, to copy it, and everything after that, writes
//     included, goes to the copy. The copy is owner-only and removed on exit.
//
// The copy still holds rows from after the moment, so pages that read the store directly
// show them. Hydration needs those rows, so whoever prunes them must do it afterwards.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { VoltraClient } from '@voltras/node-sdk';
import { setCatalog } from '@voltras/workout-analytics';

import type { Config } from '../config.js';
import { UserFacingError } from '../errors.js';
import { ExerciseService } from '../exercises/exercise-service.js';
import { HISTORY_SEED_EXERCISES } from '../exercises/history-seed-catalog.js';
import { SEED_CABLE_EXERCISES } from '../exercises/seed-catalog.js';
import { log } from '../logger.js';
import { openReadOnly } from '../store/portable/snapshot.js';
import { SqliteSessionStore } from '../store/sqlite-store.js';
import { CoercionWatch } from './coercion-watch.js';
import { hydrateLiveStates, type HydratedSlot } from './live-state-hydrate.js';
import { ModeRevertGuard } from './mode-revert-guard.js';
import type { ServerState } from './server-state.js';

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
  const dbPath = copyStore(config.dbPath);
  // Before bootstrap, whose idle-session rule may end the replayed session in the copy.
  const slots = await hydrateFrom(dbPath, at);
  return {
    config: { ...config, dbPath, journal: { ...config.journal, enabled: false } },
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

function copyStore(sourcePath: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'vmcp-replay-'));
  process.once('exit', () => rmSync(dir, { recursive: true, force: true }));
  const copyPath = join(dir, 'store.sqlite');
  const source = openReadOnly(sourcePath);
  try {
    source.prepare('VACUUM INTO ?').run(copyPath);
  } finally {
    source.close();
  }
  return copyPath;
}

async function hydrateFrom(dbPath: string, at: Date): Promise<HydratedSlot[]> {
  setCatalog([...SEED_CABLE_EXERCISES, ...HISTORY_SEED_EXERCISES]);
  const store = SqliteSessionStore.open(dbPath);
  try {
    return await hydrateLiveStates(store, at, new ExerciseService());
  } finally {
    await store.close();
  }
}

function installSlots(state: ServerState, slots: readonly HydratedSlot[], at: Date): void {
  for (const { slotId, live, unreconstructed } of slots) {
    const slot = state.slots.get(slotId);
    if (slot !== undefined) slot.live = live;
    else {
      state.slots.set(slotId, {
        slotId,
        client: new VoltraClient(),
        live,
        modeRevertGuard: new ModeRevertGuard(),
        coercionWatch: new CoercionWatch(),
      });
    }
    log.info(
      `replay: slot ${slotId} rebuilt from the store as of ${at.toISOString()}; ` +
        `not in the store: ${unreconstructed.join(', ')}`,
    );
  }
}
