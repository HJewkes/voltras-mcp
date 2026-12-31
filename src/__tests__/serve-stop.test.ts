// How `voltras-mcp serve` stops (VW-1281): refused while a unit may be loaded, and when it does
// stop, nothing is sent to a unit. Practice units, a temporary home and free ports.
// `server-lifecycle.test.ts` sends the real signals to the built program.
//
// MUTATION CONTROL: `serve-stop.test.mutations.json`.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Rep } from '@voltras/workout-analytics';

import { loadConfig } from '../config.js';
import type { SnapshotResponse } from '../dashboard/read-models/index.js';
import { startDashboardServer } from '../dashboard/server.js';
import { WRITE_TOKEN_HEADER } from '../dashboard/write-guard.js';
import { log } from '../logger.js';
import { startServe, type RunningServe } from '../serve.js';
import { STOP_PATH } from '../serve-stop.js';
import { recordLoads } from '../state/load-record.js';
import { readSlotLoadState } from '../state/load-state.js';
import { LEAVE_WEIGHT_ON, stopServe } from '../stop-command.js';
import { connectUnit, offerTwoUnits, report, type Side } from './fixtures/practice-units.js';

let home: string;
let running: RunningServe[];

async function start(): Promise<RunningServe & { port: number }> {
  const config = loadConfig({
    VOLTRA_ADAPTER: 'mock',
    HOME: home,
    VMCP_DB_PATH: join(home, 'store.sqlite'),
  });
  const port = await freePort();
  const serve = await startServe(config, port);
  running.push(serve);
  return { ...serve, port };
}

async function freePort(): Promise<number> {
  const probe = await startDashboardServer({ port: 0, state: { slots: new Map() } as never });
  await probe.close();
  return probe.port;
}

/** The SDK's waits take seconds of real time, so only the connection runs on fake timers. */
async function connect({ state }: RunningServe, side: Side, weightLbs = 40): Promise<void> {
  vi.useFakeTimers();
  await connectUnit(state, side);
  // A unit that is not running gets no stop from the SDK, whatever this server does.
  const running = state.slots.get(side)!.client.startRecording();
  await vi.advanceTimersByTimeAsync(10_000);
  await running;
  vi.useRealTimers();
  report(state, side, 'engaged', weightLbs);
  recordLoads(state);
}

/** Every write to the unit from here on. */
function watchWrites({ state }: RunningServe, side: Side) {
  return vi.spyOn(state.slots.get(side)!.client.getAdapter()!, 'write');
}

async function openSet({ state }: RunningServe, side: Side, reps: number): Promise<void> {
  const startedAt = new Date().toISOString();
  await state.store.putSession({ id: 'workout', startedAt });
  const { live } = state.slots.get(side)!;
  live.startSession({ sessionId: 'workout', startedAt, setIds: [], status: 'active' });
  live.startSet({ setId: 'open', sessionId: 'workout', startedAt, reps: [], status: 'active' });
  for (let rep = 1; rep <= reps; rep += 1) live.appendRep(makeRep(rep));
}

function makeRep(repNumber: number): Rep {
  const phase = {
    samples: [],
    startTime: 0,
    endTime: 0,
    startPosition: 0,
    endPosition: 0,
    _totalVelocity: 0,
    _totalForce: 0,
    _totalLoad: 0,
    _movementSampleCount: 0,
    _totalHoldDuration: 0,
    peakVelocity: 0,
    peakForce: 0,
    peakLoad: 0,
  };
  return { repNumber, concentric: phase, eccentric: phase };
}

const originOf = (port: number) => `http://127.0.0.1:${String(port)}`;

async function snapshot(port: number): Promise<SnapshotResponse> {
  return (await (await fetch(`${originOf(port)}/api/snapshot`)).json()) as SnapshotResponse;
}

/** All that came over an open connection until the server cut it. */
async function hearUntilCut({ body }: Response): Promise<string> {
  let heard = '';
  try {
    for await (const chunk of body!) heard += Buffer.from(chunk).toString('utf8');
  } catch {
    // The server closes with the stream open.
  }
  return heard;
}

/** What an open screen keeps showing once the server has gone. */
async function lastSnapshotOf(serve: RunningServe & { port: number }): Promise<SnapshotResponse> {
  const stream = await fetch(`${originOf(serve.port)}/api/stream`);
  serve.stop();
  const snapshots = (await hearUntilCut(stream))
    .split('\n\n')
    .filter((event) => event.startsWith('event: snapshot'));
  return JSON.parse(snapshots.at(-1)!.split('data: ')[1]!) as SnapshotResponse;
}

async function post(port: number, body: unknown, headers = {}): Promise<Response> {
  const origin = originOf(port);
  const { token } = (await (await fetch(`${origin}/api/bootstrap`)).json()) as { token: string };
  return fetch(origin + STOP_PATH, {
    method: 'POST',
    headers: {
      origin,
      'content-type': 'application/json',
      [WRITE_TOKEN_HEADER]: token,
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'vmcp-serve-stop-'));
  running = [];
  vi.spyOn(log, 'info').mockImplementation(() => undefined);
  vi.spyOn(log, 'warn').mockImplementation(() => undefined);
  offerTwoUnits();
});

afterEach(async () => {
  for (const serve of running) {
    await serve.close();
    serve.state.manager.dispose();
    await serve.state.store.close();
  }
  vi.restoreAllMocks();
  rmSync(home, { recursive: true, force: true });
});

