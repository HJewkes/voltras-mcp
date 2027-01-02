// Sync on the app's own database, against a made-up server on the same page. The real server is in
// tools/sync-server, whose device-sync.test.ts covers the rest.

import { deleteDatabaseAsync } from 'expo-sqlite';

import { reportingMockManager } from '../../../src/adapter/reporting-mock';
import { loadConfig } from '../../../src/config';
import { buildState } from '../../../src/state/build-state';
import type { ServerState } from '../../../src/state/server-state';
import { SlotBindingsStore } from '../../../src/state/slot-bindings';
import { SqliteSessionStore } from '../../../src/store/sqlite-store';
import type { StoredSet } from '../../../src/store/types';
import { readDeviceAuth } from '../../../src/sync/device-auth';
import { DeviceSync, type KeyStore } from '../../../src/sync/host/device-sync';
import type { Fetch } from '../../../src/sync/host/http-sync-server';
import type { SyncKey } from '../../../src/sync/host/key';
import { SYNC_PATHS, type PushRequest } from '../../../src/sync/protocol';
import { createMemoryServer } from '../../../src/sync/testing/memory-server';
import { sha256Hex } from '../../host/hash';
import { openAppDriver } from '../../store/expo-driver';
import type { Kit } from '../kit';

const ADDRESS = 'https://server.example.ts.net';
const AT = '2026-03-02T17:00:00.000Z';
const TIMING = { firstMs: 0, nudgedMs: 0, everyMs: 3_600_000 };
const WAIT_MS = 10_000;

const server = createMemoryServer({ sha256: sha256Hex });

/** Every code works, and names the device. */
const fetch: Fetch = async (url, { headers, body }) => {
  const path = url.slice(ADDRESS.length);
  const reply = (json: unknown) => ({ status: 200, json: async () => json });
  if (path === SYNC_PATHS.pair) {
    const { code } = JSON.parse(body!) as { code: string };
    return reply({ deviceId: code, deviceKey: `key-of-${code}` });
  }
  const { deviceId } = readDeviceAuth(headers.authorization)!;
  if (path === SYNC_PATHS.versions) {
    return reply(await server.push(deviceId, JSON.parse(body!) as PushRequest));
  }
  if (path === SYNC_PATHS.documents) return reply(await server.documents());
  const after = /after=(\d+)$/.exec(path)?.[1];
  if (after !== undefined) return reply(await server.changes(Number(after)));
  return reply(await server.version(decodeURIComponent(path.split('/').pop()!)));
};

function memoryKeys(): KeyStore {
  let key: SyncKey | null = null;
  return {
    read: async () => key,
    write: async (next) => void (key = next),
    remove: async () => void (key = null),
  };
}

interface Device {
  state: ServerState;
  sync: DeviceSync;
  close: () => Promise<void>;
}

/** As in the app, practice units and real ones have a database each. */
const fileOf = (name: string, adapter: string): string => `${name}-${adapter}.sqlite`;

async function openDevice(name: string, keys: KeyStore, adapter: 'mock' | 'node'): Promise<Device> {
  const database = fileOf(name, adapter);
  const config = loadConfig({ VOLTRA_ADAPTER: adapter });
  const manager = reportingMockManager();
  const store = SqliteSessionStore.openOn(await openAppDriver(database), database);
  const slotBindings = SlotBindingsStore.open(`${name}/slots.json`);
  const state = await buildState({ config, manager, store, slotBindings });
  const sync = new DeviceSync({ keys, folder: name, fetch, timing: TIMING });
  sync.started(state);
  const close = async (): Promise<void> => {
    await sync.stopping();
    manager.dispose();
    await store.close();
  };
  return { state, sync, close };
}

async function train({ config, store }: ServerState, id: string): Promise<void> {
  await store.putSession({ id, startedAt: AT });
  await store.putSet({
    ...{ id: `${id}-set`, sessionId: id, exerciseId: 'cable-row', startedAt: AT, endedAt: AT },
    ...{ partial: false, weightLbs: 40, firmwareRepCount: 8 },
    source: config.adapter === 'mock' ? 'mock' : 'local',
    reps: [{ id: `${id}-r1`, setId: `${id}-set`, index: 0 }] as unknown as StoredSet['reps'],
  });
  await store.putSession({ id, startedAt: AT, endedAt: AT });
}

async function until(what: string, check: () => Promise<boolean>): Promise<void> {
  const end = Date.now() + WAIT_MS;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`waited too long until ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const complete = ({ sync }: Device): Promise<void> =>
  until('everything was fetched', async () => (await sync.view()).listNote === null);

const sentIds = async (): Promise<string[]> =>
  (await server.documents()).documents.map(({ docId }) => docId).sort();

const IDS = ['later', 'made-up', 'real'];

async function trainedOn({ state }: Device): Promise<string[]> {
  const found = await Promise.all(IDS.map((id) => state.store.getSession(id)));
  return IDS.filter((_, index) => found[index] !== undefined);
}

export function deviceSyncCheck({ describe, it, expect }: Kit): void {
  describe("sync on the app's database", () => {
    it('never runs on practice units, whose workouts stay apart from the real ones', async () => {
      const other = await openDevice('other', memoryKeys(), 'node');
      await train(other.state, 'real');
      await other.sync.pair(ADDRESS, 'other');
      await complete(other);

      const keys = memoryKeys();
      const practice = await openDevice('phone', keys, 'mock');
      await train(practice.state, 'made-up');
      await practice.sync.pair(ADDRESS, 'phone');
      await practice.close();

      const real = await openDevice('phone', keys, 'node');
      await complete(real);
      expect(await trainedOn(real)).toEqual(['real']);
      await train(real.state, 'later');
      void real.sync.afterSessionEnd(undefined as never, undefined as never);
      await until('the real workout was sent', async () => (await sentIds()).length > 1);
      await complete(real);
      await real.close();

      const again = await openDevice('phone', keys, 'mock');
      expect(await trainedOn(again)).toEqual(['made-up']);
      expect(await sentIds()).toEqual(['later', 'real']);
      await again.close();
      await other.close();
      for (const file of [fileOf('other', 'node'), fileOf('phone', 'node')])
        await deleteDatabaseAsync(file);
      await deleteDatabaseAsync(fileOf('phone', 'mock'));
    });
  });
}
