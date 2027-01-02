// The control command routes (VW-1143, slice C4) over real HTTP, on the local port and on the
// paired-device port. Test-only commands; synthetic host names and logins; no unit.
//
// MUTATION CONTROL: `control-command-route.test.mutations.json`.

import { mkdtempSync, rmSync } from 'node:fs';
import { request as httpRequest, type ClientRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { captureActionHandlers } from '../../actions/capture-handlers.js';
import { loadConfig, type DashboardControlLevel } from '../../config.js';
import { CONTROL_TOOLS } from '../../control/capture-device-handlers.js';
import { readFreshness } from '../../control/freshness.js';
import { createDashboardControl } from '../../control/release-load.js';
import {
  controlCommand,
  type CommandResult,
  type ControlCommand,
} from '../../control/run-command.js';
import { bootstrapState } from '../../state/bootstrap-state.js';
import type { ServerState } from '../../state/server-state.js';
import { startRemoteListener } from '../remote/listener.js';
import { PairedDevices, type DeviceKind } from '../remote/paired-devices.js';
import { PairingCodes } from '../remote/pairing-codes.js';
import {
  startDashboardServer,
  type DashboardServerHandle,
  type ListenerHandle,
} from '../server.js';
import { WRITE_TOKEN_HEADER } from '../write-guard.js';

const HOST = 'mac.example.ts.net';
const LOGIN = 'owner@example.com';
const START = '/api/control/start-workout';
const DONE: CommandResult = { outcome: 'ok', result: 'done' };

const run = vi.fn<() => Promise<CommandResult>>();
const testCommand = (
  name: ControlCommand['name'],
  path: ControlCommand['path'],
  level = 'workout',
) => controlCommand({ name, path, level: level as ControlCommand['level'], input: {}, run });
const TEST_COMMANDS = [
  testCommand('control.start_workout', START),
  testCommand('control.step_load', '/api/control/step-load', 'load'),
  testCommand('control.not_listed', '/api/control/not-listed'),
];

let dir: string;
let state: ServerState;
let devices: PairedDevices;
let loopback: DashboardServerHandle;
let remote: ListenerHandle;

async function start(level: DashboardControlLevel, commands = TEST_COMMANDS): Promise<void> {
  const env = { VOLTRA_ADAPTER: 'mock', VMCP_DB_PATH: ':memory:', VMCP_DASHBOARD_CONTROL: level };
  state = await bootstrapState(loadConfig(env));
  state.actionTools = captureActionHandlers(state);
  state.control = createDashboardControl(state.config, state, commands);
  devices = new PairedDevices(join(dir, 'paired-devices.json'));
  loopback = await startDashboardServer({ port: 0, state });
  const codes = new PairingCodes();
  remote = await startRemoteListener({ host: HOST, port: 0, state, devices, codes });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'vmcp-command-'));
  run.mockReset().mockResolvedValue(DONE);
});

