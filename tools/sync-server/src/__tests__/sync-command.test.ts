// `voltras-mcp sync` against the whole sync server on a free port of this computer (VW-1304).

import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { loadConfig, type Config } from '../../../../src/config.js';
import { SqliteSessionStore } from '../../../../src/store/sqlite-store.js';
import { syncCommand } from '../../../../src/sync-command.js';
import { noteRun } from '../../../../src/sync/host/node/last-run.js';
import { readSyncSetup } from '../../../../src/sync/host/node/sync-setup.js';
import { listDevices } from '../auth/devices.js';
import { RealServer } from './real-server.js';

let dir: string;
let server: RealServer;
/** Everything any command printed. */
let printed: string[];
/** Every key that was on this computer. */
let keys: Set<string>;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'sync-command-'));
  [printed, keys] = [[], new Set()];
  for (const method of ['log', 'warn', 'error'] as const) {
    vi.spyOn(console, method).mockImplementation((...parts) => void printed.push(parts.join(' ')));
  }
  server = await RealServer.start();
});

afterEach(async () => {
  for (const key of keys) expect(printed.join('\n')).not.toContain(key);
  await server.close();
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const config = (env: Record<string, string> = {}): Config => loadConfig({ HOME: dir, ...env });
const keyPath = (): string => config().syncKeyPath;
const keyFile = () => JSON.parse(readFileSync(keyPath(), 'utf8')) as Record<string, string>;
const files = (): string[] =>
  existsSync(join(dir, '.voltras')) ? readdirSync(join(dir, '.voltras')) : [];

async function run(words: string, env?: Record<string, string>) {
  const outcome = await syncCommand(words.split(' '), config(env));
  printed.push(outcome.message);
  if (existsSync(keyPath()) && statSync(keyPath()).isFile()) {
    const key = /"deviceKey":"([^"]+)"/.exec(readFileSync(keyPath(), 'utf8'))?.[1];
    if (key !== undefined) keys.add(key);
  }
  return outcome;
}

const pairOnce = () => run(`pair ${server.address} ${server.issueCode('Mac')}`);

