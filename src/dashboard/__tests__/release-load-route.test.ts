// `POST /api/control/release-load` (VW-848) over real HTTP, on the local port and on the
// paired-device port. Synthetic units, host names and logins.
//
// MUTATION CONTROL: `release-load-route.test.mutations.json`.

import { mkdtempSync, rmSync } from 'node:fs';
import { request as httpRequest, type ClientRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { captureActionHandlers } from '../../actions/capture-handlers.js';
import { loadConfig, type DashboardControlLevel } from '../../config.js';
import { log } from '../../logger.js';
import {
  addUnit,
  dropWhileLoaded,
  type Unit,
} from '../../control/__tests__/fixtures/release-units.js';
import { createDashboardControl } from '../../control/release-load.js';
import type { ChannelEvent } from '../../state/channel-publisher.js';
import { bootstrapState } from '../../state/bootstrap-state.js';
import type { ServerState } from '../../state/server-state.js';
import { SqliteSessionStore } from '../../store/sqlite-store.js';
import { startRemoteListener } from '../remote/listener.js';
import { PairedDevices, type DeviceKind } from '../remote/paired-devices.js';
import { PairingCodes } from '../remote/pairing-codes.js';
import {
  startDashboardServer,
  type DashboardServerHandle,
  type ListenerHandle,
} from '../server.js';
import { WRITE_TOKEN_HEADER } from '../write-guard.js';

const PATH = '/api/control/release-load';
const HOST = 'mac.example.ts.net';
const LOGIN = 'owner@example.com';
const RELEASED = { ok: true, sides: [{ slot: 'left', verdict: 'confirmed' }] };

let dir: string;
let state: ServerState;
let events: string[];
let devices: PairedDevices;
let loopback: DashboardServerHandle;
let remote: ListenerHandle;

async function start(level: DashboardControlLevel): Promise<void> {
  const env = { VOLTRA_ADAPTER: 'mock', VMCP_DB_PATH: ':memory:', VMCP_DASHBOARD_CONTROL: level };
  state = await bootstrapState(loadConfig(env));
  state.actionTools = captureActionHandlers(state);
  state.control = createDashboardControl(state.config, state);
  devices = new PairedDevices(join(dir, 'paired-devices.json'));
  loopback = await startDashboardServer({ port: 0, state });
  const codes = new PairingCodes();
  remote = await startRemoteListener({ host: HOST, port: 0, state, devices, codes });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'vmcp-release-'));
  events = [];
});

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all([loopback.close(), remote.close()]);
  await state.store.close();
  rmSync(dir, { recursive: true, force: true });
});

interface Reply {
  status: number;
  body: Record<string, unknown>;
}

interface Caller {
  port: number;
  headers: Record<string, string>;
}

/** Open the request and hand it over before its body ends. */
function open(
  { port, headers }: Caller,
  { path = PATH, method = 'POST' } = {},
): { req: ClientRequest; reply: Promise<Reply> } {
  const req = httpRequest({ host: '127.0.0.1', port, path, method, headers });
  const reply = new Promise<Reply>((resolve, reject) => {
    req.on('error', reject);
    req.on('response', (res) => {
      let text = '';
      res.on('data', (chunk: Buffer) => (text += chunk.toString('utf8')));
      res.on('end', () =>
        resolve({ status: res.statusCode ?? 0, body: JSON.parse(text) as Reply['body'] }),
      );
    });
  });
  return { req, reply };
}

function tap(caller: Caller, body: unknown = {}, target?: Parameters<typeof open>[1]) {
  const { req, reply } = open(caller, target);
  req.end(typeof body === 'string' ? body : JSON.stringify(body));
  return reply;
}

function laptop(overrides: Record<string, string> = {}): Caller {
  const headers = {
    origin: `http://127.0.0.1:${loopback.port}`,
    'content-type': 'application/json',
    [WRITE_TOKEN_HEADER]: loopback.writeToken,
    ...overrides,
  };
  return { port: loopback.port, headers };
}

async function pair(kind: DeviceKind): Promise<Caller & { id: string }> {
  const { device, credential } = devices.pair({ kind, label: `Test ${kind}`, login: LOGIN });
  const headers = {
    host: HOST,
    'x-forwarded-host': HOST,
    'x-forwarded-proto': 'https',
    'tailscale-user-login': LOGIN,
    cookie: `__Host-vmcp_device=${credential}`,
  };
  const reader = { port: remote.port, headers };
  const { body } = await tap(reader, '', { path: '/api/bootstrap', method: 'GET' });
  const writing = {
    origin: `https://${HOST}`,
    'content-type': 'application/json',
    [WRITE_TOKEN_HEADER]: String(body.token),
  };
  return { id: device.id, port: remote.port, headers: { ...headers, ...writing } };
}

