// Sync in the app, from its start to a real sync server and back (VW-1304). Everything but the
// phone: the key store is a fake. Practice units, made-up workouts and scratch files only.

import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import { type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { reportingMockManager } from '../../../../src/adapter/reporting-mock.js';
import { loadConfig } from '../../../../src/config.js';
import { configureLogger } from '../../../../src/logger.js';
import { buildState } from '../../../../src/state/build-state.js';
import { PRIMARY_SLOT, type ServerState } from '../../../../src/state/server-state.js';
import { SlotBindingsStore } from '../../../../src/state/slot-bindings.js';
import { SqliteSessionStore } from '../../../../src/store/sqlite-store.js';
import { type StoredSet } from '../../../../src/store/types.js';
import { DeviceSync, type KeyStore } from '../../../../src/sync/host/device-sync.js';
import { type SyncKey } from '../../../../src/sync/host/key.js';
import { type SyncTiming } from '../../../../src/sync/host/sync-runner.js';
import { INCOMPLETE } from '../../../../src/sync/host/sync-view.js';
import { revokeDevice } from '../auth/devices.js';
import { RealServer } from './real-server.js';

const HOUR = 3_600_000;
const SOON: SyncTiming = { firstMs: 0, nudgedMs: 0, everyMs: HOUR };
const WAIT = { timeout: 10_000, interval: 10 };

class FakeKeys implements KeyStore {
  key: SyncKey | null = null;
  /** Every key it was ever asked to keep. */
  readonly seen = new Set<string>();
  fails: 'read' | 'write' | 'remove' | undefined;

  read = async (): Promise<SyncKey | null> => this.unless('read', () => this.key);
  write = async (key: SyncKey): Promise<void> => {
    this.seen.add(key.deviceKey);
    this.unless('write', () => void (this.key = key));
  };
  remove = async (): Promise<void> => this.unless('remove', () => void (this.key = null));

  /** Its errors quote the key, as a careless one would. */
  private unless<T>(name: FakeKeys['fails'], work: () => T): T {
    if (this.fails === name) throw new Error(`cannot ${name} ${JSON.stringify(this.key)}`);
    return work();
  }
}

/** One phone. Closing and opening it again keeps its files and its key. */
class Phone {
  readonly keys = new FakeKeys();
  sync!: DeviceSync;
  state!: ServerState;
  readonly folder = join(dir, `phone-${phones.length}`);

  constructor() {
    phones.push(this);
    mkdirSync(this.folder);
  }

  async open(adapter: 'mock' | 'node' = 'node', timing = SOON): Promise<this> {
    const databasePath = join(this.folder, 'app.sqlite');
    const config = loadConfig({
      ...{ HOME: this.folder, VOLTRA_ADAPTER: adapter, VMCP_DB_PATH: databasePath },
      VMCP_LOG_LEVEL: 'debug',
    });
    configureLogger(config);
    this.sync = new DeviceSync({ keys: this.keys, folder: this.folder, timing });
    this.state = await buildState({
      config,
      // No radio, whatever the adapter is called.
      manager: reportingMockManager(),
      store: await SqliteSessionStore.open(databasePath),
      slotBindings: SlotBindingsStore.open(config.slotBindingsPath),
      afterSessionEnd: [this.sync.afterSessionEnd],
    });
    this.sync.started(this.state);
    return this;
  }

  async close(): Promise<void> {
    await this.sync.stopping();
    this.state.manager.dispose();
    await this.state.store.close();
  }

  async pair(): Promise<void> {
    const result = await this.sync.pair(server.address, server.issueCode('Phone'));
    expect(result.outcome).toBe('paired');
  }

  /** Stores a finished workout with one set, as the units in use would. */
  async train(id: string, hours = 2): Promise<void> {
    const { store } = this.state;
    const at = new Date(Date.now() - hours * HOUR).toISOString();
    await store.putSession({ id, startedAt: at });
    await store.putSet({
      ...{ id: `${id}-set`, sessionId: id, exerciseId: 'cable-row', startedAt: at, endedAt: at },
      ...{ partial: false, weightLbs: 40, firmwareRepCount: 8 },
      source: this.state.config.adapter === 'mock' ? 'mock' : 'local',
      reps: [{ id: `${id}-r1`, setId: `${id}-set`, index: 0 }] as unknown as StoredSet['reps'],
    });
    await store.putSession({ id, startedAt: at, endedAt: at });
  }

  openWorkout(): void {
    const session = { sessionId: 'open', startedAt: new Date().toISOString(), setIds: [] };
    this.state.slots.get(PRIMARY_SLOT)!.live.startSession(session as never);
  }

  endWorkout(): void {
    this.state.slots.get(PRIMARY_SLOT)!.live.endSession();
    void this.sync.afterSessionEnd(undefined as never, undefined as never);
  }

  /** Waits for a run that got everything. */
  complete = (): Promise<void> =>
    vi.waitFor(async () => expect((await this.sync.view()).listNote).toBeNull(), WAIT);

  has = async (id: string): Promise<boolean> =>
    (await this.state.store.getSession(id)) !== undefined;
}

let dir: string;
let server: RealServer;
let phones: Phone[];
let logged: string[];

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'device-sync-'));
  phones = [];
  logged = [];
  for (const method of ['warn', 'error'] as const) {
    vi.spyOn(console, method).mockImplementation((...parts: unknown[]) => {
      logged.push(parts.map((p) => (p instanceof Error ? p.stack : JSON.stringify(p))).join(' '));
    });
  }
  server = await RealServer.start();
});

