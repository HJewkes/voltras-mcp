import { connect } from 'node:net';
import { networkInterfaces } from 'node:os';
import { type DatabaseSync } from 'node:sqlite';
import { text } from 'node:stream/consumers';
import { afterEach, describe, expect, it } from 'vitest';

import {
  describeVersionServer,
  madeUpVersion,
} from '../../../../../src/sync/__tests__/version-server-contract.js';
import { sha256 } from '../../../../../src/sync/__tests__/sha256.js';
import { writeDeviceAuth, type DeviceCredential } from '../../../../../src/sync/device-auth.js';
import { SYNC_PATHS, type SyncErrorCode } from '../../../../../src/sync/protocol.js';
import { addDevice, listDevices, revokeDevice } from '../../auth/devices.js';
import { issuePairCode } from '../../auth/pair-codes.js';
import { createFirstCopyStore } from '../../first-copy/first-copy-store.js';
import { type ServerLogEvent } from '../../log.js';
import { openVersionsDatabase } from '../../versions/database.js';
import { createVersionStore } from '../../versions/version-store.js';
import { startListener } from '../listener.js';
import { MAX_PAIR_BYTES, MAX_PUSH_BYTES } from '../routes.js';
import { call, HOST, LOGIN, PROXY_HEADERS, remoteServer, type Call } from './http-client.js';

const NOW = new Date('2026-03-02T12:00:00.000Z');

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

interface Running {
  readonly port: number;
  readonly db: DatabaseSync;
  readonly logged: ServerLogEvent[];
  readonly clock: { now: Date };
  readonly pair: (label: string) => DeviceCredential;
  readonly ask: (request: Call) => ReturnType<typeof call>;
  readonly close: () => Promise<void>;
}

async function start(): Promise<Running> {
  const db = openVersionsDatabase(':memory:');
  const logged: ServerLogEvent[] = [];
  const clock = { now: NOW };
  const now = (): Date => clock.now;
  const log = (event: ServerLogEvent): void => void logged.push(event);
  const listener = await startListener({
    ...{ port: 0, proxy: { host: HOST, login: LOGIN }, db, now, log },
    versions: createVersionStore({ db, sha256, now, log }),
    firstCopy: createFirstCopyStore({ folder: '/nowhere', now }),
    copyAges: () => ({ nightlyCopyAgeSec: 60, nasCopyAgeSec: null }),
  });
  cleanups.push(() => db.close(), listener.close);
  const { port, close } = listener;
  const pair = (label: string): DeviceCredential => addDevice(db, label, NOW);
  return { port, db, logged, clock, pair, ask: (request) => call(port, request), close };
}

const refused = (error: SyncErrorCode): unknown => ({ error, message: expect.any(String) });

describeVersionServer('SQLite server over HTTP', async () => {
  const { port, pair } = await start();
  const paired = new Map<string, DeviceCredential>();
  return remoteServer(port, (name) => {
    const credential = paired.get(name) ?? pair(name);
    paired.set(name, credential);
    return credential;
  });
});

describe('the address it listens on', () => {
  it('answers on loopback and on no other address of this computer', async () => {
    const { port } = await start();
    const others = Object.values(networkInterfaces())
      .flatMap((addresses) => addresses ?? [])
      .filter(({ internal, family }) => !internal && family === 'IPv4')
      .map(({ address }) => address);

    for (const host of ['127.0.0.2', ...others]) {
      const outcome = await new Promise((resolve) => {
        const socket = connect({ host, port, timeout: 2000 });
        const end = (result: string) => () => {
          socket.destroy();
          resolve(result);
        };
        socket.once('connect', end('connected'));
        socket.once('error', end('closed'));
        socket.once('timeout', end('closed'));
      });
      expect(outcome).toBe('closed');
    }
  });

  it('stays off when its port is taken, rather than moving', async () => {
    const { port, db, close } = await start();
    const again = startListener({
      ...{ port, proxy: { host: HOST, login: LOGIN }, db, now: () => NOW, log: () => undefined },
      versions: createVersionStore({ db, sha256, now: () => NOW, log: () => undefined }),
      firstCopy: createFirstCopyStore({ folder: '/nowhere', now: () => NOW }),
      copyAges: () => ({ nightlyCopyAgeSec: null, nasCopyAgeSec: null }),
    });
    await expect(again).rejects.toMatchObject({ code: 'EADDRINUSE' });
    await close();
  });
});