describe('pair', () => {
  it('saves a key that only the owner can read and the server accepts', async () => {
    const { isOk, message } = await pairOnce();

    expect(isOk).toBe(true);
    expect(message).toContain(`Paired with ${server.address}.`);
    expect(message).toContain(`set VMCP_SYNC_SERVER to ${server.address} and restart`);
    expect(statSync(keyPath()).mode & 0o777).toBe(0o600);
    expect(files()).toEqual(['sync-key.json']);
    const { deviceId, deviceKey } = keyFile();
    expect(listDevices(server.db)).toMatchObject([{ id: deviceId, label: 'Mac' }]);
    expect(readSyncSetup(config({ VMCP_SYNC_SERVER: server.address }))).toEqual({
      origin: server.address,
      credential: { deviceId, deviceKey },
    });
  });

  it('asks only for a restart when the address is set already', async () => {
    const words = `pair ${server.address} ${server.issueCode('Mac')}`;
    const { message } = await run(words, { VMCP_SYNC_SERVER: server.address });

    expect(message).toContain('Restart Voltras to start syncing.');
    expect(message).not.toContain('VMCP_SYNC_SERVER');
  });

  it('says that a wrong or used code did not work, and leaves no file', async () => {
    const code = server.issueCode('Mac');
    const wrong = await run(`pair ${server.address} WRONG-CODE`);
    expect(wrong).toMatchObject({ isOk: false });
    expect(wrong.message).toContain('That code did not work.');
    expect(files()).toEqual([]);

    await run(`pair ${server.address} ${code}`);
    const before = keyFile();
    const used = await run(`pair ${server.address} ${code} --replace`);
    expect(used.message).toContain('That code did not work.');
    expect(keyFile()).toEqual(before);
    expect(files()).toEqual(['sync-key.json']);
  });

  it('says when no sync server answers', async () => {
    const { address } = server;
    await server.closeProxy();

    const { isOk, message } = await run(`pair ${address} SOME-CODE`);

    expect(isOk).toBe(false);
    expect(message).toContain(`No sync server answered at ${address}.`);
    expect(files()).toEqual([]);
  });

  it('saves nothing when something else answers, and repeats none of it', async () => {
    for (const body of ['{"deviceId":"a","deviceKey":"b\\n"}', 'null', '<html>']) {
      server.onRequest = (_name, res) => res.end(body) !== undefined;
      const { message } = await run(`pair ${server.address} SOME-CODE`);
      expect(message).toContain('No sync server answered');
    }
    expect(files()).toEqual([]);
  });

  it('says when the server refuses for a reason of its own', async () => {
    server.onRequest = (_name, res) => {
      res.writeHead(500).end('{"error":"server_error","message":"private words"}');
      return true;
    };
    const { message } = await run(`pair ${server.address} SOME-CODE`);

    expect(message).toContain('answered but would not pair');
    expect(message).not.toContain('private words');
  });

  it.each(['http://server.example.ts.net', 'server.example.ts.net', 'https://a.example/path'])(
    'sends nothing to %s, which is not a plain https address',
    async (address) => {
      const fetched = vi.spyOn(globalThis, 'fetch');
      const { isOk, message } = await run(`pair ${address} SOME-CODE`);

      expect(isOk).toBe(false);
      expect(message).toContain('not an https address');
      expect(fetched).not.toHaveBeenCalled();
    },
  );

  it('replaces a key only when told to, and names the old one to revoke', async () => {
    await pairOnce();
    const old = keyFile();
    const code = server.issueCode('Mac again');
    server.requests.length = 0;

    const kept = await run(`pair ${server.address} ${code}`);
    expect(kept.isOk).toBe(false);
    expect(kept.message).toContain(`already paired with ${server.address}`);
    expect(kept.message).toContain('--replace');
    expect(server.requests).toEqual([]);
    expect(keyFile()).toEqual(old);

    const replaced = await run(`pair ${server.address} ${code} --replace`);
    expect(replaced.isOk).toBe(true);
    expect(replaced.message).toContain(`sync-server revoke ${old['deviceId']}`);
    expect(keyFile()['deviceKey']).not.toBe(old['deviceKey']);
  });

  it('never overwrites or deletes a file that is not a key', async () => {
    mkdirSync(join(dir, '.voltras'));
    writeFileSync(keyPath(), 'my notes');

    for (const words of [`pair ${server.address} ${server.issueCode('Mac')} --replace`, 'unpair']) {
      const { isOk, message } = await run(words);
      expect(isOk).toBe(false);
      expect(message).toContain('is not a key, so it was left alone');
    }

    expect(readFileSync(keyPath(), 'utf8')).toBe('my notes');
    expect(server.requests).toEqual([]);
  });

  it('does not use the code up when the key cannot be saved', async () => {
    mkdirSync(join(dir, '.voltras'), { mode: 0o555 });
    const code = server.issueCode('Mac');

    const { message } = await run(`pair ${server.address} ${code}`);

    chmodSync(join(dir, '.voltras'), 0o755);
    expect(message).toContain('The code was not used.');
    expect(server.requests).toEqual([]);
  });

  it('names the device to revoke when the key is lost after the code was used', async () => {
    const code = server.issueCode('Mac');
    server.onRequest = () => void mkdirSync(keyPath());

    const { isOk, message } = await run(`pair ${server.address} ${code}`);

    expect(isOk).toBe(false);
    const { id } = listDevices(server.db)[0]!;
    expect(message).toContain(`The code was used, but`);
    expect(message).toContain(`sync-server revoke ${id}`);
    expect(files()).toEqual(['sync-key.json']);
  });
});