afterEach(async () => {
  for (const phone of phones) await phone.close().catch(() => undefined);
  await server.close();
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const sentIds = (): string[] =>
  server.db
    .prepare('SELECT DISTINCT doc_id FROM versions ORDER BY doc_id')
    .all()
    .map((row) => String(row['doc_id']));

const sent = (...ids: string[]): Promise<void> =>
  vi.waitFor(() => expect(sentIds()).toEqual(ids), WAIT);

const pushes = (): string[] =>
  server.requests.filter((name) => name.startsWith('POST /v1/versions'));

const pause = (ms = 100): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Another device has sent these. */
async function othersSent(...ids: string[]): Promise<void> {
  const other = await new Phone().open();
  for (const id of ids) await other.train(id, 30);
  await other.pair();
  await sent(...ids);
  await other.complete();
  await other.close();
  server.requests.length = 0;
}

describe('on practice units', () => {
  it('fetches what others sent and sends nothing', async () => {
    await othersSent('real');
    const phone = await new Phone().open('mock');
    await phone.train('made-up');

    await phone.pair();
    await phone.complete();

    expect(await phone.has('real')).toBe(true);
    expect(pushes()).toEqual([]);
    expect(sentIds()).toEqual(['real']);
    expect(await phone.sync.view()).toMatchObject({
      pairing: 'paired',
      practiceNote: 'Practice units: this device only fetches.',
      waiting: 'Nothing',
    });
  });

  it('sends no edit of a real workout either, and says that one waits', async () => {
    await othersSent('real');
    const phone = await new Phone().open('mock');
    await phone.pair();
    await phone.complete();
    await phone.state.store.putSession({
      ...(await phone.state.store.getSession('real'))!,
      notes: 'made-up note',
    });

    await phone.sync.left();
    phone.sync.returned();
    await phone.complete();

    expect(pushes()).toEqual([]);
    expect(server.versions()).toBe(1);
    expect((await phone.sync.view()).waiting).toBe('1 workout');
  });

  it('a practice workout stays here after a switch to real units', async () => {
    const phone = await new Phone().open('mock');
    await phone.train('made-up');
    await phone.state.store.putSession({ id: 'empty', startedAt: '2026-01-01T10:00:00.000Z' });
    await phone.state.store.putSession({
      ...{ id: 'empty', startedAt: '2026-01-01T10:00:00.000Z' },
      endedAt: '2026-01-01T10:05:00.000Z',
    });
    await phone.pair();
    await phone.complete();
    await phone.close();

    await phone.open('node');
    await phone.train('real');
    phone.sync.afterSessionEnd(undefined as never, undefined as never);
    await sent('real');
    await phone.complete();

    expect(sentIds()).toEqual(['real']);
    expect(await phone.has('made-up')).toBe(true);
  });
});

describe('leaving the app', () => {
  it('ends a run that waits for the server, and coming back finishes it', async () => {
    await othersSent('w-1', 'w-2', 'w-3', 'w-4');
    const phone = await new Phone().open();
    server.onRequest = (name) => name.startsWith('GET /v1/version');
    await phone.pair();
    await vi.waitFor(() => expect(server.requests.join()).toContain('GET /v1/version'), WAIT);

    const startedAt = performance.now();
    await phone.sync.left();

    expect(performance.now() - startedAt).toBeLessThan(2_000);
    const asked = server.requests.length;
    server.onRequest = () => undefined;
    void phone.sync.afterSessionEnd(undefined as never, undefined as never);
    await pause();
    expect(server.requests).toHaveLength(asked);
    expect((await phone.sync.view()).listNote).toBe(INCOMPLETE);

    phone.sync.returned();
    await phone.complete();
    expect(await phone.has('w-1')).toBe(true);
    expect(await phone.has('w-4')).toBe(true);
  });

  it('while sync is still starting leaves it stopped', async () => {
    const phone = await new Phone().open();
    await phone.pair();
    await phone.close();
    server.requests.length = 0;
    await phone.open();
    await phone.sync.left();
    await pause();

    expect(server.requests).toEqual([]);
  });

  it('keeps sync stopped when pairing ends after that', async () => {
    const phone = await new Phone().open();
    await phone.sync.left();
    await phone.pair();
    server.requests.length = 0;
    await pause();

    expect(server.requests).toEqual([]);
  });

  it('stops everything, however often the app said that it was back', async () => {
    const phone = await new Phone().open('node', { ...SOON, everyMs: 10 });
    await phone.pair();
    for (let i = 0; i < 3; i += 1) phone.sync.returned();
    await phone.complete();

    await phone.sync.left();
    await pause(20);
    server.requests.length = 0;
    await pause();

    expect(server.requests).toEqual([]);
  });

  it('and coming back many times ends with one runner', async () => {
    const phone = await new Phone().open();
    await phone.pair();
    await phone.complete();
    for (let i = 0; i < 5; i += 1) {
      void phone.sync.left();
      phone.sync.returned();
    }
    await phone.complete();
    server.requests.length = 0;

    await phone.sync.left();
    await pause();

    expect(server.requests).toEqual([]);
  });
});

it('makes no request while a workout is open, and syncs when it ends', async () => {
  await othersSent('news');
  const phone = await new Phone().open();
  phone.openWorkout();
  await phone.pair();
  await pause();

  expect(server.requests.filter((name) => !name.includes('pair'))).toEqual([]);
  expect(await phone.sync.view()).toMatchObject({
    trouble: 'A workout is open, so sync waits.',
    listNote: INCOMPLETE,
  });

  phone.endWorkout();
  await phone.complete();
  expect(await phone.has('news')).toBe(true);
});

describe('pairing', () => {
  it('is off and quiet before, and needs no note on a list of its own', async () => {
    const phone = await new Phone().open();
    await phone.train('w-1');

    expect(await phone.sync.view()).toEqual({
      ...{ pairing: 'none', server: null, lastSync: 'Not yet', waiting: '1 workout' },
      ...{ isSyncing: false, trouble: null, practiceNote: null, listNote: null },
    });
    expect(server.requests).toEqual([]);
  });

  it('says what was wrong, and keeps no key', async () => {
    const phone = await new Phone().open();
    const pair = async (address: string, code: string): Promise<string> =>
      (await phone.sync.pair(address, code)).outcome;

    expect(await pair('http://server.example.ts.net', 'x')).toBe('bad_address');
    expect(await pair(server.address, 'WRONG-CODE')).toBe('code_refused');
    const { address } = server;
    await server.closeProxy();
    expect(await pair(address, 'x')).toBe('no_answer');
    expect(phone.keys.key).toBeNull();
  });

  it('asks before it replaces a key', async () => {
    const phone = await new Phone().open();
    await phone.pair();
    const old = phone.keys.key!;
    const code = server.issueCode('Phone');

    expect((await phone.sync.pair(server.address, code)).outcome).toBe('already_paired');
    expect(phone.keys.key).toBe(old);
    const again = await phone.sync.pair(server.address, code, { replace: true });

    expect(again.outcome).toBe('paired');
    expect(again.text).toContain(`sync-server revoke ${old.deviceId}`);
    expect(phone.keys.key!.deviceId).not.toBe(old.deviceId);
  });

  it('spends no code when the device cannot keep a key', async () => {
    const phone = new Phone();
    phone.keys.fails = 'read';
    await phone.open();

    const result = await phone.sync.pair(server.address, server.issueCode('Phone'));

    expect(result.outcome).toBe('cannot_keep_key');
    expect(server.requests).toEqual([]);
    expect(await phone.sync.view()).toMatchObject({
      pairing: 'unknown',
      trouble: 'This device could not read its sync key.',
    });
  });

  it('goes on when a key that could not be read can be read again', async () => {
    const phone = await new Phone().open();
    await phone.pair();
    await phone.close();
    phone.keys.fails = 'read';
    await phone.open();
    await phone.sync.tryAgain();
    expect((await phone.sync.view()).pairing).toBe('unknown');

    phone.keys.fails = undefined;
    await phone.sync.tryAgain();

    await phone.complete();
    expect(await phone.sync.view()).toMatchObject({ pairing: 'paired', trouble: null });
  });

  it('replaces a key that cannot be read, but only once the new one is here', async () => {
    const phone = await new Phone().open();
    await phone.pair();
    const old = phone.keys.key!;
    await phone.close();
    phone.keys.fails = 'read';
    await phone.open();
    const again = (code: string) => phone.sync.pair(server.address, code, { replace: true });

    expect((await again('WRONG-CODE')).outcome).toBe('code_refused');
    expect(phone.keys.key).toBe(old);

    const result = await again(server.issueCode('Phone'));
    expect(result.outcome).toBe('paired');
    expect(result.text).toContain(`sync-server revoke ${old.deviceId}`);
    await phone.complete();
    expect((await phone.sync.view()).pairing).toBe('paired');
    expect(phone.keys.key!.deviceId).not.toBe(old.deviceId);
  });

  it('claims nothing when the key could not be saved', async () => {
    const phone = await new Phone().open();
    phone.keys.fails = 'write';

    const result = await phone.sync.pair(server.address, server.issueCode('Phone'));

    expect(result.outcome).toBe('key_lost');
    expect(result.text).toMatch(/sync-server revoke \S+$/);
    expect((await phone.sync.view()).pairing).toBe('none');
  });

  it('ends with unpairing, which keeps the workouts', async () => {
    await othersSent('real');
    const phone = await new Phone().open();
    await phone.pair();
    await phone.complete();
    server.requests.length = 0;

    phone.keys.fails = 'remove';
    expect((await phone.sync.unpair()).isOk).toBe(false);
    expect((await phone.sync.view()).pairing).toBe('paired');
    phone.keys.fails = undefined;
    await phone.sync.left();
    phone.sync.returned();
    await phone.complete();
    expect((await phone.sync.unpair()).isOk).toBe(true);
    server.requests.length = 0;
    phone.sync.returned();
    await pause();

    expect(phone.keys.key).toBeNull();
    expect(server.requests).toEqual([]);
    expect(await phone.has('real')).toBe(true);
    // Others may have trained since.
    expect(await phone.sync.view()).toMatchObject({ pairing: 'none', listNote: INCOMPLETE });
  });

  it('does not come back with a key that an earlier install left', async () => {
    const before = await new Phone().open();
    await before.pair();
    await before.close();
    const phone = new Phone();
    phone.keys.key = before.keys.key;
    server.requests.length = 0;

    await phone.open();
    await pause();

    expect((await phone.sync.view()).pairing).toBe('none');
    expect(phone.keys.key).toBeNull();
    expect(server.requests).toEqual([]);
  });
});

describe('the note that a list may be incomplete', () => {
  it('stays until every page was fetched', async () => {
    await othersSent('w-1', 'w-2', 'w-3', 'w-4', 'w-5');
    const phone = await new Phone().open();
    let isDown = true;
    server.onRequest = (name, res) => {
      // The first page arrives, and the next does not.
      const isCut = isDown && pagesAsked() > 1 && name.startsWith('GET');
      if (isCut) res.destroy();
      return isCut;
    };
    const pagesAsked = (): number =>
      server.requests.filter((name) => name.startsWith('GET /v1/changes')).length;
    await phone.pair();
    await vi.waitFor(async () => {
      expect((await phone.sync.view()).trouble).toBe('The server cannot be reached.');
    }, WAIT);

    expect((await phone.sync.view()).listNote).toBe(INCOMPLETE);

    isDown = false;
    void phone.sync.afterSessionEnd(undefined as never, undefined as never);
    await phone.complete();
    for (const id of ['w-1', 'w-5']) expect(await phone.has(id)).toBe(true);
  });

  it('comes back at each start, until a run has finished', async () => {
    const phone = await new Phone().open();
    await phone.pair();
    await phone.complete();
    await phone.close();
    await phone.open('node', { ...SOON, firstMs: HOUR });

    expect((await phone.sync.view()).listNote).toBe(INCOMPLETE);
  });

  it('stands while a document that arrived cannot be shown', async () => {
    const phone = await new Phone().open();
    await phone.pair();
    await phone.complete();
    await (phone.state.store as SqliteSessionStore).inSyncTransaction((db) => {
      const columns = db.prepare('PRAGMA table_info(sync_parked)').all() as {
        name: string;
        type: string;
      }[];
      const values = columns.map(({ type }) => (type === 'TEXT' ? `'[]'` : '1'));
      const names = columns.map(({ name }) => name);
      db.prepare(`INSERT INTO sync_parked (${names.join()}) VALUES (${values.join()})`).run();
    });

    expect((await phone.sync.view()).listNote).toBe(INCOMPLETE);
  });
});

describe('the key', () => {
  it('is in no file, log line or text, whatever goes wrong', async () => {
    const phone = await new Phone().open();
    await phone.train('w-1');
    await phone.pair();
    await phone.complete();
    const { deviceId } = phone.keys.key!;
    const texts = [JSON.stringify(await phone.sync.view())];
    revokeDevice(server.db, deviceId, new Date());
    void phone.sync.afterSessionEnd(undefined as never, undefined as never);
    await vi.waitFor(async () => {
      expect((await phone.sync.view()).trouble).toContain('pair again');
    }, WAIT);
    for (const fails of ['write', 'remove', 'read'] as const) {
      phone.keys.fails = fails;
      const code = server.issueCode('Phone');
      texts.push(JSON.stringify(await phone.sync.pair(server.address, code, { replace: true })));
      texts.push(JSON.stringify(await phone.sync.unpair()));
      texts.push(JSON.stringify(await phone.sync.view()));
    }
    phone.keys.fails = undefined;
    await phone.pair();
    await phone.close();
    phone.keys.fails = 'read';
    await phone.open();
    texts.push(JSON.stringify(await phone.sync.view()));
    await phone.close();

    const files = readdirSync(phone.folder, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => readFileSync(join(entry.parentPath, entry.name), 'latin1'));
    expect(files.length).toBeGreaterThan(1);
    expect(phone.keys.seen.size).toBeGreaterThan(2);
    for (const key of phone.keys.seen) {
      for (const text of [...files, ...texts, ...logged]) expect(text).not.toContain(key);
    }
  });

  it('does not follow a redirect, when pairing or later', async () => {
    const seen: unknown[] = [];
    const elsewhere = createServer((req, res) => {
      seen.push(req.headers);
      res.end('{}');
    });
    await new Promise<void>((resolve) => elsewhere.listen(0, '127.0.0.1', resolve));
    const { port } = elsewhere.address() as AddressInfo;
    const redirect = (_name: string, res: ServerResponse): boolean => {
      res.writeHead(307, { location: `http://127.0.0.1:${port}/` }).end();
      return true;
    };
    const phone = await new Phone().open();

    server.onRequest = redirect;
    const refused = await phone.sync.pair(server.address, server.issueCode('Phone'));
    expect(refused.outcome).not.toBe('paired');
    server.onRequest = () => undefined;
    await phone.pair();
    await phone.complete();
    server.onRequest = redirect;
    void phone.sync.afterSessionEnd(undefined as never, undefined as never);
    await vi.waitFor(async () => expect((await phone.sync.view()).trouble).not.toBeNull(), WAIT);

    expect(seen).toEqual([]);
    await new Promise((resolve) => elsewhere.close(resolve));
  });
});

it('tells a page when there is something new to show', async () => {
  const phone = await new Phone().open();
  let calls = 0;
  const end = phone.sync.subscribe(() => (calls += 1));
  await phone.pair();
  await phone.complete();
  expect(calls).toBeGreaterThan(1);

  end();
  calls = 0;
  await phone.sync.unpair();
  expect(calls).toBe(0);
});

it('syncs at once when asked, and says so until that is over', async () => {
  const phone = await new Phone().open();
  await phone.pair();
  await phone.complete();
  await phone.train('w-1');

  phone.sync.syncNow();

  expect((await phone.sync.view()).isSyncing).toBe(true);
  await vi.waitFor(async () => expect((await phone.sync.view()).isSyncing).toBe(false), WAIT);
  expect(sentIds()).toEqual(['w-1']);
  expect((await phone.sync.view()).lastSync).toMatch(/^Today, \d/);
  await phone.sync.left();
  phone.sync.syncNow();
  expect((await phone.sync.view()).isSyncing).toBe(false);
});