/** The audit row is written after the answer, so a test waits for it. */
async function auditRows(count = 1) {
  return vi.waitFor(async () => {
    const rows = await state.store.listUiActions();
    expect(rows).toHaveLength(count);
    return rows;
  });
}

describe('with the level off', () => {
  beforeEach(async () => {
    await start('off');
    addUnit(state, 'left', events);
  });

  it('says so in the snapshot, so no page draws the button', async () => {
    const reply = await tap(laptop(), '', { path: '/api/snapshot', method: 'GET' });
    expect(reply.body.control).toBe('off');
  });

  it('refuses on the local port, and writes to no unit', async () => {
    const reply = await tap(laptop());
    expect([reply.status, reply.body.error]).toEqual([403, 'control_off']);
    expect(events).toEqual([]);
  });

  it.each(['phone', 'ipad'] as const)(
    'refuses a paired %s, and writes to no unit',
    async (kind) => {
      const reply = await tap(await pair(kind));
      expect([reply.status, reply.body.error]).toEqual([403, 'control_off']);
      expect(events).toEqual([]);
    },
  );
});

describe.each(['release', 'workout', 'load'] as const)('with the level at %s', (level) => {
  it('names the level in the snapshot, on both ports', async () => {
    await start(level);
    const read = { path: '/api/snapshot', method: 'GET' };
    const replies = [await tap(laptop(), '', read), await tap(await pair('phone'), '', read)];
    expect(replies.map(({ body }) => body.control)).toEqual([level, level]);
  });

  it.each([
    ['a loaded unit', { motorState: 'engaged' }, true],
    ['a unit that has not reported its load', { motorState: 'unknown' }, true],
    ['an unloaded unit', { motorState: 'unloaded' }, false],
    ['a unit that went offline unloaded', { connected: false, motorState: 'unknown' }, false],
  ] as const)('says in the snapshot whether %s may be loaded', async (_name, unit, expected) => {
    await start(level);
    addUnit(state, 'left', events, unit);
    const { body } = await tap(laptop(), '', { path: '/api/snapshot', method: 'GET' });
    expect(body.mayBeLoaded).toBe(expected);
  });

  it('counts one unit that went offline loaded, beside one that reads unloaded', async () => {
    await start(level);
    addUnit(state, 'left', events, { motorState: 'unloaded' });
    addUnit(state, 'right', events, { connected: false, motorState: 'unknown' });
    dropWhileLoaded(state, 'right');
    const { body } = await tap(laptop(), '', { path: '/api/snapshot', method: 'GET' });
    expect(body.mayBeLoaded).toBe(true);
  });

  it('releases from the local port and from a paired device', async () => {
    await start(level);
    addUnit(state, 'left', events);
    expect(await tap(laptop())).toEqual({ status: 200, body: RELEASED });
    expect(await tap(await pair('phone'))).toEqual({ status: 200, body: RELEASED });
    expect(events.filter((event) => event === 'write:left')).toHaveLength(2);
  });
});