describe('unpair', () => {
  it('deletes the key and the record of the last sync', async () => {
    await pairOnce();
    const { deviceId } = keyFile();
    noteRun(join(dir, '.voltras', 'sync-last-run.json'), 'done', new Date());

    const { isOk, message } = await run('unpair');

    expect(isOk).toBe(true);
    expect(message).toContain(`sync-server revoke ${deviceId}`);
    expect(files()).toEqual([]);
    expect((await run('unpair')).message).toBe('This computer is not paired.');
  });
});

describe('status', () => {
  const workout = async (store: SqliteSessionStore, id: string, source?: 'mock') => {
    const at = '2026-03-01T10:00:00.000Z';
    await store.putSession({ id, startedAt: at });
    await store.putSet({
      ...{ id: `${id}-set`, sessionId: id, startedAt: at, endedAt: at, partial: false, reps: [] },
      ...(source && { source }),
    });
    await store.putSession({ id, startedAt: at, endedAt: at });
  };
  const status = async (env?: Record<string, string>) => (await run('status', env)).message;

  it('says why sync is off', async () => {
    expect(await status()).toContain('Sync is off: VMCP_SYNC_SERVER is not set.');
    const env = { VMCP_SYNC_SERVER: server.address };
    expect(await status(env)).toContain('Sync is off: there is no key file');
    await pairOnce();
    expect(await status({ ...env, VOLTRA_ADAPTER: 'mock' })).toContain('practice units are in use');
    const elsewhere = { VMCP_SYNC_SERVER: 'https://other.example.ts.net' };
    expect(await status(elsewhere)).toContain('Sync is off: the key is for another server');
    chmodSync(keyPath(), 0o644);
    expect(await status(env)).toContain('Sync is off: other users can read the key file');
  });

  it('says that it is on, with which server, and asks nobody', async () => {
    await pairOnce();
    const fetched = vi.spyOn(globalThis, 'fetch');

    const message = await status({ VMCP_SYNC_SERVER: server.address });

    expect(message).toContain('Sync is on while Voltras is running.');
    expect(message).toContain(`paired with ${server.address}.`);
    expect(message).toContain('Last sync: none yet.');
    expect(fetched).not.toHaveBeenCalled();
  });

  it('tells the last try from the last one that worked', async () => {
    const path = join(dir, '.voltras', 'sync-last-run.json');
    noteRun(path, 'done', new Date('2026-03-01T10:00:00Z'));
    expect(await status()).toContain('Last sync: 3/1/2026, 10:00:00');
    noteRun(path, 'unreachable', new Date('2026-03-02T11:00:00Z'));
    noteRun(path, 'unreachable', new Date('2026-03-02T12:00:00Z'));

    const message = await status();

    expect(message).toMatch(/Last try: 3\/2\/2026, 12:00:00.* The server cannot be reached/);
    expect(message).toMatch(/Last sync: 3\/1\/2026, 10:00:00/);
  });

  it('counts what has still to be sent, without changing the store', async () => {
    mkdirSync(join(dir, '.voltras'));
    const { dbPath } = config();
    const store = await SqliteSessionStore.open(dbPath);
    await workout(store, 'w-1');
    await workout(store, 'w-2');
    await workout(store, 'practice', 'mock');
    await store.putSession({ id: 'open', startedAt: '2026-03-02T10:00:00.000Z' });
    await store.close();
    const before = readFileSync(dbPath);

    expect(await status()).toContain('Waiting to be sent: 2 workouts and 0 rigs.');
    expect(readFileSync(dbPath).equals(before)).toBe(true);
  });

  it('says that the count is not known without a store, and makes none', async () => {
    expect(await status()).toContain('How much is waiting is not known');
    expect(existsSync(config().dbPath)).toBe(false);
  });
});

it.each([
  '',
  'pair',
  'pair https://a.example',
  'status now',
  'unpair --replace',
  'stop',
  'pair --no',
])('shows how to use it for "sync %s"', async (words) => {
  const { isOk, message } = await run(words);
  expect(isOk).toBe(false);
  expect(message).toContain('Usage:');
});
