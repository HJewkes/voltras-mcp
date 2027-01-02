// "Connect" from a paired phone, end to end (VW-1280): the real remote listener, the commands the
// server installs, and the practice unit that reports its cable. Host names and logins are made up.
//
// MUTATION CONTROL: `connect-flow.test.mutations.json`.

import { mkdtempSync, rmSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { loadConfig } from '../../config.js';
import { readFreshness } from '../../control/freshness.js';
import { installDashboardControl } from '../../control/install.js';
import { startRemoteListener } from '../../dashboard/remote/listener.js';
import { PairedDevices, type DeviceKind } from '../../dashboard/remote/paired-devices.js';
import { PairingCodes } from '../../dashboard/remote/pairing-codes.js';
import type { ListenerHandle } from '../../dashboard/server.js';
import { WRITE_TOKEN_HEADER } from '../../dashboard/write-guard.js';
import { bootstrapState } from '../../state/bootstrap-state.js';
import type { ServerState } from '../../state/server-state.js';

const HOST = 'mac.example.ts.net';
const LOGIN = 'owner@example.com';
const UNIT = 'mock-voltra-001';

type Json = Record<string, unknown>;

let dir: string;
let state: ServerState;
let devices: PairedDevices;
let remote: ListenerHandle;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'vmcp-connect-flow-'));
  const env = {
    VOLTRA_ADAPTER: 'mock',
    VMCP_MOCK_REPORTS_LOAD: 'on',
    VMCP_DB_PATH: join(dir, 'store.sqlite'),
    VMCP_SLOT_BINDINGS_PATH: join(dir, 'slot-bindings.json'),
    VMCP_DASHBOARD_CONTROL: 'workout',
  };
  state = await bootstrapState(loadConfig(env));
  state.control = installDashboardControl(state);
  state.slotBindings.bind(UNIT, 'left');
  devices = new PairedDevices(join(dir, 'paired-devices.json'));
  remote = await startRemoteListener({
    host: HOST,
    port: 0,
    state,
    devices,
    codes: new PairingCodes(),
  });
});

afterEach(async () => {
  await remote.close();
  state.manager.dispose();
  await state.store.close();
  rmSync(dir, { recursive: true, force: true });
});

function send(headers: Record<string, string>, method: string, path: string, body?: object) {
  const req = httpRequest({ host: '127.0.0.1', port: remote.port, method, path, headers });
  const reply = new Promise<{ status: number; body: Json }>((resolve, reject) => {
    req.on('error', reject);
    req.on('response', (res) => {
      let text = '';
      res.on('data', (chunk: Buffer) => void (text += chunk.toString('utf8')));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(text) as Json }));
    });
  });
  req.end(body === undefined ? undefined : JSON.stringify(body));
  return { req, reply };
}

async function pair(kind: DeviceKind) {
  const { credential } = devices.pair({ kind, label: `Test ${kind}`, login: LOGIN });
  const headers: Record<string, string> = {
    host: HOST,
    origin: `https://${HOST}`,
    'content-type': 'application/json',
    'x-forwarded-host': HOST,
    'x-forwarded-proto': 'https',
    'tailscale-user-login': LOGIN,
    cookie: `__Host-vmcp_device=${credential}`,
  };
  const { body } = await send(headers, 'GET', '/api/bootstrap').reply;
  headers[WRITE_TOKEN_HEADER] = String(body.token);
  const tap = (actionId: string, name: string, fields: object = {}) => {
    const freshness = readFreshness(state.slots.values(), state.control!.bootId, Date.now());
    return send(headers, 'POST', `/api/control/${name}`, { actionId, freshness, ...fields });
  };
  const ask = async (id: string) => (await send(headers, 'GET', `/api/control/${id}`).reply).body;
  return { tap, ask };
}

it('finishes when the phone loses its link, tells it what happened, and a start tap may follow', async () => {
  const phone = await pair('phone');
  const { req, reply } = phone.tap('connect-1', 'connect');
  const dropped = expect(reply).rejects.toThrow();
  await vi.waitFor(() => expect(state.lease.commands.isBusy()).toBe(true));
  req.destroy();
  await dropped;
  expect(await phone.ask('connect-1')).toMatchObject({ outcome: 'running' });

  const done = {
    outcome: 'ok',
    command: 'control.connect',
    result: {
      sides: [{ side: 'left', result: 'connected', mayBeLoaded: false, message: null }],
      unknownUnits: 0,
    },
  };
  await vi.waitFor(async () => expect(await phone.ask('connect-1')).toMatchObject(done), {
    timeout: 15_000,
    interval: 100,
  });
  expect(state.slots.get('left')!.client.connectedDeviceId).toBe(UNIT);

  // Past the check on the cables: only the plan says no, because there is none here.
  const start = await phone.tap('start-1', 'start-workout', { workoutId: 'none' }).reply;
  expect(start.body).toMatchObject({ outcome: 'refused', error: 'NO_PROGRAM_FOUND' });
}, 20_000);

it('is open to an iPad, and answers it in the same words', async () => {
  const ipad = await pair('ipad');
  state.lease.beginTransfer();
  const { status, body } = await ipad.tap('connect-1', 'connect').reply;
  expect([status, body.error]).toEqual([409, 'transferring']);
});