describe('who may ask', () => {
  const everyRequest: [string, Call][] = [
    ['status', { path: SYNC_PATHS.status }],
    ['changes', { path: SYNC_PATHS.changes(0) }],
    ['documents', { path: SYNC_PATHS.documents }],
    ['a version', { path: SYNC_PATHS.version('x') }],
    ['a push', { path: SYNC_PATHS.versions, body: {} }],
    ['an unknown path', { path: '/v1/nothing' }],
  ];

  it.each(everyRequest)('refuses %s without a key', async (_name, request) => {
    const { ask } = await start();
    expect(await ask(request)).toMatchObject({ status: 401, json: refused('unauthorized') });
  });

  it('refuses a wrong key, an unknown device and another form of header', async () => {
    const { ask, pair } = await start();
    const ipad = pair('iPad');
    const mac = pair('Mac');
    const path = SYNC_PATHS.status;
    const wrong: Call[] = [
      { path, as: { ...ipad, deviceKey: mac.deviceKey } },
      { path, as: { ...ipad, deviceId: 'someone' } },
      { path, headers: { authorization: ipad.deviceKey } },
      { path, headers: { authorization: `${writeDeviceAuth(ipad)}.more` } },
    ];
    for (const request of wrong) expect((await ask(request)).status).toBe(401);
    expect((await ask({ path, as: ipad })).status).toBe(200);
  });

  it('refuses a revoked device at its next request, and no other', async () => {
    const { ask, pair, db } = await start();
    const ipad = pair('iPad');
    const mac = pair('Mac');
    const path = SYNC_PATHS.status;
    expect((await ask({ path, as: ipad })).status).toBe(200);

    revokeDevice(db, ipad.deviceId, NOW);

    expect(await ask({ path, as: ipad })).toMatchObject({
      status: 401,
      json: refused('unauthorized'),
    });
    expect((await ask({ path, as: mac })).status).toBe(200);
  });

  it('stores nothing from a device revoked while its push was arriving', async () => {
    const { port, pair, db, logged } = await start();
    const ipad = pair('iPad');
    const body = JSON.stringify({ version: await madeUpVersion() });
    const socket = connect(port, '127.0.0.1');
    const headers = {
      ...PROXY_HEADERS,
      authorization: writeDeviceAuth(ipad),
      'content-type': 'application/json',
      'content-length': Buffer.byteLength(body),
      connection: 'close',
    };
    const lines = Object.entries(headers).map(([name, value]) => `${name}: ${value}\r\n`);
    socket.write(`POST ${SYNC_PATHS.versions} HTTP/1.1\r\n${lines.join('')}\r\n`);
    socket.write(body.slice(0, 10));
    // The first check has passed once the device counts as seen.
    await expect.poll(() => listDevices(db)[0]?.lastSeenAt).not.toBeNull();

    revokeDevice(db, ipad.deviceId, NOW);
    socket.write(body.slice(10));

    expect(await text(socket)).toMatch(/^HTTP\/1\.1 401 /);
    expect(logged.map(({ event }) => event)).toEqual(['request']);
    expect(db.prepare('SELECT count(*) AS n FROM versions').get()).toEqual({ n: 0 });
  });

  it.each([
    ['a public Funnel request', { 'tailscale-funnel-request': '?1' }, 500, 'funnel'],
    ['another host name', { host: 'other.example.ts.net' }, 500, 'foreign_host'],
    ['no forwarded host', { 'x-forwarded-host': undefined }, 500, 'foreign_host'],
    ['plain http', { 'x-forwarded-proto': 'http' }, 500, 'not_https'],
    ['no login', { 'tailscale-user-login': undefined }, 500, 'no_login'],
    ['another login', { 'tailscale-user-login': 'guest@example.com' }, 401, 'other_login'],
  ])('refuses %s even with a good key, and says so once', async (_name, changed, status, check) => {
    const { ask, pair, logged } = await start();
    const headers = Object.fromEntries(
      Object.entries({ ...PROXY_HEADERS, ...changed }).filter(([, value]) => value !== undefined),
    );
    // `undefined` in the change means the header is absent, which the helper's defaults would undo.
    const absent = Object.entries(changed).filter(([, value]) => value === undefined);
    const request: Call = {
      path: SYNC_PATHS.status,
      as: pair('iPad'),
      headers: { ...headers, ...Object.fromEntries(absent.map(([name]) => [name, []])) },
    };

    expect((await ask(request)).status).toBe(status);
    expect((await ask(request)).status).toBe(status);
    expect(logged).toEqual([{ event: 'proxy_refused', check }]);
  });
});