describe('a release', () => {
  let left: Unit;

  beforeEach(async () => {
    await start('release');
    left = addUnit(state, 'left', events, { held: true });
  });

  it('is recorded only after the unit has answered', async () => {
    const claim = SqliteSessionStore.prototype.claimUiAction;
    vi.spyOn(SqliteSessionStore.prototype, 'claimUiAction').mockImplementation(function (
      this: SqliteSessionStore,
      input,
    ) {
      events.push('audit');
      return claim.call(this, input);
    });
    const reply = tap(laptop(), { actionId: 'tap-1' });
    await vi.waitFor(() => expect(events).toContain('write:left'));
    expect(events).toEqual(['write:left']);
    left.answer();

    expect((await reply).status).toBe(200);
    const [row] = await auditRows();
    expect(events).toEqual(['write:left', 'answer:left', 'audit']);
    expect(row).toMatchObject({
      actionId: 'tap-1',
      actionName: 'control.release_load',
      actor: 'user',
      surface: 'wall',
      resultStatus: 'ok',
      result: RELEASED,
    });
  });

  it('is answered as released when its audit row cannot be written', async () => {
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => undefined);
    vi.spyOn(SqliteSessionStore.prototype, 'claimUiAction').mockRejectedValue(
      new Error('synthetic store failure'),
    );
    left.answer();

    expect(await tap(laptop())).toEqual({ status: 200, body: RELEASED });
    await vi.waitFor(() =>
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('recording it failed'),
        expect.anything(),
      ),
    );
  });

  it('is answered while its audit row is still waiting', async () => {
    vi.spyOn(SqliteSessionStore.prototype, 'claimUiAction').mockReturnValue(
      new Promise(() => undefined),
    );
    left.answer();

    expect(await tap(laptop())).toEqual({ status: 200, body: RELEASED });
  });

  it('is recorded as an error when a unit did not confirm', async () => {
    vi.spyOn(log, 'warn').mockImplementation(() => undefined);
    left.answer('stays_silent');

    const body = { ok: false, sides: [{ slot: 'left', verdict: 'unconfirmed' }] };
    expect(await tap(laptop())).toEqual({ status: 200, body });
    expect((await auditRows())[0]).toMatchObject({
      resultStatus: 'error',
      resultCode: 'NOT_CONFIRMED',
    });
  });

  it('answers a silent unit by name within 2.5 s, and records that answer', async () => {
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => undefined);
    const body = { ok: false, sides: [{ slot: 'left', verdict: 'unconfirmed' }] };
    const sentAt = performance.now();

    expect(await tap(laptop())).toEqual({ status: 200, body });
    expect(performance.now() - sentAt).toBeLessThan(2500);
    left.answer();

    await vi.waitFor(() =>
      expect(warn).toHaveBeenLastCalledWith(expect.stringContaining('later read confirmed')),
    );
    expect(await auditRows()).toMatchObject([{ resultStatus: 'error', result: body }]);
  });

  it('runs again for a repeated id, with a row of its own', async () => {
    left.answer();
    await tap(laptop(), { actionId: 'tap-1' });
    await tap(laptop(), { actionId: 'tap-1' });

    expect(events.filter((event) => event === 'write:left')).toHaveLength(2);
    const ids = (await auditRows(2)).map((row) => row.actionId);
    expect(new Set(ids).size).toBe(2);
    expect(ids).toContain('tap-1');
  });
});

describe('what the coach hears about a release', () => {
  let heard: ChannelEvent[];

  beforeEach(async () => {
    await start('release');
    heard = [];
    const publish = (event: ChannelEvent): void => {
      heard.push(event);
      events.push('event');
    };
    state.channels = { publish, forSlot: () => state.channels };
    vi.spyOn(log, 'warn').mockImplementation(() => undefined);
  });

  const summaries = () =>
    heard.map(({ content }) => (JSON.parse(content) as { summary: string }).summary);
  const heardOnce = () => vi.waitFor(() => expect(heard).toHaveLength(1));

  it('is one event, sent after the writes and the answers', async () => {
    const left = addUnit(state, 'left', events, { held: true });
    const reply = tap(await pair('phone'));
    await vi.waitFor(() => expect(events).toContain('write:left'));
    expect(events).toEqual(['write:left']);
    left.answer();

    expect((await reply).body).toEqual(RELEASED);
    await heardOnce();
    expect(events).toEqual(['write:left', 'answer:left', 'event']);
    expect(heard[0]!.meta).toEqual({
      source: 'voltras',
      event_type: 'ui_action',
      action: 'control.release_load',
      surface: 'phone',
      confirmed: 'true',
    });
    expect(summaries()).toEqual(['Load released on every unit from the phone']);
  });

  it.each(['stays_silent', 'fails'] as const)(
    'says not confirmed, and on which unit, when one of two %s',
    async (answer) => {
      addUnit(state, 'left', events);
      addUnit(state, 'right', events, { held: true }).answer(answer);
      await tap(laptop());

      await heardOnce();
      expect(heard[0]!.meta.confirmed).toBe('false');
      expect(summaries()).toEqual([
        'Not confirmed: "release load" was tapped from the dashboard, and it may have changed ' +
          'something. No confirmation from: right. Read the current state before you do anything.',
      ]);
    },
  );

  it('says not confirmed for a unit that confirms only after the deadline', async () => {
    const left = addUnit(state, 'left', events, { held: true });
    expect((await tap(laptop())).body.ok).toBe(false);
    left.answer();

    await heardOnce();
    expect(heard[0]!.meta.confirmed).toBe('false');
    expect(summaries()[0]).toContain('No confirmation from: left.');
  });

  it('adds nothing for a repeated id, unless that release was not confirmed', async () => {
    addUnit(state, 'left', events);
    await tap(laptop(), { actionId: 'tap-1' });
    await tap(laptop(), { actionId: 'tap-1' });
    await auditRows(2);
    expect(heard).toHaveLength(1);

    Object.assign(state.slots.get('left')!.client, { isConnected: false });
    dropWhileLoaded(state, 'left');
    await tap(laptop(), { actionId: 'tap-1' });
    await vi.waitFor(() => expect(heard).toHaveLength(2));
    expect(heard[1]!.meta.confirmed).toBe('false');
  });

  it('is nothing for a refused body', async () => {
    addUnit(state, 'left', events);
    expect((await tap(laptop(), { weightLbs: 20 })).status).toBe(400);
    expect(events).toEqual([]);
  });

  it('may fail without changing the answer or the audit row', async () => {
    addUnit(state, 'left', events);
    state.channels.publish = () => {
      throw new Error('synthetic publish failure');
    };
    expect(await tap(laptop())).toEqual({ status: 200, body: RELEASED });
    expect((await auditRows())[0]).toMatchObject({ resultStatus: 'ok', result: RELEASED });
    await vi.waitFor(() =>
      expect(log.warn).toHaveBeenCalledWith(
        expect.stringContaining('ui_action event failed'),
        expect.anything(),
      ),
    );
  });
});