afterEach(async () => {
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

function send(caller: Caller, method: string, path: string, body?: unknown) {
  const req: ClientRequest = httpRequest({ host: '127.0.0.1', method, path, ...caller });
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
  req.end(body === undefined ? undefined : JSON.stringify(body));
  return { req, reply };
}

const get = (caller: Caller, path: string) => send(caller, 'GET', path).reply;
const lookup = (caller: Caller, id = 'tap-1') => get(caller, `/api/control/${id}`);

function tap(caller: Caller, path = START, extra: object = {}) {
  const { bootId } = state.control!;
  const freshness = readFreshness(state.slots.values(), bootId, Date.now());
  return send(caller, 'POST', path, { actionId: 'tap-1', freshness, ...extra });
}

function laptop(): Caller {
  const origin = `http://127.0.0.1:${loopback.port}`;
  const headers = { origin, [WRITE_TOKEN_HEADER]: loopback.writeToken };
  return { port: loopback.port, headers: { ...headers, 'content-type': 'application/json' } };
}

async function pair(kind: DeviceKind): Promise<Caller & { id: string }> {
  const { device, credential } = devices.pair({ kind, label: `Test ${kind}`, login: LOGIN });
  const headers = {
    host: HOST,
    origin: `https://${HOST}`,
    'content-type': 'application/json',
    'x-forwarded-host': HOST,
    'x-forwarded-proto': 'https',
    'tailscale-user-login': LOGIN,
    cookie: `__Host-vmcp_device=${credential}`,
  };
  const { body } = await get({ port: remote.port, headers }, '/api/bootstrap');
  const token = { [WRITE_TOKEN_HEADER]: String(body.token) };
  return { id: device.id, port: remote.port, headers: { ...headers, ...token } };
}

describe('the level', () => {
  it.each([
    ['off', START],
    ['release', START],
    ['workout', '/api/control/step-load'],
  ] as const)('at %s refuses %s from every screen', async (level, path) => {
    await start(level);
    for (const caller of [laptop(), await pair('phone'), await pair('ipad')]) {
      const reply = await tap(caller, path).reply;
      expect([reply.status, reply.body.error]).toEqual([403, 'control_off']);
    }
    expect(run).not.toHaveBeenCalled();
  });

  it('at off has no command to look up', async () => {
    await start('off');
    expect((await lookup(laptop())).body).toEqual({ actionId: 'tap-1', outcome: 'unknown' });
  });

  it('opens each command from its own level up', async () => {
    await start('workout');
    expect(await tap(laptop()).reply).toMatchObject({ status: 200, body: DONE });
  });
});

describe('a command', () => {
  beforeEach(() => start('load'));

  it('finishes when the phone that sent it has gone, and the phone can ask for the result', async () => {
    let end: (result: CommandResult) => void = () => undefined;
    run.mockReturnValue(new Promise((resolve) => (end = resolve)));
    const phone = await pair('phone');
    const { req, reply } = tap(phone);
    const dropped = expect(reply).rejects.toThrow();
    await vi.waitFor(() => expect(run).toHaveBeenCalled());
    req.destroy();
    await dropped;
    expect((await lookup(phone)).body).toMatchObject({ outcome: 'running' });
    expect(state.lease.isLent()).toBe(true);

    end(DONE);
    const body = { actionId: 'tap-1', command: 'control.start_workout', ...DONE };
    await vi.waitFor(async () => expect(await lookup(phone)).toEqual({ status: 200, body }));
    expect(run).toHaveBeenCalledOnce();
  });

  it('shows its result to no other screen', async () => {
    const phone = await pair('phone');
    await tap(phone).reply;
    const unknown = { status: 200, body: { actionId: 'tap-1', outcome: 'unknown' } };
    expect(await lookup(await pair('ipad'))).toEqual(unknown);
    expect(await lookup(laptop())).toEqual(unknown);
    devices.revoke(phone.id);
    expect((await lookup(phone)).status).toBe(401);
  });

  it.each([
    ['phone', 'phone'],
    ['ipad', 'wall'],
  ] as const)('is recorded from the pairing of a paired %s', async (kind, surface) => {
    const device = await pair(kind);
    await tap(device).reply;
    const row = await state.store.getUiAction('tap-1');
    expect(row).toMatchObject({ surface, deviceId: device.id, actor: 'user' });
  });

  it('is refused when its body names a device, a surface or anything else unknown', async () => {
    for (const extra of [{ deviceId: 'x' }, { surface: 'wall' }, { tool: 'set.start' }]) {
      const reply = await tap(await pair('phone'), START, extra).reply;
      expect([reply.status, reply.body.error]).toEqual([400, 'invalid_input']);
    }
    expect(run).not.toHaveBeenCalled();
  });

  it('answers 409 when it is refused, or its id was used for something else', async () => {
    const reply = await tap(laptop(), START, { freshness: { ...stale() } }).reply;
    expect(reply).toMatchObject({ status: 409, body: { outcome: 'refused' } });
    const reused = await tap(laptop()).reply;
    expect(reused).toMatchObject({ status: 409, body: { error: 'action_id_reused' } });
  });

  it('is refused from a paired device when the device policy does not list it', async () => {
    const reply = await tap(await pair('phone'), '/api/control/not-listed').reply;
    expect([reply.status, reply.body.error]).toEqual([403, 'device_not_allowed']);
    expect(run).not.toHaveBeenCalled();
  });
});

const stale = () => readFreshness(state.slots.values(), 'another-boot', Date.now());

describe('what this version ships', () => {
  it('opens no command, and no way to a captured handler', async () => {
    await start('load', []);
    const workout = ['start-workout', 'end-workout', 'next-exercise'];
    const slugs = ['apply-offered-load', 'step-load', ...workout];
    for (const caller of [laptop(), await pair('phone')]) {
      for (const slug of [...slugs, ...CONTROL_TOOLS]) {
        expect((await tap(caller, `/api/control/${slug}`).reply).status).toBe(404);
      }
      for (const tool of CONTROL_TOOLS) {
        expect((await tap(caller, `/api/actions/${tool}`).reply).status).toBe(403);
      }
    }
  });
});
