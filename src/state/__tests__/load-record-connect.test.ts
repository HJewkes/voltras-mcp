// The Connect tap after a restart, and the load last seen on that unit (VW-1281). The commands the
// server installs, the real device tools, and the practice unit with and without a motor report.
//
// MUTATION CONTROL: `load-record-connect.test.mutations.json`.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { loadConfig } from '../../config.js';
import type { ConnectResult } from '../../control/connect-units.js';
import { readFreshness } from '../../control/freshness.js';
import { bootProcess } from '../../server.js';
import { log } from '../../logger.js';
import { rememberedLoads, unitsThatMayBeLoaded } from '../load-record.js';
import type { ServerState } from '../server-state.js';

const UNIT = 'mock-voltra-001';

let dir: string;
let state: ServerState;

/** The server after a restart, with a unit last seen loaded on the left. */
async function boot(reportsLoad: 'on' | 'off'): Promise<void> {
  state = await bootProcess(
    loadConfig({
      VOLTRA_ADAPTER: 'mock',
      VMCP_MOCK_REPORTS_LOAD: reportsLoad,
      VMCP_DB_PATH: join(dir, 'store.sqlite'),
      VMCP_SLOT_BINDINGS_PATH: join(dir, 'slot-bindings.json'),
      VMCP_DASHBOARD_CONTROL: 'workout',
      HOME: dir,
    }),
  );
}

async function restart(reportsLoad: 'on' | 'off'): Promise<void> {
  state.manager.dispose();
  await state.store.close();
  await boot(reportsLoad);
}

async function rememberLoad(): Promise<void> {
  state.slotBindings.bind(UNIT, 'left');
  const at = new Date().toISOString();
  const record = { deviceId: UNIT, slotId: 'left', weightLbs: 40, at, isPractice: true };
  await state.store.putLoadRecord(record);
}

async function tapConnect(): Promise<ConnectResult> {
  const { commands, bootId } = state.control!;
  const freshness = readFreshness(state.slots.values(), bootId, Date.now());
  const command = commands.commandAt('/api/control/connect')!;
  const answer = commands.submit(
    command,
    { actionId: 'connect-1', freshness },
    { surface: 'wall' },
  );
  await vi.advanceTimersByTimeAsync(60_000);
  const submission = await answer;
  if (submission.kind !== 'report') throw new Error(JSON.stringify(submission));
  return (submission.report as unknown as { result: ConnectResult }).result;
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'vmcp-load-connect-'));
  vi.spyOn(log, 'warn').mockImplementation(() => undefined);
  vi.spyOn(log, 'info').mockImplementation(() => undefined);
  vi.useFakeTimers();
  await boot('off');
  await rememberLoad();
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  state.manager.dispose();
  await state.store.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('a Connect tap after a restart', () => {
  it('clears the record when the unit reports its release', async () => {
    await restart('on');
    expect(rememberedLoads(state)).toMatchObject([{ side: 'left', weightLbs: 40 }]);
    expect((await tapConnect()).sides).toMatchObject([{ side: 'left', result: 'connected' }]);
    expect(await state.store.listLoadRecords()).toEqual([]);
    expect(unitsThatMayBeLoaded(state)).toEqual([]);
  });

  it('keeps the record when the unit does not report a release', async () => {
    await restart('off');
    expect((await tapConnect()).sides).toMatchObject([
      { side: 'left', result: 'connected', mayBeLoaded: true },
    ]);
    expect(await state.store.listLoadRecords()).toHaveLength(1);
    expect(unitsThatMayBeLoaded(state)).toEqual([{ side: 'left', isConnected: true }]);
  });

  it('keeps the record when the unit is not found', async () => {
    await restart('on');
    vi.spyOn(state.manager, 'scan').mockResolvedValue([]);
    vi.spyOn(state.manager, 'devices', 'get').mockReturnValue([]);
    expect((await tapConnect()).sides).toMatchObject([{ side: 'left', result: 'not_found' }]);
    expect(rememberedLoads(state)).toMatchObject([{ side: 'left', weightLbs: 40 }]);
  });
});

it('Release load with no unit connected releases nothing, and does not say it did', async () => {
  await restart('on');
  expect(await state.control!.releaseLoad()).toEqual({ ok: false, sides: [] });
  expect(rememberedLoads(state)).toHaveLength(1);
});