describe('the body', () => {
  beforeEach(async () => {
    await start('release');
    addUnit(state, 'left', events);
  });

  it.each([
    ['empty', ''],
    ['not JSON', '{"actionId":'],
    ['not an object', '[1]'],
    ['far too large', JSON.stringify({ actionId: 'x'.repeat(200_000) })],
    ['carrying an unusable action id', '{"actionId":7}'],
  ])('does not hold back a release when it is %s', async (_name, body) => {
    expect(await tap(laptop(), body)).toEqual({ status: 200, body: RELEASED });
  });

  it('does not hold back a release when it never finishes arriving', async () => {
    const { req, reply } = open(laptop({ 'content-length': '500' }));
    req.write('{"actionId":"tap-1"');
    expect(await reply).toEqual({ status: 200, body: RELEASED });
    req.destroy();
  });

  it('refuses a field it does not know, and writes to no unit', async () => {
    for (const field of ['slots', 'deviceId', 'surface', 'weightLbs']) {
      const reply = await tap(laptop(), { actionId: 'tap-1', [field]: 'left' });
      expect([field, reply.status, reply.body.error]).toEqual([field, 400, 'invalid_input']);
    }
    expect(events).toEqual([]);
  });
});

describe('who may send it', () => {
  beforeEach(async () => {
    await start('release');
    addUnit(state, 'left', events);
  });

  it.each([
    ['no token', { [WRITE_TOKEN_HEADER]: '' }, 403, 'token_required'],
    ['another origin', { origin: 'http://evil.example' }, 403, 'foreign_origin'],
    ['a form content type', { 'content-type': 'text/plain' }, 415, 'unsupported_media_type'],
  ])('refuses the local port with %s', async (_name, headers, status, error) => {
    const reply = await tap(laptop(headers));
    expect([reply.status, reply.body.error]).toEqual([status, error]);
    expect(events).toEqual([]);
  });

  it('refuses a device whose pairing was revoked', async () => {
    const phone = await pair('phone');
    devices.revoke(phone.id);
    expect((await tap(phone)).status).toBe(401);
    expect(events).toEqual([]);
  });

  it.each([
    ['phone', 'phone'],
    ['ipad', 'wall'],
  ] as const)('records a paired %s from its pairing', async (kind, surface) => {
    const device = await pair(kind);
    await tap(device, { actionId: 'tap-1' });
    expect((await auditRows())[0]).toMatchObject({ surface, deviceId: device.id, actor: 'user' });
  });

  it.each(['device.unload', 'bilateral.unload', 'control.release_load'])(
    'does not open %s as an action',
    async (name) => {
      const target = { path: `/api/actions/${name}` };
      for (const caller of [laptop(), await pair('phone')]) {
        const reply = await tap(caller, { actionId: 'tap-1', input: {} }, target);
        expect(reply.status).toBe(403);
      }
      expect(events).toEqual([]);
    },
  );

  it('works while another client holds the lease, and during a loan', async () => {
    state.lease.tryAcquire('client-a');
    expect((await tap(await pair('phone'))).body).toEqual(RELEASED);
    let end = (): void => undefined;
    const loan = state.lease.borrow(() => new Promise<void>((resolve) => (end = resolve)));
    expect(state.lease.isLent()).toBe(true);
    expect((await tap(await pair('ipad'))).body).toEqual(RELEASED);
    end();
    await loan;
  });
});