describe('pairing', () => {
  const pairWith = (code: unknown): Call => ({ path: SYNC_PATHS.pair, body: { code } });

  it('swaps a code for a key that works, once', async () => {
    const { ask, db } = await start();
    const { code } = issuePairCode(db, 'iPad', NOW);

    const first = await ask(pairWith(code));
    const again = await ask(pairWith(code));

    expect(first.status).toBe(200);
    const as = first.json as DeviceCredential;
    expect((await ask({ path: SYNC_PATHS.status, as })).status).toBe(200);
    expect(again).toMatchObject({ status: 403, json: refused('pairing_refused') });
  });

  it('gives every bad code the same answer', async () => {
    const { ask, db, clock } = await start();
    const none = await ask(pairWith('22222222'));
    const { code } = issuePairCode(db, 'iPad', NOW);
    const wrong = await ask(pairWith('22222222'));
    const missing = await ask({ path: SYNC_PATHS.pair, body: null });
    clock.now = new Date(NOW.getTime() + 5 * 60_000);
    const late = await ask(pairWith(code));

    for (const answer of [none, wrong, missing, late]) {
      expect([answer.status, answer.text]).toEqual([403, none.text]);
    }
  });
});

describe('what it reads', () => {
  const noise = (bytes: number): Uint8Array => new Uint8Array(bytes).fill(32);

  it.each([
    ['a pairing request', SYNC_PATHS.pair, MAX_PAIR_BYTES],
    ['a push', SYNC_PATHS.versions, MAX_PUSH_BYTES],
  ])('refuses %s over its limit, with or without a stated length', async (_name, path, limit) => {
    const { ask, pair, db } = await start();
    const as = pair('iPad');
    const tooLarge = { path, as, body: noise(limit + 1) };

    for (const headers of [{}, { 'transfer-encoding': 'chunked' }]) {
      expect(await ask({ ...tooLarge, headers })).toMatchObject({
        status: 413,
        json: refused('too_large'),
      });
    }
    // At the limit it is read, and refused only for not being JSON.
    expect((await ask({ ...tooLarge, body: noise(limit) })).status).toBe(400);
    expect(db.prepare('SELECT count(*) AS n FROM versions').get()).toEqual({ n: 0 });
  });

  it.each([
    ['broken JSON', '{"version":', 'application/json'],
    ['text that is not UTF-8', new Uint8Array([34, 255, 34]), 'application/json'],
    ['another content type', '{}', 'text/plain'],
    ['nothing', 'null', 'application/json'],
  ])('refuses %s', async (_name, body, type) => {
    const { ask, pair } = await start();
    const request = { path: SYNC_PATHS.versions, as: pair('iPad'), body };
    expect(await ask({ ...request, headers: { 'content-type': type } })).toMatchObject({
      status: 400,
      json: refused('bad_request'),
    });
  });

  it.each(['/v1/changes', '/v1/changes?after=', '/v1/changes?after=1e3', '/v1/changes?after=-1'])(
    'refuses %s rather than sending everything',
    async (path) => {
      const { ask, pair } = await start();
      expect((await ask({ path, as: pair('iPad') })).status).toBe(400);
    },
  );

  it.each([
    ['GET', '/v1/pair'],
    ['DELETE', SYNC_PATHS.versions],
    ['POST', SYNC_PATHS.firstCopy],
    ['GET', '//'],
  ])('has no %s %s', async (method, path) => {
    const { ask, pair } = await start();
    expect(await ask({ method, path, as: pair('iPad') })).toMatchObject({
      status: 404,
      json: refused('not_found'),
    });
  });
});

