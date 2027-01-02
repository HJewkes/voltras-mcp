// This server's own sync, from its two hooks to a real sync server and back (VW-1304). Practice
// units, made-up workouts and scratch files only.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { MockBLEAdapter } from '@voltras/node-sdk/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { captureTools } from '../../../../src/actions/capture-handlers.js';
import { loadConfig } from '../../../../src/config.js';
import { bootProcess } from '../../../../src/server.js';
import { endStaleLiveSession } from '../../../../src/state/idle-session-close.js';
import { PRIMARY_SLOT, type ServerState } from '../../../../src/state/server-state.js';
import { SqliteSessionStore } from '../../../../src/store/sqlite-store.js';
import { type StoredSet } from '../../../../src/store/types.js';
import { canonicalJson } from '../../../../src/sync/document/canonical-json.js';
import { startMacSync } from '../../../../src/sync/host/node/mac-sync.js';
import { type SyncRunner, type SyncTiming } from '../../../../src/sync/host/sync-runner.js';
import { readWorkout } from '../../../../src/sync/store/workout-reader.js';
import { arrangeWorkout } from '../../../../src/sync/workout/schema.js';
import { syncCommand } from '../../../../src/sync-command.js';
import { registerDeviceTools } from '../../../../src/tools/device-tools.js';
import { registerSessionTools } from '../../../../src/tools/session-tools.js';
import { revokeDevice } from '../auth/devices.js';
import { makeNightlyCopy } from '../backup/nightly.js';
import { restoreCopy } from '../backup/restore.js';
import { RealServer } from './real-server.js';

const NEVER = 3_600_000;
const HOUR = 3_600_000;
const ONLY_NUDGES: SyncTiming = { firstMs: NEVER, nudgedMs: 0, everyMs: NEVER };
const ONLY_THE_TIMER: SyncTiming = { firstMs: 20, nudgedMs: NEVER, everyMs: 20 };
const WAIT = { timeout: 10_000, interval: 10 };

let dir: string;
let server: RealServer;
const states: ServerState[] = [];
/** Everything the server wrote to its log. */
let logged: string[];

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'mac-sync-'));
  logged = [];
  for (const method of ['warn', 'error'] as const) {
    vi.spyOn(console, method).mockImplementation((...parts: unknown[]) => {
      logged.push(parts.map(asLogged).join(' '));
    });
  }
  server = await RealServer.start();
});

