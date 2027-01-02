// The remote listener against real HTTP on loopback (VW-854), beside the loopback one on
// the same state. The walks are built from the paths the dashboard's sources match, so a new
// route is covered without editing this.
//
// Mock adapter, synthetic host names and logins.
//
// MUTATIONS (listener.test.mutations.json).

import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRep } from '@voltras/workout-analytics';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { captureActionHandlers } from '../../../actions/capture-handlers.js';
import { ACTION_ALLOWLIST, DEVICE_NAMESPACES, toolNamespace } from '../../../actions/allowlist.js';
import { loadConfig } from '../../../config.js';
import { log } from '../../../logger.js';
import { bootstrapState } from '../../../state/bootstrap-state.js';
import type { ServerState } from '../../../state/server-state.js';
import { TOOL_ACCESS } from '../../../tool-registry.js';
import {
  startDashboardServer,
  type DashboardServerHandle,
  type ListenerHandle,
} from '../../server.js';
import { WRITE_TOKEN_HEADER } from '../../write-guard.js';
import { PAIR_PAGE_PATHS, PUBLIC_ASSETS } from '../gate.js';
import { PAIRING_RECHECK_MS, startRemoteAccess, startRemoteListener } from '../listener.js';
import { PairedDevices, type DeviceKind } from '../paired-devices.js';
import { PAIRING_LIFETIME_MS } from '../pairing-lifetime.js';
import { PairingCodes } from '../pairing-codes.js';

const HOST = 'mac.example.ts.net';
const LOGIN = 'owner@example.com';
const RECHECK_MS = 25;

const DASHBOARD_DIR = fileURLToPath(new URL('../../', import.meta.url));
const ROUTING_SOURCE = readdirSync(DASHBOARD_DIR)
  .filter((name) => name.endsWith('.ts'))
  .map((name) => readFileSync(join(DASHBOARD_DIR, name), 'utf8'))
  .join('\n');

/** Every path the dashboard matches: exact literals, and patterns with `x` for each id. */
const DECLARED_PATHS = [
  ...new Set([
    ...[...ROUTING_SOURCE.matchAll(/pathname === '(\/[^']*)'/g)].map((match) => match[1]),
    ...[...ROUTING_SOURCE.matchAll(/\/\^(\S+)\$\/\.exec\(pathname\)/g)].map((match) =>
      match[1].replaceAll('\\/', '/').replaceAll('([^/]+)', 'x'),
    ),
  ]),
];
const API_PATHS = DECLARED_PATHS.filter((path) => path.startsWith('/api/'));

/** Paths no declared match names, or that match a constant or a prefix. */
const OTHER_READS = ['/app/', '/app/assets/x.js', '/app/icons/', '/app/icons/other.png'];
const PRIVATE_READS = [...API_PATHS, ...OTHER_READS, '/api/no-such-route'];

const savedEnv = { ...process.env };
let state: ServerState;
let dir: string;
let now: number;
let devices: PairedDevices;
let codes: PairingCodes;
let loopback: DashboardServerHandle;
let remote: ListenerHandle;

beforeAll(async () => {
  Object.assign(process.env, { VOLTRA_ADAPTER: 'mock', VMCP_DB_PATH: ':memory:' });
  state = await bootstrapState(loadConfig());
  state.actionTools = captureActionHandlers(state);
});

afterAll(async () => {
  await state.store.close();
  process.env = { ...savedEnv };
});

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'vmcp-remote-'));
  now = Date.now();
  devices = new PairedDevices(join(dir, 'paired-devices.json'), () => now);
  codes = new PairingCodes(() => now);
  loopback = await startDashboardServer({ port: 0, state });
  remote = await startRemoteListener({
    host: HOST,
    port: 0,
    state,
    devices,
    codes,
    recheckMs: RECHECK_MS,
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all([loopback.close(), remote.close()]);
  rmSync(dir, { recursive: true, force: true });
});

