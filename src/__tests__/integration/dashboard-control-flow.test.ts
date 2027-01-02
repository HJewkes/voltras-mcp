// The dashboard's workout and load buttons, end to end (VW-1143, slice C9): a phone and an iPad
// paired with real codes, a coach connected as an MCP client, and two synthetic units on one bar.
// The commands are the ones the server installs. Each screen sends what it last read, as the app
// does. Host names, logins and loads are made up.
//
// MUTATION CONTROL: `dashboard-control-flow.test.mutations.json`.

import { mkdtempSync, rmSync } from 'node:fs';
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createClientConnection, registerClient } from '../../client-connection.js';
import type { ClientConnection } from '../../client-connection.js';
import { takeLoads, type LoadUnit } from '../../control/__tests__/fixtures/load-units.js';
import { BAR, confirmCard, planPress } from '../../control/__tests__/fixtures/offered-lift.js';
import {
  planLift,
  setUpBench,
  type Bench,
} from '../../control/__tests__/fixtures/workout-bench.js';
import { installDashboardControl } from '../../control/install.js';
import { startRemoteAccess, type RemoteAccessHandle } from '../../dashboard/remote/listener.js';
import { PairedDevices, type DeviceKind } from '../../dashboard/remote/paired-devices.js';
import { PairingCodes } from '../../dashboard/remote/pairing-codes.js';
import { pairingRoutes } from '../../dashboard/remote/pairing-routes.js';
import { startDashboardServer, type DashboardServerHandle } from '../../dashboard/server.js';
import { WRITE_TOKEN_HEADER } from '../../dashboard/write-guard.js';
import { log } from '../../logger.js';
import type { ChannelEvent } from '../../state/channel-publisher.js';
import type { ToolResult } from '../../tools/helpers.js';

const HOST = 'mac.example.ts.net';
const SIDES = ['left', 'right'] as const;
const FLY = 'cable-chest-fly';

type Json = Record<string, unknown>;
type Headers = Record<string, string>;
interface Reply {
  status: number;
  headers: IncomingHttpHeaders;
  body: Json;
}
/** What a screen reads from the snapshot to draw its buttons. */
interface Screen {
  freshness: Json;
  workoutOffer: { id: string } | null;
  nextExercise: { id: string } | null;
  offeredLoad: { id: string; perUnitLbs: number; totalLbs?: number };
  devices: { slotId: string; device: { weightLbs?: number } }[];
}

let dir: string;
let bench: Bench;
let units: Record<(typeof SIDES)[number], LoadUnit>;
let mac: DashboardServerHandle;
let remote: RemoteAccessHandle;
let coach: ClientConnection;
let heard: ChannelEvent[];
let phone: Device;
let ipad: Device;