describe('what it says', () => {
  it('gives its status by its own clock, with the ages it was given', async () => {
    const { ask, pair } = await start();
    const { json } = await ask({ path: SYNC_PATHS.status, as: pair('iPad') });
    expect(json).toEqual({
      epoch: expect.any(String),
      serverTime: NOW.toISOString(),
      nightlyCopyAgeSec: 60,
      nasCopyAgeSec: null,
    });
  });

  it('tells a device nothing about a fault, and keeps running', async () => {
    const { ask, pair, db, logged } = await start();
    const as = pair('iPad');
    const body = { version: await madeUpVersion() };
    db.exec(`CREATE TEMP TRIGGER fault BEFORE INSERT ON versions
      BEGIN SELECT RAISE(ABORT, 'grip slipped'); END`);

    const failed = await ask({ path: SYNC_PATHS.versions, as, body });
    db.exec('DROP TRIGGER temp.fault');

    expect(failed).toMatchObject({ status: 500, json: refused('server_error') });
    expect(failed.text + JSON.stringify(logged)).not.toContain('grip');
    expect(logged).toContainEqual({
      event: 'request_failed',
      route: 'push',
      error: expect.stringContaining('ERR_SQLITE_ERROR'),
    });
    expect((await ask({ path: SYNC_PATHS.versions, as, body })).status).toBe(200);
  });

  it('logs no body, label, code, key, login or host', async () => {
    const { ask, db, logged } = await start();
    const { code } = issuePairCode(db, 'Made-up iPad', NOW);
    const paired = await ask({ path: SYNC_PATHS.pair, body: { code } });
    const as = paired.json as DeviceCredential;
    const version = await madeUpVersion({ body: { note: 'grip slipped' } });
    await ask({ path: SYNC_PATHS.versions, as, body: { version } });
    await ask({ path: SYNC_PATHS.version(version.versionId), as });
    await ask({ path: `${SYNC_PATHS.version('grip')}?slipped`, as });
    await ask({ path: SYNC_PATHS.status, headers: { host: 'other.example.ts.net' } });

    expect(logged.map(({ event }) => event)).toEqual([
      'device_paired',
      'request',
      'version_stored',
      'request',
      'request',
      'request',
      'proxy_refused',
    ]);
    const lines = JSON.stringify(logged);
    for (const secret of ['grip', 'slipped', 'Made-up', code, as.deviceKey, LOGIN, 'ts.net']) {
      expect(lines).not.toContain(secret);
    }
  });
});

describe('stopping', () => {
  it('answers the request it has before it closes', async () => {
    const { ask, pair, close } = await start();
    const as = pair('iPad');
    const body = { version: await madeUpVersion({ body: { noise: 'x'.repeat(2_000_000) } }) };
    const answer = ask({ path: SYNC_PATHS.versions, as, body });
    // Any answer shows that the listener took the connection made before it.
    await ask({ path: SYNC_PATHS.status, as });

    await close();

    expect((await answer).status).toBe(200);
    await expect(ask({ path: SYNC_PATHS.status, as })).rejects.toMatchObject({
      code: 'ECONNREFUSED',
    });
  });
});