interface Reply {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

type Headers = Record<string, string | undefined>;

interface Sent {
  method?: string;
  headers?: Headers;
  body?: unknown;
  port?: number;
}

/** The headers Serve puts on a request from the owner's own tailnet login. */
const SERVED: Headers = {
  host: HOST,
  'x-forwarded-host': HOST,
  'x-forwarded-proto': 'https',
  'x-forwarded-for': '100.64.0.1',
  'tailscale-user-login': LOGIN,
};

/** Resolves at the end of the body, or on the first bytes of a stream, which never ends. */
function send(path: string, { method = 'GET', headers = {}, body, port }: Sent = {}) {
  const defined = Object.entries({ ...SERVED, ...headers }).filter(([, v]) => v !== undefined);
  return new Promise<Reply>((resolve, reject) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port: port ?? remote.port,
        path,
        method,
        headers: Object.fromEntries(defined) as Record<string, string>,
      },
      (res) => {
        let text = '';
        const reply = (): void =>
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: text });
        res.on('data', (chunk: Buffer) => {
          text += chunk.toString('utf8');
          if (res.headers['content-type']?.startsWith('text/event-stream') !== true) return;
          reply();
          res.destroy();
        });
        res.on('end', reply);
      },
    );
    req.on('error', reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

const errorOf = (reply: Reply): unknown => (JSON.parse(reply.body) as { error?: string }).error;

const ORIGIN: Headers = { origin: `https://${HOST}`, 'content-type': 'application/json' };

const postCode = (code: unknown, headers: Headers = {}): Promise<Reply> =>
  send('/api/pair', { method: 'POST', headers: { ...ORIGIN, ...headers }, body: { code } });

interface Paired {
  id: string;
  cookie: string;
}

function pairDirectly(kind: DeviceKind = 'phone'): Paired {
  const { device, credential } = devices.pair({ kind, label: `Test ${kind}`, login: LOGIN });
  return { id: device.id, cookie: `__Host-vmcp_device=${credential}` };
}

async function writeHeaders({ cookie }: Paired): Promise<Headers> {
  const { token } = JSON.parse((await send('/api/bootstrap', { headers: { cookie } })).body) as {
    token: string;
  };
  return { ...ORIGIN, cookie, [WRITE_TOKEN_HEADER]: token };
}

async function seedEndedSession(id: string): Promise<string> {
  await state.store.putSession({
    kind: 'training',
    id,
    startedAt: '2026-09-18T12:00:00.000Z',
    endedAt: '2026-09-18T13:00:00.000Z',
  });
  return id;
}

describe('an unpaired device', () => {
  it('has walks that cover every kind of route', () => {
    expect(API_PATHS).toEqual(
      expect.arrayContaining([
        '/api/actions/x',
        '/api/control/release-load',
        '/api/plan/programs',
        '/api/plan/programs/x/workouts',
        '/api/plan/templates/x/exercises',
        '/api/plan/templates/x/reorder',
        '/api/plan/exercises/x',
        '/api/plan/load-basis',
        '/api/rest/extend',
        '/api/rest/skip',
        '/api/session-summary/x',
      ]),
    );
    expect(API_PATHS.every((path) => /^[\w/-]+$/.test(path))).toBe(true);
    // A matcher spelled some other way would escape the walks.
    const matchers = ROUTING_SOURCE.match(/\.exec\(pathname\)|pathname === '/g) ?? [];
    const read = ROUTING_SOURCE.match(/\$\/\.exec\(pathname\)|pathname === '\//g) ?? [];
    expect(read).toHaveLength(matchers.length);
    expect(PRIVATE_READS).toEqual(
      expect.arrayContaining(['/api/stream', '/api/bootstrap', '/app/assets/x.js']),
    );
    expect(PRIVATE_READS.length).toBeGreaterThan(20);
  });

  it.each(API_PATHS)('cannot write to %s', async (path) => {
    const headers = { ...ORIGIN, [WRITE_TOKEN_HEADER]: loopback.writeToken };
    for (const method of ['POST', 'PATCH', 'DELETE']) {
      const reply = await send(path, { method, headers });
      expect([method, reply.status]).toEqual([method, 401]);
    }
  });

  it.each(PRIVATE_READS)('gets 401 on %s', async (path) => {
    const reply = await send(path);
    expect(reply.status).toBe(401);
    expect(errorOf(reply)).toBe('not_paired');
  });

  it('gets exactly this public list', () => {
    expect([...PUBLIC_ASSETS]).toEqual([
      '/app/manifest.webmanifest',
      '/app/icons/icon-192.png',
      '/app/icons/icon-512.png',
      '/app/icons/icon-maskable-512.png',
      '/app/icons/apple-touch-icon.png',
    ]);
    expect([...PAIR_PAGE_PATHS]).toEqual(['/', '/app']);
  });

  // The files come from the built bundle, which a test run may not have.
  it.each([...PUBLIC_ASSETS])('is not asked to pair for %s', async (path) => {
    expect([200, 404]).toContain((await send(path)).status);
  });

  it.each(['/app/icons/../assets/x.js', '/app/icons/%2e%2e/assets/x.js', '//x/api/snapshot'])(
    'cannot reach a private path spelled %s',
    async (path) => {
      expect((await send(path)).status).toBe(401);
    },
  );

  it.each([...PAIR_PAGE_PATHS])('sees the pairing page and no token at %s', async (path) => {
    const reply = await send(path);
    expect(reply.status).toBe(200);
    expect(reply.body).toContain('Pairing code');
    expect(reply.body).not.toContain('/app/assets/');
    for (const body of [reply.body, (await send('/api/bootstrap')).body]) {
      expect(body).not.toContain(loopback.writeToken);
      expect(body).not.toContain('vmcp-write-token');
      expect(body).not.toMatch(/[0-9a-f]{64}/);
    }
  });

  it('cannot write', async () => {
    const headers = { ...ORIGIN, [WRITE_TOKEN_HEADER]: loopback.writeToken };
    const path = '/api/actions/profile.log_bodyweight';
    expect((await send(path, { method: 'POST', headers, body: {} })).status).toBe(401);
  });

  it('cannot save a session check-in, and nothing is stored', async () => {
    const sessionId = await seedEndedSession('checkin-unpaired');
    const reply = await send('/api/actions/session.checkin', {
      method: 'POST',
      headers: { ...ORIGIN, [WRITE_TOKEN_HEADER]: loopback.writeToken },
      body: { input: { sessionId, answers: [{ code: 'felt', value: 'Fine.' }] } },
    });
    expect([reply.status, errorOf(reply)]).toEqual([401, 'not_paired']);
    expect(await state.store.getSelfReportsForSession(sessionId)).toEqual([]);
  });

  it.each(['no-dot', 'x.y', '', '.'])('is not let in by the cookie "%s"', async (value) => {
    const cookie = `__Host-vmcp_device=${value}`;
    expect((await send('/api/snapshot', { headers: { cookie } })).status).toBe(401);
  });
});

describe('pairing', () => {
  it('turns the code into a cookie that opens the dashboard', async () => {
    const { code } = codes.issue({ kind: 'ipad', label: 'Gym iPad' });
    const reply = await postCode(code);
    expect(reply.status).toBe(200);
    const [cookie, ...attributes] = (reply.headers['set-cookie']?.[0] ?? '').split('; ');
    expect(cookie).toMatch(/^__Host-vmcp_device=[0-9a-f-]{36}\.[\w-]{43}$/);
    expect(attributes).toEqual([
      'Secure',
      'HttpOnly',
      'SameSite=Lax',
      'Path=/',
      `Max-Age=${90 * 24 * 60 * 60}`,
    ]);
    expect(reply.body).not.toContain(cookie.split('.')[1]);
    expect(devices.list()).toMatchObject([{ kind: 'ipad', label: 'Gym iPad' }]);
    expect((await send('/api/snapshot', { headers: { cookie } })).status).toBe(200);
    expect((await send('/', { headers: { cookie } })).status).toBe(302);
  });

  it('gives a wrong, used, expired, missing and unreadable code one answer', async () => {
    const none = await postCode('ABCDEFGH');
    const { code } = codes.issue({ kind: 'phone', label: 'Phone' });
    const wrong = await postCode('ABCDEFGH');
    const absent = await postCode(undefined);
    const big = await postCode('A'.repeat(1000));
    expect((await postCode(code)).status).toBe(200);
    const used = await postCode(code);
    const late = codes.issue({ kind: 'phone', label: 'Phone' });
    now += 5 * 60 * 1000;
    const expired = await postCode(late.code);
    for (const reply of [none, wrong, absent, big, used, expired]) {
      expect([reply.status, reply.body]).toEqual([403, none.body]);
      expect(errorOf(reply)).toBe('pairing_refused');
      expect(reply.headers['set-cookie']).toBeUndefined();
    }
  });

  it('refuses the right code after five wrong tries', async () => {
    const { code } = codes.issue({ kind: 'phone', label: 'Phone' });
    for (let i = 0; i < 5; i += 1) await postCode('ABCDEFGH');
    expect((await postCode(code)).status).toBe(403);
    expect(devices.list()).toEqual([]);
  });

  it('lets one of two simultaneous posts of the code succeed', async () => {
    const { code } = codes.issue({ kind: 'phone', label: 'Phone' });
    const replies = await Promise.all([postCode(code), postCode(code)]);
    expect(replies.map((reply) => reply.status).sort()).toEqual([200, 403]);
    expect(devices.list()).toHaveLength(1);
  });

  it.each([
    ['a foreign Origin', { origin: 'https://evil.example' }, 403],
    ['no Origin', { origin: undefined }, 403],
    ['a form body', { 'content-type': 'text/plain' }, 415],
  ])('does not spend a try on a post with %s', async (_name, headers, status) => {
    const { code } = codes.issue({ kind: 'phone', label: 'Phone' });
    for (let i = 0; i < 6; i += 1) {
      expect((await postCode('ABCDEFGH', headers)).status).toBe(status);
    }
    expect((await postCode(code)).status).toBe(200);
  });

  it('never logs the code or the credential', async () => {
    const lines: unknown[] = [];
    for (const level of ['debug', 'info', 'warn', 'error'] as const) {
      vi.spyOn(log, level).mockImplementation((...args: unknown[]) => void lines.push(args));
    }
    const { code } = codes.issue({ kind: 'phone', label: 'Phone' });
    const cookie = (await postCode(code)).headers['set-cookie']?.[0] ?? '';
    const secret = cookie.split(';')[0].split('.')[1];
    expect(secret).toHaveLength(43);
    expect(JSON.stringify(lines)).not.toContain(code);
    expect(JSON.stringify(lines)).not.toContain(secret);
  });
});

describe('a request the proxy did not vouch for, with a valid cookie', () => {
  const cases: [string, Headers, number, string][] = [
    ['the Funnel header', { 'tailscale-funnel-request': '?1' }, 403, 'funnel_request'],
    ['an empty Funnel header', { 'tailscale-funnel-request': '' }, 403, 'funnel_request'],
    ['a foreign Host', { host: 'rebound.example' }, 403, 'foreign_host'],
    ['a loopback Host', { host: '127.0.0.1:7724' }, 403, 'foreign_host'],
    ['a foreign forwarded host', { 'x-forwarded-host': 'x.example' }, 403, 'foreign_host'],
    ['no forwarded host', { 'x-forwarded-host': undefined }, 403, 'foreign_host'],
    ['plain http', { 'x-forwarded-proto': 'http' }, 403, 'https_required'],
    ['no forwarded protocol', { 'x-forwarded-proto': undefined }, 403, 'https_required'],
    ['no tailnet login', { 'tailscale-user-login': undefined }, 403, 'login_required'],
    ['another login', { 'tailscale-user-login': 'guest@example.com' }, 401, 'not_paired'],
  ];

  it.each(cases)('is refused with %s', async (_name, headers, status, error) => {
    const { cookie } = pairDirectly();
    for (const path of ['/api/snapshot', '/api/stream', '/api/bootstrap']) {
      const reply = await send(path, { headers: { cookie, ...headers } });
      expect([reply.status, errorOf(reply)]).toEqual([status, error]);
    }
  });

  it.each(cases.slice(0, -1))('gets no pairing page with %s', async (_name, headers) => {
    expect((await send('/app', { headers })).status).toBe(403);
  });

  it('is logged by check, once, without the received name', async () => {
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => undefined);
    await send('/app', { headers: { host: 'rebound.example' } });
    await send('/app', { headers: { host: 'rebound.example' } });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('foreign_host');
    expect(String(warn.mock.calls[0][0])).not.toContain('rebound');
  });

  it('is refused when the cookie is sent twice', async () => {
    const { cookie } = pairDirectly();
    const headers = { cookie: `__Host-vmcp_device=planted; ${cookie}` };
    expect((await send('/api/snapshot', { headers })).status).toBe(401);
  });
});

describe('a paired device', () => {
  const PLAN_WRITES = [
    ['POST', '/api/plan/programs'],
    ['POST', '/api/plan/programs/p/workouts'],
    ['POST', '/api/plan/templates/t/exercises'],
    ['POST', '/api/plan/templates/t/reorder'],
    ['PATCH', '/api/plan/exercises/e'],
    ['DELETE', '/api/plan/exercises/e'],
    ['POST', '/api/plan/load-basis'],
  ] as const;
  const EFFORT = ['set.report_effort', 'set.clear_effort'];
  const SELF_REPORTS = ['profile.log_bodyweight', 'profile.log_weekly_checkin', 'session.checkin'];
  const post = (path: string, headers: Headers, body: unknown = {}): Promise<Reply> =>
    send(path, { method: 'POST', headers, body });

  it.each(PRIVATE_READS)('is not asked to pair for %s', async (path) => {
    const { cookie } = pairDirectly();
    expect([401, 403]).not.toContain((await send(path, { headers: { cookie } })).status);
  });

  it('gets its own write token, never the loopback one', async () => {
    const token = async (paired: Paired) => (await writeHeaders(paired))[WRITE_TOKEN_HEADER];
    const [phone, ipad] = [pairDirectly('phone'), pairDirectly('ipad')];
    const tokens = [await token(phone), await token(ipad), loopback.writeToken];
    expect(tokens.every((value) => /^[0-9a-f]{64}$/.test(value ?? ''))).toBe(true);
    expect(new Set(tokens).size).toBe(3);
    expect(await token(phone)).toBe(tokens[0]);
  });

  it('logs bodyweight as itself, whatever the body claims', async () => {
    for (const [kind, surface] of [
      ['phone', 'phone'],
      ['ipad', 'wall'],
    ] as const) {
      const paired = pairDirectly(kind);
      const reply = await post('/api/actions/profile.log_bodyweight', await writeHeaders(paired), {
        actionId: `weigh-${kind}`,
        surface: 'telegram',
        deviceId: 'someone-else',
        input: { bodyweightLbs: 180 },
      });
      expect(reply.status).toBe(200);
      const row = (await state.store.listUiActions()).find((r) => r.actionId === `weigh-${kind}`);
      expect(row).toMatchObject({ surface, deviceId: paired.id, actor: 'user' });
    }
  });

  it('can write to the rest routes and nothing else without a named action', async () => {
    const headers = await writeHeaders(pairDirectly());
    const open: string[] = [];
    for (const path of API_PATHS) {
      for (const method of ['POST', 'PATCH', 'DELETE']) {
        const reply = await send(path, { method, headers });
        // This server has no control level, so the control route is closed too (VW-848).
        const refusals = ['device_not_allowed', 'control_off'];
        const closed = reply.status === 404 || refusals.includes(String(errorOf(reply)));
        if (!closed) open.push(`${method} ${path}`);
      }
    }
    expect(open.sort()).toEqual(['POST /api/rest/extend', 'POST /api/rest/skip']);
  });

  it.each(['extend', 'skip'])(
    'taps %s on a rest as itself, whatever the body claims',
    async (tap) => {
      const { live } = state.slots.get('primary')!;
      const at = '2026-09-18T12:00:00.000Z';
      const set = { setId: 'set-1', sessionId: 'sess-1', startedAt: at, endedAt: at };
      vi.spyOn(live, 'snapshotSession').mockReturnValue({
        sessionId: 'sess-1',
        startedAt: at,
        setIds: [],
        status: 'active',
      });
      vi.spyOn(live, 'snapshotCompletedSets').mockReturnValue([
        { set: { ...set, status: 'ended', reps: [createRep(1)] }, device: { connected: true } },
      ]);
      const paired = pairDirectly();
      const actionId = `rest-${tap}`;
      const reply = await post(`/api/rest/${tap}`, await writeHeaders(paired), {
        actionId,
        restId: 'set-1',
        surface: 'wall',
        deviceId: 'someone-else',
      });
      expect(reply.status).toBe(200);
      const row = (await state.store.listUiActions()).find((r) => r.actionId === actionId);
      expect(row).toMatchObject({
        actionName: `rest.${tap}`,
        surface: 'phone',
        deviceId: paired.id,
        actor: 'user',
      });
    },
  );

  it.each([...SELF_REPORTS, ...EFFORT])('may send %s', async (name) => {
    const reply = await post(`/api/actions/${name}`, await writeHeaders(pairDirectly()));
    expect(errorOf(reply)).toBe('invalid_input');
  });

  it.each(['phone', 'ipad'] as const)(
    'saves a session check-in from a %s and reads it back on the summary',
    async (kind) => {
      const sessionId = await seedEndedSession(`checkin-${kind}`);
      const paired = pairDirectly(kind);
      const reply = await post('/api/actions/session.checkin', await writeHeaders(paired), {
        actionId: `checkin-${kind}`,
        input: { sessionId, answers: [{ code: 'felt', value: 'Steady all the way through.' }] },
      });
      expect(reply.status).toBe(200);
      const summary = await send(`/api/session-summary/${sessionId}`, {
        headers: { cookie: paired.cookie },
      });
      expect(JSON.parse(summary.body)).toMatchObject({
        checkin: { answers: { felt: 'Steady all the way through.' } },
      });
    },
  );

  it.each(['phone', 'ipad'] as const)('may call no device tool from a %s', async (kind) => {
    const headers = await writeHeaders(pairDirectly(kind));
    const namespaces: readonly string[] = DEVICE_NAMESPACES;
    const tools = Object.keys(TOOL_ACCESS).filter((name) =>
      namespaces.includes(toolNamespace(name)),
    );
    expect(tools.length).toBeGreaterThan(10);
    const sendable = [...SELF_REPORTS, ...EFFORT];
    const refused = Object.keys(ACTION_ALLOWLIST).filter((name) => !sendable.includes(name));
    for (const name of [...tools, ...refused, 'device%2Eset_weight']) {
      const reply = await post(`/api/actions/${name}`, headers);
      expect([name, reply.status, errorOf(reply)]).toEqual([name, 403, 'device_not_allowed']);
    }
  });

  it('may change no plan', async () => {
    const own = {
      origin: `http://127.0.0.1:${loopback.port}`,
      'content-type': 'application/json',
      [WRITE_TOKEN_HEADER]: loopback.writeToken,
      ...Object.fromEntries(Object.keys(SERVED).map((name) => [name, undefined])),
    };
    const path = '/api/plan/programs';
    const made = await send(path, {
      method: 'POST',
      headers: own,
      port: loopback.port,
      body: { name: 'Synthetic plan' },
    });
    expect(made.status).toBe(201);
    const paired = pairDirectly();
    const tree = async () =>
      (await send('/api/plan-tree', { headers: { cookie: paired.cookie } })).body;
    const before = await tree();
    expect(before).toContain('Synthetic plan');

    const headers = await writeHeaders(paired);
    for (const [method, path] of PLAN_WRITES) {
      const body = method === 'DELETE' ? undefined : { name: 'Changed' };
      const reply = await send(path, { method, headers, body });
      expect([path, reply.status, errorOf(reply)]).toEqual([path, 403, 'device_not_allowed']);
    }
    expect(await tree()).toBe(before);
  });

  it('finds no route to pair or revoke another device', async () => {
    const paired = pairDirectly();
    const headers = await writeHeaders(paired);
    for (const path of ['/api/devices', '/api/devices/code', `/api/devices/${paired.id}`]) {
      for (const method of ['GET', 'POST', 'DELETE']) {
        const body = method === 'POST' ? { kind: 'phone' } : undefined;
        const reply = await send(path, { method, headers, body });
        expect([method, path, reply.status]).toEqual([method, path, 404]);
      }
    }
    expect(devices.list()).toHaveLength(1);
  });

  it.each([
    ['a foreign Origin', { origin: 'https://evil.example' }, 403, 'foreign_origin'],
    ['no Origin', { origin: undefined }, 403, 'foreign_origin'],
    ['an http Origin', { origin: `http://${HOST}` }, 403, 'foreign_origin'],
    ['another port', { origin: `https://${HOST}:8443` }, 403, 'foreign_origin'],
    ['a form body', { 'content-type': 'text/plain' }, 415, 'unsupported_media_type'],
    ['no token', { [WRITE_TOKEN_HEADER]: undefined }, 403, 'token_required'],
    ['an old token', { [WRITE_TOKEN_HEADER]: 'f'.repeat(64) }, 403, 'stale_token'],
  ])('cannot write with %s', async (_name, broken, status, error) => {
    const headers = { ...(await writeHeaders(pairDirectly())), ...broken };
    const reply = await post('/api/actions/profile.log_bodyweight', headers);
    expect([reply.status, errorOf(reply)]).toEqual([status, error]);
  });

  it('cannot write with the loopback token or another device token', async () => {
    const headers = await writeHeaders(pairDirectly());
    const other = (await writeHeaders(pairDirectly('ipad')))[WRITE_TOKEN_HEADER];
    for (const token of [loopback.writeToken, other]) {
      const reply = await post('/api/actions/profile.log_bodyweight', {
        ...headers,
        [WRITE_TOKEN_HEADER]: token,
      });
      expect(errorOf(reply)).toBe('stale_token');
    }
  });
});

describe('ending a pairing', () => {
  /** Opens the stream and resolves once it has sent something. */
  function openStream(cookie: string): Promise<{ closed: Promise<void> }> {
    return new Promise((resolve, reject) => {
      const headers = { ...SERVED, cookie } as Record<string, string>;
      const target = { host: '127.0.0.1', port: remote.port, path: '/api/stream', headers };
      const req = httpRequest(target, (res) => {
        const closed = new Promise<void>((done) => res.once('close', () => done()));
        res.on('error', () => undefined);
        res.once('data', () => resolve({ closed }));
      });
      req.on('error', reject);
      req.end();
    });
  }

  it.each([
    ['a revoke', (id: string) => void devices.revoke(id)],
    [
      'a revoke by another process',
      (id: string) => void new PairedDevices(join(dir, 'paired-devices.json')).revoke(id),
    ],
    ['an expiry', () => void (now += PAIRING_LIFETIME_MS)],
  ])('refuses the next request and closes the open stream after %s', async (_name, end) => {
    const { id, cookie } = pairDirectly();
    const { closed } = await openStream(cookie);
    end(id);
    expect((await send('/api/snapshot', { headers: { cookie } })).status).toBe(401);
    await closed;
  });

  it('leaves another device streaming', async () => {
    const [lost, kept] = [pairDirectly(), pairDirectly('ipad')];
    const streams = [await openStream(lost.cookie), await openStream(kept.cookie)];
    let keptClosed = false;
    void streams[1].closed.then(() => (keptClosed = true));
    devices.revoke(lost.id);
    await streams[0].closed;
    await new Promise((resolve) => setTimeout(resolve, RECHECK_MS * 4));
    expect(keptClosed).toBe(false);
  });

  it('is checked at least every five seconds in production', () => {
    expect(PAIRING_RECHECK_MS).toBeLessThanOrEqual(5000);
  });
});

describe('every remote response', () => {
  it.each(['/', '/app', '/api/snapshot', '/app/icons/icon-192.png', '/api/stream'])(
    'forbids framing on %s, paired or not',
    async (path) => {
      const { cookie } = pairDirectly();
      for (const headers of [{}, { cookie }, { host: 'rebound.example' }]) {
        const reply = await send(path, { headers });
        expect(reply.headers['x-frame-options']).toBe('DENY');
      }
    },
  );
});

describe('the loopback port beside it', () => {
  it('does not take a pairing cookie from a proxied request', async () => {
    const { cookie } = pairDirectly();
    const headers = { cookie, host: '127.0.0.1:7723' };
    const reply = await send('/api/snapshot', { headers, port: loopback.port });
    expect([reply.status, errorOf(reply)]).toEqual([403, 'proxied_request']);
  });
});

describe('startRemoteAccess', () => {
  const config = () => ({
    remoteHost: HOST as string | undefined,
    remotePort: 0 as number | null,
  });
  const start = (over: Partial<ReturnType<typeof config>> = {}, dashboardUp = true) =>
    startRemoteAccess({ ...config(), ...over }, state, dashboardUp, { devices, codes });

  it('listens on loopback when a host is configured', async () => {
    const access = await start();
    expect(access.status).toMatchObject({ listening: true, reason: null });
    const port = access.status.port as number;
    expect((await send('/api/snapshot', { port })).status).toBe(401);
    await access.close();
    await expect(send('/api/snapshot', { port })).rejects.toThrow();
  });

  it.each([
    ['no host is set', { remoteHost: undefined }, true, 'not_configured'],
    ['the dashboard is off', {}, false, 'dashboard_off'],
    ['the port is not a port', { remotePort: null }, true, 'invalid_port'],
    ['the host is a URL', { remoteHost: `https://${HOST}` }, true, 'invalid_host'],
    ['the host has a port', { remoteHost: `${HOST}:443` }, true, 'invalid_host'],
    ['the host is an address', { remoteHost: '127.0.0.1' }, true, 'invalid_host'],
    ['the host is one word', { remoteHost: 'localhost' }, true, 'invalid_host'],
  ])('stays off when %s', async (_name, over, dashboardUp, reason) => {
    const error = vi.spyOn(log, 'error').mockImplementation(() => undefined);
    const access = await start(over, dashboardUp);
    expect(access.status).toEqual({ listening: false, port: null, reason });
    expect(error).toHaveBeenCalledTimes(reason === 'not_configured' ? 0 : 1);
    await access.close();
  });

  it('stays off, and moves to no other port, when the port is taken', async () => {
    const error = vi.spyOn(log, 'error').mockImplementation(() => undefined);
    const access = await start({ remotePort: remote.port });
    expect(access.status).toEqual({ listening: false, port: null, reason: 'port_in_use' });
    expect(String(error.mock.calls[0][0])).toContain('already in use');
  });
});
