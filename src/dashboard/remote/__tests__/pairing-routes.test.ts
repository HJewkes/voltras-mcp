// Pairing, listing and revoking from the Mac (VW-854), over real HTTP on loopback: the Mac's
// routes on one port, the phone's on the other, wired as `runServer` wires them.
//
// MUTATIONS (pairing-routes.test.mutations.json).

import { mkdtempSync, rmSync } from 'node:fs';
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { loadConfig } from '../../../config.js';
import { log } from '../../../logger.js';
import { bootstrapState } from '../../../state/bootstrap-state.js';
import type { ServerState } from '../../../state/server-state.js';
import { startDashboardServer, type DashboardServerHandle } from '../../server.js';
import { WRITE_TOKEN_HEADER } from '../../write-guard.js';
import { startRemoteAccess, type RemoteAccessHandle } from '../listener.js';
import { PairedDevices } from '../paired-devices.js';
import { PAIRING_CODE_LIFETIME_MS, PairingCodes } from '../pairing-codes.js';
import { pairingRoutes, type CodeReply, type DevicesReply } from '../pairing-routes.js';

const HOST = 'mac.example.ts.net';
const LOGIN = 'owner@example.com';

const savedEnv = { ...process.env };
let state: ServerState;
let dir: string;
let now: number;
let mac: DashboardServerHandle;
let remote: RemoteAccessHandle;

beforeAll(async () => {
  Object.assign(process.env, { VOLTRA_ADAPTER: 'mock', VMCP_DB_PATH: ':memory:' });
  state = await bootstrapState(loadConfig());
});

afterAll(async () => {
  await state.store.close();
  process.env = { ...savedEnv };
});

async function start(remoteHost: string | undefined): Promise<void> {
  const pairing = {
    devices: new PairedDevices(join(dir, 'paired-devices.json'), () => now),
    codes: new PairingCodes(() => now),
  };
  mac = await startDashboardServer({
    port: 0,
    state,
    loopbackRoutes: pairingRoutes({ ...pairing, remoteHost, status: () => remote.status }),
  });
  remote = await startRemoteAccess({ remoteHost, remotePort: 0 }, state, true, pairing);
}

async function stop(): Promise<void> {
  await Promise.all([mac.close(), remote.close()]);
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'vmcp-pairing-'));
  now = Date.now();
  await start(HOST);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await stop();
  rmSync(dir, { recursive: true, force: true });
});