describe('the stop command', () => {
  it('stops when every unit reported its release', async () => {
    const serve = await start();
    await connect(serve, 'left');
    report(serve.state, 'left', 'released');
    expect(await stopServe([], serve.port)).toEqual({
      isStopped: true,
      message: 'Voltras stopped.',
    });
  });

  it('is refused while a unit is loaded, names the side, and sends it nothing', async () => {
    const serve = await start();
    await connect(serve, 'left');
    await connect(serve, 'right');
    report(serve.state, 'right', 'released');
    const writes = watchWrites(serve, 'left');
    const { isStopped, message } = await stopServe([], serve.port);
    expect(isStopped).toBe(false);
    expect(message).toContain('The left unit may be loaded, so Voltras did not stop.');
    expect(message).toContain(LEAVE_WEIGHT_ON);
    expect((await snapshot(serve.port)).isStopping).toBe(false);
    expect(writes).not.toHaveBeenCalled();
  });

  it('is refused after a restart, while nobody knows what the unit holds', async () => {
    const first = await start();
    await connect(first, 'right');
    await first.close();
    const second = await start();
    const { isStopped, message } = await stopServe([], second.port);
    expect(isStopped).toBe(false);
    expect(message).toContain('The right unit may be loaded');
    expect(message).toContain('Connect it');
  });

  it('stops with the weight on only when told to, and sends the unit nothing', async () => {
    const serve = await start();
    await connect(serve, 'left');
    const writes = watchWrites(serve, 'left');
    expect(await stopServe([LEAVE_WEIGHT_ON], serve.port)).toEqual({
      isStopped: true,
      message: 'Voltras stopped. The weight may still be on.',
    });
    await serve.close();
    expect(writes).not.toHaveBeenCalled();
    expect(await serve.state.store.listLoadRecords()).toMatchObject([{ weightLbs: 40 }]);
  });

  it('refuses an option it does not know, and does not stop', async () => {
    const { port } = await start();
    expect(await stopServe(['--force'], port)).toMatchObject({ isStopped: false });
    expect((await snapshot(port)).isStopping).toBe(false);
  });

  it('says so when nothing runs there', async () => {
    expect(await stopServe([], await freePort())).toMatchObject({
      isStopped: false,
      message: expect.stringContaining('does not answer') as string,
    });
  });

  it('does not stop a server that Claude started', async () => {
    const { state } = await start();
    const page = await startDashboardServer({ port: 0, state });
    const { isStopped, message } = await stopServe([LEAVE_WEIGHT_ON], page.port);
    await page.close();
    expect(isStopped).toBe(false);
    expect(message).toContain('close that Claude session');
  });
});

describe('the stop route', () => {
  it.each([
    ['another site', { leaveWeightOn: true }, { origin: 'https://example.com' }, 403],
    ['no write token', { leaveWeightOn: true }, { [WRITE_TOKEN_HEADER]: '' }, 403],
    ['a body it does not know', { force: true }, {}, 400],
  ])('refuses %s, and does not stop', async (_, body, headers, status) => {
    const { port } = await start();
    expect((await post(port, body, headers)).status).toBe(status);
    expect((await snapshot(port)).isStopping).toBe(false);
  });
});

describe('an ending that nothing can refuse', () => {
  it('saves the open set with its reps, keeps the record and sends no unload', async () => {
    const serve = await start();
    await connect(serve, 'left');
    await openSet(serve, 'left', 3);
    const writes = watchWrites(serve, 'left');
    serve.stop();
    await serve.close();
    const { store } = serve.state;
    expect((await store.getSet('open'))?.reps).toHaveLength(3);
    expect(await store.listLoadRecords()).toMatchObject([{ weightLbs: 40 }]);
    expect(writes).not.toHaveBeenCalled();
  });

  it('tells an open screen before the server goes', async () => {
    const serve = await start();
    await connect(serve, 'left');
    expect(await lastSnapshotOf(serve)).toMatchObject({ isStopping: true, mayLeaveLoadOn: true });
  });

  it('tells it that no load stays on when every unit reported its release', async () => {
    const serve = await start();
    await connect(serve, 'left');
    report(serve.state, 'left', 'released');
    recordLoads(serve.state);
    expect(await lastSnapshotOf(serve)).toMatchObject({ isStopping: true, mayLeaveLoadOn: false });
  });

  it('tells it that a load may stay on when a connected unit has not reported', async () => {
    const serve = await start();
    await connect(serve, 'left');
    Object.assign(serve.state.slots.get('left')!.client, { _motorState: 'unknown' });
    expect(readSlotLoadState(serve.state.slots.get('left')!)).toBe('unknown');
    expect(await lastSnapshotOf(serve)).toMatchObject({ isStopping: true, mayLeaveLoadOn: true });
  });

  it('tells it that a load may stay on when only a unit that is away may hold one', async () => {
    const first = await start();
    await connect(first, 'right');
    await first.close();
    const second = await start();
    expect(await lastSnapshotOf(second)).toMatchObject({ isStopping: true, mayLeaveLoadOn: true });
  });

  it('is one ending, however many ask during it', async () => {
    const serve = await start();
    await connect(serve, 'left');
    await openSet(serve, 'left', 2);
    const announced = vi.spyOn(serve.state.liveSignals!, 'emit');
    serve.stop();
    serve.stop();
    await Promise.all([serve.close(), serve.close()]);
    const stopping = announced.mock.calls.filter(([{ type }]) => type === 'stopping');
    expect(stopping).toHaveLength(1);
    expect((await serve.state.store.getSet('open'))?.reps).toHaveLength(2);
  });
});