afterEach(async () => {
  for (const state of states.splice(0)) await shutDown(state);
  await server.close();
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const asLogged = (part: unknown): string =>
  part instanceof Error
    ? `${part.stack} ${JSON.stringify(part)} ${part.cause === undefined ? '' : asLogged(part.cause)}`
    : typeof part === 'string'
      ? part
      : JSON.stringify(part);

async function shutDown(state: ServerState): Promise<void> {
  await (state.sync as SyncRunner | undefined)?.stop();
  state.manager.dispose();
  await state.store.close();
}

/** Boots the whole server as `voltras-mcp` does. */
async function boot(name: string, env: Record<string, string> = {}): Promise<ServerState> {
  const state = await bootProcess(
    loadConfig({
      HOME: join(dir, name),
      VOLTRA_ADAPTER: 'mock',
      VMCP_DB_PATH: join(dir, `${name}.sqlite`),
      VMCP_LOG_LEVEL: 'debug',
      ...env,
    }),
  );
  states.push(state);
  return state;
}

/** The same with sync on, at a pace the test sets. */
async function mac(name: string, timing = ONLY_NUDGES): Promise<ServerState> {
  const state = await boot(name, paired(name));
  start(state, timing);
  return state;
}

/** These servers have practice units, with which only a test may sync. */
const start = (state: ServerState, timing: SyncTiming): SyncRunner | undefined =>
  startMacSync(state, { timing, practiceToo: true });

const paired = (name: string): Record<string, string> => ({
  VMCP_SYNC_SERVER: server.address,
  VMCP_SYNC_KEY_PATH: server.keyFile(name),
});

/** Syncs each in turn, twice, so that each has what the others sent. */
async function syncAll(...macs: ServerState[]): Promise<void> {
  for (const state of [...macs, ...macs]) {
    const before = server.requests.length;
    state.sync!.nudge();
    await vi.waitFor(() => expect(server.requests.length).toBeGreaterThan(before), WAIT);
    await (state.sync as SyncRunner).stop();
    start(state, ONLY_NUDGES);
  }
}

function madeUpSet(id: string, sessionId: string, at: string, weightLbs = 40): StoredSet {
  return {
    ...{ id, sessionId, exerciseId: 'cable-chest-press', startedAt: at, endedAt: at },
    ...{ partial: false, weightLbs, firmwareRepCount: 8 },
    reps: [{ id: `${id}-r1`, setId: id, index: 0 } as unknown as StoredSet['reps'][number]],
  };
}

const hoursAgo = (hours: number): string => new Date(Date.now() - hours * HOUR).toISOString();

/** Stores a workout with one set. Without `endedAt` nobody has ended it. */
async function train({ store }: ServerState, id: string, endedAt?: string): Promise<void> {
  const startedAt = endedAt ?? hoursAgo(1);
  await store.putSession({ id, startedAt });
  await store.putSet(madeUpSet(`${id}-set`, id, startedAt));
  if (endedAt !== undefined) await store.putSession({ id, startedAt, endedAt });
}

const sqlite = (state: ServerState): SqliteSessionStore => state.store as SqliteSessionStore;

const select = (state: ServerState, sql: string): Promise<unknown[]> =>
  sqlite(state).inSyncTransaction((db) => db.prepare(sql).all());

/** Every finished workout a store holds, as its document says it. */
function contents(state: ServerState): Promise<string> {
  return sqlite(state).inSyncTransaction((db, effort) => {
    const rows = db
      .prepare('SELECT id FROM sessions WHERE ended_at IS NOT NULL ORDER BY id')
      .all() as { id: string }[];
    return canonicalJson(
      Object.fromEntries(rows.map(({ id }) => [id, arrangeWorkout(readWorkout(db, effort, id)!)])),
    );
  });
}

const sentIds = async (): Promise<string[]> =>
  server.db
    .prepare('SELECT DISTINCT doc_id FROM versions ORDER BY doc_id')
    .all()
    .map((row) => String(row['doc_id']));

const sent = (...ids: string[]): Promise<void> =>
  vi.waitFor(async () => expect(await sentIds()).toEqual(ids), WAIT);

const openRows = async (state: ServerState, id: string): Promise<unknown[]> => [
  await select(state, `SELECT * FROM sessions WHERE id = '${id}'`),
  await select(state, `SELECT * FROM sets WHERE session_id = '${id}'`),
  await select(state, `SELECT * FROM reps WHERE set_id = '${id}-set'`),
];

describe('sync that is off', () => {
  const settings: [string, () => Record<string, string>][] = [
    ['nothing is set', () => ({})],
    ['there is an address and no key', () => ({ VMCP_SYNC_SERVER: server.address })],
    [
      'there is a key and no address',
      () => ({ VMCP_SYNC_KEY_PATH: server.keyFile('ipad'), VMCP_SYNC_SERVER: ' ' }),
    ],
    [
      'the address is not encrypted',
      () => ({ ...paired('ipad'), VMCP_SYNC_SERVER: 'http://server.example.ts.net' }),
    ],
    [
      'others can read the key',
      () => {
        const path = join(dir, 'open-key.json');
        writeFileSync(path, JSON.stringify(server.pair('ipad')), { mode: 0o644 });
        return { VMCP_SYNC_SERVER: server.address, VMCP_SYNC_KEY_PATH: path };
      },
    ],
  ];

  it.each(settings)('asks nobody anything when %s', async (_name, env) => {
    const fetched = vi.spyOn(globalThis, 'fetch');
    const state = await boot('mac', env());
    await train(state, 'w-1', hoursAgo(1));
    const tools = captureTools(state, [registerSessionTools]);
    await tools.get('session.start')!.handler({ exerciseName: 'Cable Row' });
    expect((await tools.get('session.end')!.handler({})).isError).toBeFalsy();

    expect(state.sync).toBeUndefined();
    expect(start(state, ONLY_THE_TIMER)).toBeUndefined();
    await new Promise((resolve) => setTimeout(resolve, 100));

    for (const table of ['sync_docs', 'sync_sending', 'sync_parked', 'sync_state']) {
      expect(await select(state, `SELECT * FROM ${table}`), table).toEqual([]);
    }
    expect(fetched).not.toHaveBeenCalled();
    expect(server.requests).toEqual([]);
  });
});

describe('with practice units', () => {
  const offLines = () => logged.filter((line) => line.includes('sync is off'));

  it('sync stays off with an address and a key, and says so once', async () => {
    const fetched = vi.spyOn(globalThis, 'fetch');
    const state = await boot('mac', paired('mac'));
    await train(state, 'made-up', hoursAgo(1));

    expect(state.sync).toBeUndefined();
    expect(offLines()).toEqual(['[INFO] sync is off: practice units are in use']);
    expect(fetched).not.toHaveBeenCalled();
  });

  it('says nothing about sync when it is not set up', async () => {
    await boot('mac');

    expect(logged.filter((line) => line.includes('sync'))).toEqual([]);
  });

  it('is the only thing that kept it off', async () => {
    const state = await boot('mac', paired('mac'));
    const runner = startMacSync({ ...state, config: { ...state.config, adapter: 'node' } });

    expect(runner).toBeDefined();
    await runner!.stop();
  });
});

describe('a finished workout', () => {
  it('goes out soon after the session ends', async () => {
    const state = await mac('mac');
    const tools = captureTools(state, [registerSessionTools]);
    await tools.get('session.start')!.handler({ exerciseName: 'Cable Row' });
    const { sessionId } = state.slots.get(PRIMARY_SLOT)!.live.session!;
    await state.store.putSet(madeUpSet(`${sessionId}-set`, sessionId, hoursAgo(0)));

    await tools.get('session.end')!.handler({});

    await sent(sessionId);
  });

  it('goes out at the next start when the idle rule closed it', async () => {
    const before = await boot('mac');
    await before.store.putSession({ id: 'forgotten', startedAt: hoursAgo(30) });
    await before.store.putSet(madeUpSet('forgotten-set', 'forgotten', hoursAgo(29)));
    await shutDown(states.pop()!);

    const state = await mac('mac', ONLY_THE_TIMER);

    await sent('forgotten');
    expect((await state.store.getSession('forgotten'))!.closedBy).toBe('rule:idle');
  });

  it('goes out without a nudge when the idle rule closes it in a running server', async () => {
    const state = await mac('mac', ONLY_THE_TIMER);
    const nudge = vi.spyOn(state.sync!, 'nudge');
    const startedAt = hoursAgo(9);
    await state.store.putSession({ id: 'stale', startedAt });
    await state.store.putSet(madeUpSet('stale-set', 'stale', startedAt));
    const { live } = state.slots.get(PRIMARY_SLOT)!;
    live.startSession({ sessionId: 'stale', startedAt, setIds: [] } as never);

    const waited = () => expect(logged.join('\n')).toContain('waits until the workout is over');
    await vi.waitFor(waited, WAIT);

    expect(await endStaleLiveSession(state, PRIMARY_SLOT, new Date())).toBe(true);

    await sent('stale');
    expect(nudge).not.toHaveBeenCalled();
  });

  it('is followed by another run when it ends while one is under way', async () => {
    const state = await mac('mac');
    await train(state, 'w-1', hoursAgo(3));
    let late: Promise<void> | undefined;
    server.onRequest = (name) => {
      // The list of changes has been read and sent by now.
      if (!name.startsWith('GET /v1/changes?after=1')) return;
      late ??= train(state, 'w-2', hoursAgo(2)).then(() => state.sync!.nudge());
    };

    state.sync!.nudge();

    await sent('w-1', 'w-2');
  });
});

describe('two computers', () => {
  it('end with the same workouts, and work out again what comes from them', async () => {
    const [a, b] = [await mac('a'), await mac('b')];
    for (const [i, state] of [a, b, a, b].entries()) {
      await train(state, `w-${i}`, hoursAgo(40 - i * 5));
    }

    await syncAll(a, b);

    expect(await contents(b)).toBe(await contents(a));
    expect(await sentIds()).toEqual(['w-0', 'w-1', 'w-2', 'w-3']);
    for (const state of [a, b]) {
      expect(await select(state, 'SELECT * FROM sync_marks')).toEqual([]);
      expect(await select(state, 'SELECT * FROM sync_tidy')).toEqual([]);
    }
  });

  // P9.
  it('share a rig, and a new weight for it', async () => {
    const [a, b] = [await mac('a'), await mac('b')];
    const rig = { id: 'rig-1', userId: 'local', name: 'made-up bar', createdAt: hoursAgo(50) };
    await a.store.putRig(rig);
    const startedAt = hoursAgo(20);
    await a.store.putSession({ id: 'w-1', startedAt });
    await a.store.putSet({ ...madeUpSet('w-1-set', 'w-1', startedAt), rigId: 'rig-1' });
    await a.store.putSession({ id: 'w-1', startedAt, endedAt: startedAt });
    await syncAll(a, b);
    expect(await b.store.getRig('rig-1')).toEqual(rig);
    expect((await b.store.getSet('w-1-set'))!.rigId).toBe('rig-1');

    const weighed = {
      ...rig,
      movingMassLbs: 31,
      method: 'stated',
      measuredAt: hoursAgo(1),
    } as const;
    await b.store.putRig(weighed);
    await syncAll(b, a);

    expect(await a.store.getRig('rig-1')).toEqual(weighed);
  });

  it('share a program, and its new dates', async () => {
    const [a, b] = [await mac('a'), await mac('b')];
    const block = { id: 'block-1', programId: 'p-1', orderIndex: 0, name: 'Base', weeksCount: 2 };
    const dates = { blockId: 'block-1', weeksCount: 2, skips: [] };
    const program = { id: 'p-1', name: 'made-up program', createdAt: hoursAgo(50) };
    await a.store.putTrainingProgram(program);
    await a.store.putTrainingBlock(block);
    await a.store.appendBlockSchedule({
      ...dates,
      ...{ startsOn: '2026-03-02', kind: 'planned', changedBy: 'user', declaredAt: hoursAgo(50) },
    });
    await syncAll(a, b);
    await b.store.appendBlockSchedule({
      ...dates,
      ...{ startsOn: '2026-03-09', kind: 'moved', changedBy: 'user', declaredAt: hoursAgo(1) },
    });
    await syncAll(b, a);

    expect(await b.store.getTrainingProgram('p-1')).toEqual(program);
    const history = await a.store.listBlockScheduleHistory('block-1');
    expect(history.map(({ startsOn }) => startsOn)).toEqual(['2026-03-02', '2026-03-09']);
    expect(history).toEqual(await b.store.listBlockScheduleHistory('block-1'));
  });

  it('can rebuild the server from one of them', async () => {
    const a = await mac('a');
    for (const id of ['w-1', 'w-2', 'w-3', 'w-4']) await train(a, id, hoursAgo(20));
    await syncAll(a);

    await server.switchTo(join(server.folder, 'rebuilt.sqlite'));
    server.pairAgain();
    await syncAll(a);
    const fresh = await mac('fresh');
    await syncAll(fresh);

    expect(await sentIds()).toEqual(['w-1', 'w-2', 'w-3', 'w-4']);
    expect(await contents(fresh)).toBe(await contents(a));
  });

  // P10.
  it('bring a server restored from an old copy up to date', async () => {
    const [a, b] = [await mac('a'), await mac('b')];
    await train(a, 'before', hoursAgo(50));
    await syncAll(a, b);
    const folder = join(dir, 'copies');
    const now = new Date('2026-03-02T03:00:00.000Z');
    makeNightlyCopy({ db: server.db, folder, now });
    await train(a, 'after', hoursAgo(20));
    await select(a, `UPDATE sets SET weight_lbs = 45 WHERE id = 'before-set' RETURNING id`);
    await syncAll(a, b);
    const whole = await contents(a);

    const target = join(server.folder, 'restored.sqlite');
    await restoreCopy({
      ...{ copy: join(folder, '2026-03-02.sqlite'), target, current: 'none' },
      readKey: () => Promise.reject(new Error('the copy is not encrypted')),
    });
    await server.switchTo(target);
    await train(b, 'on-b', hoursAgo(10));
    await syncAll(a, b);

    expect(await sentIds()).toEqual(['after', 'before', 'on-b']);
    expect(await contents(a)).toBe(await contents(b));
    expect(Object.keys(JSON.parse(await contents(a)) as object)).toEqual([
      'after',
      'before',
      'on-b',
    ]);
    expect(JSON.parse(await contents(a))).toMatchObject(JSON.parse(whole) as object);
  });
});

// P13.
describe('an open workout', () => {
  /** A second computer has sent one workout, so there is something to pull. */
  async function macWithNews(): Promise<ServerState> {
    const other = await mac('other');
    await train(other, 'news', hoursAgo(20));
    await syncAll(other);
    server.requests.length = 0;
    return mac('mac');
  }

  it('is never synced, and no request is made while it is open', async () => {
    const state = await macWithNews();
    await train(state, 'done', hoursAgo(10));
    const tools = captureTools(state, [registerSessionTools]);
    await tools.get('session.start')!.handler({ exerciseName: 'Cable Row' });
    const { sessionId } = state.slots.get(PRIMARY_SLOT)!.live.session!;
    await state.store.putSet(madeUpSet(`${sessionId}-set`, sessionId, hoursAgo(0)));
    const before = await openRows(state, sessionId);

    for (let i = 0; i < 5; i += 1) {
      state.sync!.nudge();
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    expect(logged.filter((line) => line.includes('sync waits')).length).toBeGreaterThan(0);
    expect(server.requests).toEqual([]);
    expect(await openRows(state, sessionId)).toEqual(before);
    expect(await state.store.getSession('news')).toBeUndefined();

    await tools.get('session.end')!.handler({});
    await sent(...['done', 'news', sessionId].sort());
    await vi.waitFor(async () => expect(await state.store.getSession('news')).toBeDefined(), WAIT);
  });

  it('that another server with the same store has open counts too', async () => {
    const state = await macWithNews();
    await train(state, 'elsewhere');

    state.sync!.nudge();
    await vi.waitFor(() => expect(logged.join()).toContain('sync waits'), WAIT);

    expect(server.requests).toEqual([]);
  });

  it('that a crash left behind long ago does not hold sync up', async () => {
    const state = await macWithNews();
    await state.store.putSession({ id: 'crashed', startedAt: hoursAgo(30) });

    await syncAll(state);

    expect(await state.store.getSession('news')).toBeDefined();
    expect((await state.store.getSession('crashed'))!.endedAt).toBeUndefined();
    expect(await sentIds()).toEqual(['news']);
  });

  it('stops a run before its next request, whichever request it starts at', async () => {
    const other = await mac('other');
    await train(other, 'news', hoursAgo(20));
    for (let at = 1; ; at += 1) {
      // A new server each time, so that every run has the same requests to make.
      await server.switchTo(':memory:');
      server.pairAgain();
      server.onRequest = () => undefined;
      await syncAll(other);
      const state = await mac(`mac-${at}`);
      await train(state, 'done', hoursAgo(10));
      server.requests.length = 0;
      const { live } = state.slots.get(PRIMARY_SLOT)!;
      server.onRequest = () => {
        if (server.requests.length !== at) return;
        live.startSession({ sessionId: 'open', startedAt: hoursAgo(0), setIds: [] } as never);
      };

      state.sync!.nudge();
      await vi.waitFor(() => expect(server.requests.length).toBeGreaterThan(0), WAIT);
      await (state.sync as SyncRunner).stop();

      if (live.session === undefined) {
        expect(at).toBeGreaterThan(5);
        return;
      }
      expect(server.requests).toHaveLength(at);
    }
  }, 30_000);

  it('stops the work after a pull between two lifts', async () => {
    const other = await mac('other');
    await train(other, 'news', hoursAgo(20));
    const second = { ...madeUpSet('row-set', 'news', hoursAgo(20)), exerciseId: 'cable-row' };
    await other.store.putSet(second);
    await syncAll(other);
    const state = await mac('mac');
    const { live } = state.slots.get(PRIMARY_SLOT)!;
    const work = vi.spyOn(SqliteSessionStore.prototype, 'rejudgeExercise');
    work.mockImplementationOnce(async () => {
      live.startSession({ sessionId: 'open', startedAt: hoursAgo(0), setIds: [] } as never);
      return Promise.resolve(0 as never);
    });

    state.sync!.nudge();
    await vi.waitFor(() => expect(work).toHaveBeenCalled(), WAIT);
    await (state.sync as SyncRunner).stop();

    expect(work).toHaveBeenCalledTimes(1);
    live.endSession();
    start(state, ONLY_NUDGES);
    await syncAll(state);
    expect(work.mock.calls.slice(1).map(([, lift]) => lift)).toEqual(
      expect.arrayContaining(['cable-chest-press', 'cable-row']),
    );
  });

  it('sends no command to a unit, connected or not', async () => {
    const state = await macWithNews();
    const tools = captureTools(state, [registerDeviceTools, registerSessionTools]);
    await tools.get('device.scan')!.handler({ timeoutMs: 1000 });
    const deviceId = state.manager.devices[0]!.id;
    expect((await tools.get('device.connect')!.handler({ deviceId })).isError).toBeFalsy();
    await train(state, 'done', hoursAgo(10));
    const written = vi.spyOn(MockBLEAdapter.prototype, 'write');

    await syncAll(state);

    expect(await state.store.getSession('news')).toBeDefined();
    expect(written).not.toHaveBeenCalled();
  }, 20_000);
});

describe('a server that does not answer', () => {
  it('holds up neither the start nor the end of a session', async () => {
    server.onRequest = () => true; // takes the request and never answers
    const state = await mac('mac', { ...ONLY_NUDGES, firstMs: 0 });
    await vi.waitFor(() => expect(server.requests).toHaveLength(1), WAIT);

    const tools = captureTools(state, [registerSessionTools]);
    expect((await tools.get('session.start')!.handler({ exerciseName: 'x' })).isError).toBeFalsy();
    expect((await tools.get('session.end')!.handler({})).isError).toBeFalsy();

    expect(server.requests).toHaveLength(1);
    await server.closeProxy();
  });

  it('leaves the work here, says so once, and gets it when it is back', async () => {
    const state = await mac('mac', ONLY_THE_TIMER);
    let isDown = true;
    server.onRequest = (_name, res) => {
      if (isDown) res.destroy();
      return isDown;
    };
    await train(state, 'w-1', hoursAgo(2));
    server.requests.length = 0;
    await vi.waitFor(() => expect(server.requests.length).toBeGreaterThan(3), WAIT);

    expect(logged.filter((line) => line.includes('cannot be reached'))).toHaveLength(1);

    isDown = false;
    await sent('w-1');
    await vi.waitFor(() => expect(logged.join()).toContain('sync works again'), WAIT);
  });
});

describe('the key', () => {
  const key = (): string => server.pair('mac').deviceKey;
  const nudgeAndWaitFor = async (state: ServerState, text: string): Promise<void> => {
    state.sync?.nudge();
    await vi.waitFor(() => expect(logged.join('\n')).toContain(text), WAIT);
  };

  it('never appears in the log, whatever goes wrong', async () => {
    const state = await mac('mac');
    const echo = (status: number) => {
      server.onRequest = (_name, res) => {
        const body = JSON.stringify({ error: key(), message: key(), epoch: key() });
        res.writeHead(status, { 'x-echo': key() }).end(body);
        return true;
      };
    };
    for (const status of [200, 404, 500]) {
      echo(status);
      await nudgeAndWaitFor(state, 'cannot be reached');
    }
    server.onRequest = () => undefined;
    await nudgeAndWaitFor(state, 'works again');
    await train(state, 'w-1', hoursAgo(2));
    await nudgeAndWaitFor(state, 'sent 1');
    revokeDevice(server.db, 'mac', new Date());
    await nudgeAndWaitFor(state, 'does not accept the key');
    for (const [i, text] of [`{"deviceKey":"${key()}"`, `{"deviceKey":"${key()}\\n"}`].entries()) {
      const path = join(dir, `bad-key-${i}`);
      writeFileSync(path, text, { mode: 0o600 });
      const env = { VMCP_SYNC_SERVER: server.address, VMCP_SYNC_KEY_PATH: path };
      start(await boot(`bad-${i}`, env), ONLY_NUDGES);
    }
    expect(logged.filter((line) => line.includes('does not hold a key'))).toHaveLength(2);

    expect(logged.join('\n')).not.toContain(key());
  });

  it('does not follow a redirect to another computer', async () => {
    const state = await mac('mac');
    const seen: unknown[] = [];
    const elsewhere = createServer((req, res) => {
      seen.push(req.headers);
      res.end();
    });
    await new Promise<void>((resolve) => elsewhere.listen(0, '127.0.0.1', resolve));
    const { port } = elsewhere.address() as AddressInfo;
    server.onRequest = (_name, res) => {
      res.writeHead(307, { location: `http://127.0.0.1:${port}/` }).end();
      return true;
    };

    await nudgeAndWaitFor(state, 'cannot be reached');

    expect(seen).toEqual([]);
    await new Promise((resolve) => elsewhere.close(resolve));
  });
});

describe('a running server', () => {
  it('syncs with the key the command line saved, until that one is taken away', async () => {
    const env = { VMCP_SYNC_SERVER: server.address, HOME: join(dir, 'mac') };
    const command = async (words: string): Promise<string> =>
      (await syncCommand(words.split(' '), loadConfig({ ...env, VMCP_DB_PATH: dbPath }))).message;
    const dbPath = join(dir, 'mac.sqlite');
    await command(`pair ${server.address} ${server.issueCode('Mac')}`);
    const state = await boot('mac', env);
    start(state, ONLY_NUDGES);
    await train(state, 'w-1', hoursAgo(2));
    expect(await command('status')).toContain('Waiting to be sent: 1 workout and 0 rigs.');

    state.sync!.nudge();
    await sent('w-1');
    await vi.waitFor(async () => expect(await command('status')).toMatch(/Last sync: \d/), WAIT);
    expect(await command('status')).toContain('Nothing is waiting to be sent.');
    await train(state, 'w-2', hoursAgo(1));
    expect(await command('status')).toContain('Waiting to be sent: 1 workout and 0 rigs.');

    await command('unpair');
    server.requests.length = 0;
    state.sync!.nudge();
    await vi.waitFor(() => expect(logged.join()).toContain('was unpaired'), WAIT);
    state.sync!.nudge();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(server.requests).toEqual([]);
    expect(logged.filter((line) => line.includes('was unpaired'))).toHaveLength(1);
  });
});

it('compares with the whole list on the first run only', async () => {
  const state = await mac('mac');
  await train(state, 'lost', hoursAgo(2));
  await select(state, 'DELETE FROM sync_marks RETURNING kind');
  const asked = (): number => server.requests.filter((name) => name.includes('documents')).length;

  state.sync!.nudge();
  await sent('lost');
  await train(state, 'w-2', hoursAgo(1));
  state.sync!.nudge();
  await sent('lost', 'w-2');

  expect(asked()).toBe(1);
});