interface Reply {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

interface Sent {
  port: number;
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
}

function send(path: string, { port, method = 'GET', headers = {}, body }: Sent): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      let text = '';
      res.on('data', (chunk: Buffer) => void (text += chunk.toString('utf8')));
      res.on('end', () =>
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body: text }),
      );
    });
    req.on('error', reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

const macWrite = (method: string, path: string, body?: unknown, headers = {}): Promise<Reply> =>
  send(path, {
    port: mac.port,
    method,
    body,
    headers: {
      origin: `http://127.0.0.1:${mac.port}`,
      'content-type': 'application/json',
      [WRITE_TOKEN_HEADER]: mac.writeToken,
      ...headers,
    },
  });

async function list(): Promise<DevicesReply> {
  const reply = await send('/api/devices', { port: mac.port });
  expect(reply.status).toBe(200);
  return JSON.parse(reply.body) as DevicesReply;
}

async function newCode(kind: 'phone' | 'ipad' = 'phone'): Promise<CodeReply> {
  const reply = await macWrite('POST', '/api/devices/code', { kind });
  expect(reply.status).toBe(200);
  return JSON.parse(reply.body) as CodeReply;
}

/** What Serve sends on for the owner's phone. */
const SERVED = {
  host: HOST,
  'x-forwarded-host': HOST,
  'x-forwarded-proto': 'https',
  'tailscale-user-login': LOGIN,
};

const fromPhone = (path: string, cookie?: string): Promise<Reply> =>
  send(path, {
    port: remote.status.port as number,
    headers: { ...SERVED, ...(cookie === undefined ? {} : { cookie }) },
  });

/** Type a code into the phone. Resolves to the cookie it was given. */
async function typeCode(code: string): Promise<string> {
  const reply = await send('/api/pair', {
    port: remote.status.port as number,
    method: 'POST',
    headers: { ...SERVED, origin: `https://${HOST}`, 'content-type': 'application/json' },
    body: { code },
  });
  expect(reply.status).toBe(200);
  return (reply.headers['set-cookie']?.[0] ?? '').split(';')[0];
}

function openStream(cookie: string): Promise<{ closed: Promise<number> }> {
  return new Promise((resolve, reject) => {
    const target = { host: '127.0.0.1', port: remote.status.port, path: '/api/stream' };
    const req = httpRequest({ ...target, headers: { ...SERVED, cookie } }, (res) => {
      const closed = new Promise<number>((done) => res.once('close', () => done(Date.now())));
      res.on('error', () => undefined);
      res.once('data', () => resolve({ closed }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('pairing a phone from the Mac', () => {
  it('pairs, uses, revokes, closes the stream within 5 s and pairs again', async () => {
    const cookie = await typeCode((await newCode()).code);
    expect((await fromPhone('/api/snapshot', cookie)).status).toBe(200);
    const { devices } = await list();
    expect(devices).toMatchObject([{ kind: 'phone', label: 'Phone' }]);
    expect(devices[0].lastSeenAt).not.toBeNull();

    const { closed } = await openStream(cookie);
    const revokedAt = Date.now();
    expect((await macWrite('DELETE', `/api/devices/${devices[0].id}`)).status).toBe(200);
    expect((await fromPhone('/api/snapshot', cookie)).status).toBe(401);
    expect((await list()).devices).toEqual([]);
    // The production interval, with a second for a busy machine.
    expect((await closed) - revokedAt).toBeLessThan(6000);

    const again = await typeCode((await newCode()).code);
    expect(again).not.toBe(cookie);
    expect((await fromPhone('/api/snapshot', again)).status).toBe(200);
    expect((await fromPhone('/api/snapshot', cookie)).status).toBe(401);
  }, 15_000);

  it('takes the kind from the Mac and numbers a second one', async () => {
    for (const kind of ['phone', 'phone', 'ipad'] as const) {
      await typeCode((await newCode(kind)).code);
    }
    const { devices } = await list();
    expect(devices.map(({ kind, label }) => [kind, label])).toEqual([
      ['phone', 'Phone'],
      ['phone', 'Phone 2'],
      ['ipad', 'iPad'],
    ]);
  });

  it.each([{}, { kind: 'laptop' }, { kind: null }])('makes no code for %j', async (body) => {
    expect((await macWrite('POST', '/api/devices/code', body)).status).toBe(400);
    expect((await list()).codeExpiresAt).toBeNull();
  });

  it('says when the live code ends, and that it is gone once used or expired', async () => {
    const used = await newCode();
    expect(Date.parse(used.expiresAt) - now).toBe(PAIRING_CODE_LIFETIME_MS);
    expect((await list()).codeExpiresAt).toBe(used.expiresAt);
    await typeCode(used.code);
    expect((await list()).codeExpiresAt).toBeNull();

    await newCode();
    now += PAIRING_CODE_LIFETIME_MS;
    expect((await list()).codeExpiresAt).toBeNull();
  });

  it('answers 404 when the device is not paired', async () => {
    for (const path of ['/api/devices/nobody', '/api/devices/', '/api/devices/code']) {
      expect((await macWrite('DELETE', path)).status).toBe(404);
    }
  });
});

describe('a refusal that leaves the body unread', () => {
  // The browser sends a body with every write and reuses the connection for the next one.
  it.each([
    ['PATCH', '/api/actions/profile.log_bodyweight', 405],
    ['POST', '/api/no-such-route', 404],
    ['DELETE', '/api/devices/nobody', 404],
  ])('does not break the next request after %s %s', async (method, path, status) => {
    const origin = `http://127.0.0.1:${mac.port}`;
    for (let i = 0; i < 3; i += 1) {
      const reply = await fetch(`${origin}${path}`, {
        method,
        headers: {
          origin,
          'content-type': 'application/json',
          [WRITE_TOKEN_HEADER]: mac.writeToken,
        },
        body: JSON.stringify({ actionId: 'act-1' }),
      });
      await reply.text();
      expect(reply.status).toBe(status);
    }
  });
});

describe('the address', () => {
  it('is the app address and holds no code', async () => {
    const { code } = await newCode();
    const reply = await list();
    expect(reply.address).toBe(`https://${HOST}/app`);
    expect(JSON.stringify(reply)).not.toContain(code);
  });

  it('serves the pairing page to a phone that opens it', async () => {
    const { pathname } = new URL((await list()).address as string);
    expect((await fromPhone(pathname)).body).toContain('Add to Home Screen');
  });
});

describe('with remote access off', () => {
  it.each([
    [undefined, 'not_configured'],
    [`https://${HOST}`, 'invalid_host'],
  ])('for VMCP_REMOTE_HOST=%s, gives the reason, no address and no code', async (host, reason) => {
    vi.spyOn(log, 'error').mockImplementation(() => undefined);
    await typeCode((await newCode()).code);
    await stop();
    await start(host);

    const reply = await list();
    expect(reply.remoteAccess).toEqual({ listening: false, reason });
    expect(reply.address).toBeNull();
    const refused = await macWrite('POST', '/api/devices/code', { kind: 'phone' });
    expect([refused.status, refused.body]).toEqual([
      409,
      expect.stringContaining('remote_access_off'),
    ]);
    // A lost phone can still be revoked.
    expect((await macWrite('DELETE', `/api/devices/${reply.devices[0].id}`)).status).toBe(200);
    expect((await list()).devices).toEqual([]);
  });
});

describe('the guard on the Mac routes', () => {
  it.each([
    ['no token', { [WRITE_TOKEN_HEADER]: '' }, 403],
    ['another page', { origin: 'https://evil.example' }, 403],
    ['a form body', { 'content-type': 'text/plain' }, 415],
    ['a rebound host', { host: 'rebound.example' }, 403],
    ['a proxy', { 'x-forwarded-for': '100.64.0.1' }, 403],
  ])('refuses a write with %s', async (_name, headers, status) => {
    await typeCode((await newCode()).code);
    const [{ id }] = (await list()).devices;
    const made = await macWrite('POST', '/api/devices/code', { kind: 'phone' }, headers);
    const revoked = await macWrite('DELETE', `/api/devices/${id}`, undefined, headers);
    expect([made.status, revoked.status]).toEqual([status, status]);
    expect(await list()).toMatchObject({ codeExpiresAt: null, devices: [{ id }] });
  });

  it('does not list devices to a proxied request', async () => {
    const reply = await send('/api/devices', { port: mac.port, headers: SERVED });
    expect(reply.status).toBe(403);
  });
});

describe('a paired phone', () => {
  it('has none of these routes', async () => {
    const cookie = await typeCode((await newCode()).code);
    const { token } = JSON.parse((await fromPhone('/api/bootstrap', cookie)).body) as {
      token: string;
    };
    const [{ id }] = (await list()).devices;
    const headers = {
      ...SERVED,
      cookie,
      origin: `https://${HOST}`,
      'content-type': 'application/json',
      [WRITE_TOKEN_HEADER]: token,
    };
    const port = remote.status.port as number;
    for (const [method, path] of [
      ['GET', '/api/devices'],
      ['POST', '/api/devices/code'],
      ['DELETE', `/api/devices/${id}`],
    ]) {
      const body = method === 'POST' ? { kind: 'phone' } : undefined;
      const reply = await send(path, { port, method, headers, body });
      expect([method, reply.status]).toEqual([method, 404]);
    }
    expect((await list()).devices).toHaveLength(1);
  });
});

it('never logs the code', async () => {
  const lines: unknown[] = [];
  for (const level of ['debug', 'info', 'warn', 'error'] as const) {
    vi.spyOn(log, level).mockImplementation((...args: unknown[]) => void lines.push(args));
  }
  const { code } = await newCode();
  await typeCode(code);
  expect(JSON.stringify(lines)).not.toContain(code);
});