function send(port: number, method: string, path: string, headers: Headers, body?: object) {
  return new Promise<Reply>((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      let text = '';
      res.on('data', (chunk: Buffer) => void (text += chunk.toString('utf8')));
      res.on('end', () =>
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: JSON.parse(text) as Json,
        }),
      );
    });
    req.on('error', reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

/** A paired phone or iPad: its cookie, its write token and what it last read. */
class Device {
  private taps = 0;
  shown!: Screen;

  private constructor(
    private readonly kind: DeviceKind,
    private readonly headers: Headers,
  ) {}

  /** The Mac makes a code, and the device types it in. */
  static async pair(kind: DeviceKind): Promise<Device> {
    const json = { 'content-type': 'application/json' };
    const origin = `http://127.0.0.1:${mac.port}`;
    const own = { origin, [WRITE_TOKEN_HEADER]: mac.writeToken, ...json };
    const { code } = (await send(mac.port, 'POST', '/api/devices/code', own, { kind })).body;
    const served = {
      host: HOST,
      origin: `https://${HOST}`,
      'x-forwarded-host': HOST,
      'x-forwarded-proto': 'https',
      'tailscale-user-login': 'owner@example.com',
      ...json,
    };
    const port = remote.status.port as number;
    const paired = await send(port, 'POST', '/api/pair', served, { code });
    const cookie = paired.headers['set-cookie']![0].split(';')[0];
    const boot = await send(port, 'GET', '/api/bootstrap', { ...served, cookie });
    const token = { [WRITE_TOKEN_HEADER]: String(boot.body.token) };
    return new Device(kind, { ...served, cookie, ...token });
  }

  private call(method: string, path: string, body?: object): Promise<Reply> {
    return send(remote.status.port as number, method, path, this.headers, body);
  }

  async look(): Promise<Screen> {
    this.shown = (await this.call('GET', '/api/snapshot')).body as unknown as Screen;
    return this.shown;
  }

  /** One tap, on what this screen last read. */
  tap(name: string, fields: object = {}): Promise<Json> {
    return this.post(name, { freshness: this.shown.freshness, ...fields });
  }

  private async post(name: string, fields: object = {}): Promise<Json> {
    const body = { actionId: `${this.kind}-${String((this.taps += 1))}`, ...fields };
    return (await this.call('POST', `/api/control/${name}`, body)).body;
  }

  start = () => this.tap('start-workout', { workoutId: this.shown.workoutOffer!.id });
  next = () => this.tap('next-exercise', { exerciseId: this.shown.nextExercise!.id });
  end = () => this.tap('end-workout');
  /** Needs no fresh screen, so it says nothing about the one it was tapped on. */
  release = () => this.post('release-load');
  apply = () => {
    const { id, perUnitLbs } = this.shown.offeredLoad;
    return this.tap('apply-offered-load', { offerId: id, shownLbs: perUnitLbs });
  };
  plusFive = () => {
    const left = this.shown.devices.find(({ slotId }) => slotId === 'left')!;
    return this.tap('step-load', { deltaLbs: 5, shownLbs: left.device.weightLbs });
  };
}

async function connectCoach(clientId: string): Promise<ClientConnection> {
  const client = createClientConnection(clientId);
  registerClient(bench.state, client);
  client.activate(bench.state);
  return client;
}

async function call(client: ClientConnection, tool: string, args: object = {}): Promise<Json> {
  const handler = client.placeholders.get(tool)!.handler as unknown as (
    args: object,
    extra: object,
  ) => Promise<ToolResult>;
  const [first] = (await handler(args, {})).content;
  return JSON.parse((first as { text: string }).text) as Json;
}

/** Two units on a bar at 20 each. The plan: the press at 90 on the bar, then the fly. */
async function plugIn(): Promise<void> {
  await planPress(bench, { targetWeightLbs: 90, targetWeightScale: 'bar_total' });
  await planLift(bench.state, 'day-a', FLY, 2);
  await confirmCard(bench, BAR);
  bench.connect(...SIDES);
  units = { left: takeLoads(bench, 'left', 20), right: takeLoads(bench, 'right', 20) };
}

beforeEach(async () => {
  vi.spyOn(log, 'warn').mockImplementation(() => undefined);
  dir = mkdtempSync(join(tmpdir(), 'vmcp-control-flow-'));
  bench = await setUpBench();
  const { state } = bench;
  state.config = { ...state.config, dashboardControl: 'load' };
  state.control = installDashboardControl(state);
  heard = [];
  const channels = { publish: (event: ChannelEvent) => void heard.push(event) };
  state.channels = { ...channels, forSlot: () => state.channels };
  await plugIn();

  const pairing = {
    devices: new PairedDevices(join(dir, 'paired-devices.json')),
    codes: new PairingCodes(),
  };
  const routes = pairingRoutes({ ...pairing, remoteHost: HOST, status: () => remote.status });
  mac = await startDashboardServer({ port: 0, state, loopbackRoutes: routes });
  remote = await startRemoteAccess({ remoteHost: HOST, remotePort: 0 }, state, true, pairing);
  phone = await Device.pair('phone');
  ipad = await Device.pair('ipad');

  coach = await connectCoach('coach');
  expect(await call(coach, 'system.lease_acquire')).toMatchObject({ acquired: true });
});

afterEach(async () => {
  await Promise.all([mac.close(), remote.close()]);
  vi.restoreAllMocks();
  await bench.state.store.close();
  rmSync(dir, { recursive: true, force: true });
});

const weights = () => SIDES.map((side) => units[side].settings.weight);
const setters = () => bench.writes.filter((write) => write.startsWith('set'));
const lookBoth = () => Promise.all([phone.look(), ipad.look()]);

it('runs a workout from two screens while the coach keeps the units', async () => {
  await lookBoth();
  expect(await phone.start()).toMatchObject({ outcome: 'ok' });
  expect((await ipad.look()).offeredLoad).toMatchObject({ perUnitLbs: 45, totalLbs: 90 });
  expect(await ipad.apply()).toMatchObject({ outcome: 'ok' });
  expect(weights()).toEqual([45, 45]);
  expect(bench.state.lease.isHeldBy('coach')).toBe(true);

  await phone.look();
  expect(await phone.release()).toMatchObject({ ok: true });
  expect(await phone.next()).toMatchObject({ outcome: 'ok' });
  for (const side of SIDES) expect(bench.live(side).session?.exerciseId).toBe(FLY);
  await ipad.look();
  expect(await ipad.end()).toMatchObject({ outcome: 'ok' });
  expect(await bench.openRows()).toEqual([]);
  expect(await call(coach, 'system.lease_acquire')).toMatchObject({ acquired: true });

  const taps = heard.filter(({ meta }) => meta.event_type === 'ui_action');
  expect(taps.map(({ meta }) => [meta.action, meta.surface, meta.confirmed])).toEqual([
    ['control.start_workout', 'phone', 'true'],
    ['control.apply_offered_load', 'wall', 'true'],
    ['control.release_load', 'phone', 'true'],
    ['control.next_exercise', 'phone', 'true'],
    ['control.end_workout', 'wall', 'true'],
  ]);
});

describe('on a lift with its load set', () => {
  beforeEach(async () => {
    await phone.look();
    await phone.start();
    await phone.look();
    await phone.apply();
    bench.writes.length = 0;
    heard.length = 0;
    await lookBoth();
  });

  it('moves the load once when both screens tap +5 together', async () => {
    const answers = await Promise.all([phone.plusFive(), ipad.plusFive()]);
    expect(answers.map(({ outcome }) => outcome).sort()).toEqual(['ok', 'refused']);
    expect(weights()).toEqual([50, 50]);

    const loser = answers[0].outcome === 'refused' ? phone : ipad;
    expect(await loser.plusFive()).toMatchObject({ outcome: 'refused', error: 'load_changed' });
    expect(weights()).toEqual([50, 50]);
  });

  /**
   * Hold the phone's +5 at the left unit's weight, start `meanwhile`, then let the weight go. A
   * unit takes its writes in turn, as the SDK sends them, so its release waits behind the weight.
   */
  async function duringAStep(meanwhile: () => Promise<void>): Promise<Json> {
    let settle = (): void => undefined;
    const taken = new Promise<void>((resolve) => (settle = resolve));
    units.left.answers.setWeight = (report) => taken.then(report);
    const { client } = bench.state.slots.get('left')!;
    const unload = client.unloadDevice.bind(client);
    vi.spyOn(client, 'unloadDevice').mockImplementation(() => taken.then(unload));

    const tap = phone.plusFive();
    await vi.waitFor(() => expect(bench.writes).toContain('setWeight:left:50'));
    const other = meanwhile();
    await vi.waitFor(() => expect(bench.writes).toContain('write:right'));
    bench.writes.length = 0;
    settle();
    await other;
    return tap;
  }

  function expectNotConfirmed(answer: Json): void {
    expect(answer.outcome).toBe('failed');
    expect(setters()).toEqual([]);
    expect(bench.writes).toContain('write:left');
    const [event, ...more] = heard.filter(({ meta }) => meta.action === 'control.step_load');
    expect([event.meta.confirmed, more]).toEqual(['false', []]);
  }

  it('releases both units during a load change, which sends nothing more', async () => {
    const answer = await duringAStep(async () => {
      expect(await ipad.release()).toMatchObject({ ok: true });
    });
    expectNotConfirmed(answer);
  });

  it('hands the units to another coach during a load change, which sends nothing more', async () => {
    const other = await connectCoach('other');
    const answer = await duringAStep(async () => {
      const taken = await call(other, 'system.lease_acquire', { force: true });
      expect(taken).toMatchObject({ acquired: true });
    });
    expectNotConfirmed(answer);
    expect(bench.state.lease.isHeldBy('other')).toBe(true);
  });
});
