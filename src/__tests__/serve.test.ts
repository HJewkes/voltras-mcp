// `voltras-mcp serve` in this process (VW-1279): practice units, a temporary home, free ports, and
// no MCP client. `server-lifecycle.test.ts` runs the built program.
//
// MUTATION CONTROL: `serve.test.mutations.json`.

import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VoltraManager } from '@voltras/node-sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { captureTools } from '../actions/capture-handlers.js';
import { loadConfig, type Config } from '../config.js';
import { planLift } from '../control/__tests__/fixtures/workout-bench.js';
import type { SnapshotResponse } from '../dashboard/read-models/index.js';
import { WRITE_TOKEN_HEADER } from '../dashboard/write-guard.js';
import { log } from '../logger.js';
import { startServe, type RunningServe } from '../serve.js';
import type { ServerState } from '../state/server-state.js';
import { registerDeviceTools } from '../tools/device-tools.js';

let home: string;
let running: RunningServe[];

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'vmcp-serve-'));
  running = [];
  vi.spyOn(log, 'info').mockImplementation(() => undefined);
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

const config = (env: Record<string, string> = {}): Config =>
  loadConfig({
    VOLTRA_ADAPTER: 'mock',
    HOME: home,
    VMCP_DB_PATH: ':memory:',
    VMCP_DASHBOARD_CONTROL: 'workout',
    ...env,
  });

async function listen(port = 0): Promise<{ server: Server; port: number }> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  return { server, port: (server.address() as AddressInfo).port };
}

const stop = (server: Server) => new Promise((resolve) => server.close(resolve));

async function freePort(): Promise<number> {
  const { server, port } = await listen();
  await stop(server);
  return port;
}

async function start(port: number): Promise<RunningServe> {
  const serve = await startServe(config(), port);
  running.push(serve);
  return serve;
}

/**
 * The screen has no Connect button yet, so the test connects the practice unit. That unit never
 * reports its motor either, and a tap is refused until one reports it released.
 */
async function connectPracticeUnit(state: ServerState): Promise<void> {
  const tools = captureTools(state, [registerDeviceTools]);
  await tools.get('device.scan')!.handler({ timeoutMs: 1000 });
  const deviceId = state.manager.devices[0].id;
  const answer = await tools.get('device.connect')!.handler({ deviceId });
  expect(answer.isError).toBeFalsy();
  const { client } = state.slots.get('primary')!;
  (client as unknown as { recordMotorReport(report: string): void }).recordMotorReport('released');
}

async function planToday(state: ServerState): Promise<void> {
  const { store } = state;
  const createdAt = '2026-01-01T00:00:00Z';
  await store.putTrainingProgram({ id: 'prog', name: 'Plan', createdAt });
  await store.putTrainingBlock({
    id: 'block',
    programId: 'prog',
    orderIndex: 0,
    name: 'Block',
    weeksCount: 1,
  });
  await store.putTrainingWeek({ id: 'week', blockId: 'block', orderIndex: 0, isDeload: false });
  await store.putWorkoutTemplate({ id: 'day-a', weekId: 'week', name: 'Day A', orderIndex: 0 });
  await planLift(state, 'day-a', 'cable-chest-press', 0);
}

describe('with practice units and no client', () => {
  it('serves the page, and a workout starts and ends from it', async () => {
    const port = await freePort();
    const { state } = await start(port);
    const origin = `http://127.0.0.1:${String(port)}`;
    const read = async <T>(path: string) => (await (await fetch(origin + path)).json()) as T;
    const snapshot = () => read<SnapshotResponse>('/api/snapshot');
    const { token } = await read<{ token: string }>('/api/bootstrap');
    const tap = async (path: string, input: object = {}) => {
      const { freshness } = await snapshot();
      const body = { actionId: path, freshness, ...input };
      const headers = { origin, 'content-type': 'application/json', [WRITE_TOKEN_HEADER]: token };
      const reply = await fetch(`${origin}/api/control/${path}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      });
      return (await reply.json()) as object;
    };
    await planToday(state);
    await connectPracticeUnit(state);

    expect((await fetch(`${origin}/app`)).headers.get('content-type')).toContain('text/html');
    expect(await tap('start-workout', { workoutId: 'day-a' })).toMatchObject({ outcome: 'ok' });
    expect((await snapshot()).session).not.toBeNull();
    expect(await tap('end-workout')).toMatchObject({ outcome: 'ok' });
    expect((await snapshot()).session).toBeNull();
    expect(state.clients.size).toBe(0);
  });

  it('is at the port it was given, and says so', async () => {
    const port = await freePort();
    const { state, url } = await start(port);
    expect(url).toBe(`http://127.0.0.1:${String(port)}/app`);
    expect(state.dashboard).toMatchObject({ available: true, url });
  });
});

it('starts with real units, and connects to none by itself', async () => {
  // The practice radio in place of the real one: a test must never reach Bluetooth.
  const radio = VoltraManager.forMock();
  const scan = vi.spyOn(radio, 'scan');
  const real = vi.spyOn(VoltraManager, 'forNodeNoble').mockReturnValue(radio);
  const port = await freePort();
  const serve = await startServe(config({ VOLTRA_ADAPTER: 'node' }), port);
  running.push(serve);
  expect(real).toHaveBeenCalledTimes(1);
  expect((await fetch(`http://127.0.0.1:${String(port)}/api/health`)).status).toBe(200);
  expect(scan).not.toHaveBeenCalled();
});

describe('a serve that must not run', () => {
  it('refuses a second serve, and leaves the first running', async () => {
    const first = await start(await freePort());
    await expect(startServe(config(), await freePort())).rejects.toThrow('`voltras-mcp serve`');
    expect((await fetch(first.url)).headers.get('content-type')).toContain('text/html');
  });

  it('refuses a taken port, does not move, and gives the units back', async () => {
    const other = await listen();
    const refused = startServe(config(), other.port);
    await expect(refused).rejects.toThrow(`Port ${String(other.port)} is already in use`);
    await stop(other.server);
    await start(other.port);
  });

  it.each([null, 0])('refuses to run without a fixed port (%s)', async (port) => {
    await expect(startServe(config(), port)).rejects.toThrow('needs a fixed dashboard port');
  });
});
