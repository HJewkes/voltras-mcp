// VW-1201: a guided load runs on the unit, so it outlives this process. After a restart the
// first unload has to send its exit too, and the unit may not read unloaded before that. The
// SDK's own client and mock device, the real tool handlers, and a store in a file.
//
// MUTATION CONTROL: `guided-load-restart.test.mutations.json`.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Workout } from '@voltras/node-sdk';

import { createClientConnection, type ClientConnection } from '../client-connection.js';
import { loadConfig } from '../config.js';
import { log } from '../logger.js';
import { readSlotLoadState } from '../state/load-state.js';
import { stopSlotMotorForRest } from '../state/motor-release.js';
import { bootstrapState, type ServerState } from '../state/server-state.js';
import { SqliteSessionStore } from '../store/sqlite-store.js';

type Payload = Record<string, unknown> & { code?: string };

let dir: string;
let state: ServerState;
let coach: ClientConnection;

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const unit = () => state.slots.get('primary')!.client;
const loadState = () => readSlotLoadState(state.slots.get('primary')!);

async function call(name: string, args: object = {}, ms = 5000): Promise<Payload> {
  const handler = coach.placeholders.get(name)!.handler as (
    args: unknown,
    extra: unknown,
  ) => Promise<{ content: { text: string }[] }>;
  const answer = handler(args, {});
  await pass(ms);
  return JSON.parse((await answer).content[0].text) as Payload;
}

async function boot(): Promise<void> {
  const config = loadConfig({
    VOLTRA_ADAPTER: 'mock',
    VMCP_DB_PATH: join(dir, 'store.sqlite'),
    VMCP_SLOT_BINDINGS_PATH: join(dir, 'slot-bindings.json'),
  });
  state = await bootstrapState(config);
  coach = createClientConnection('coach', { debugTools: 'off' });
  coach.activate(state);
}

/** The process ends with no disconnect, as in a crash. */
async function restart(): Promise<void> {
  await state.store.close();
  await boot();
}

/** Connect the unit, which then reports its motor released. */
async function connect(): Promise<void> {
  await call('device.scan', {}, 30_000);
  const deviceId = state.manager.devices[0].id;
  expect(await call('device.connect', { deviceId }, 30_000)).toMatchObject({ ok: true });
  Object.assign(unit(), { _motorState: 'unloaded' });
  reportStops();
}

/** The mock unit never reports its motor, so this one does after a stop. */
function reportStops(): void {
  const client = unit() as unknown as { recordMotorReport(report: string): void };
  const adapter = unit().getAdapter()!;
  const write = adapter.write.bind(adapter);
  vi.spyOn(adapter, 'write').mockImplementation(async (data) => {
    await write(data);
    if (data.join() === Workout.STOP.join()) client.recordMotorReport('released');
  });
}

/** Trigger a guided load. Its phase is then what the client saw last. */
async function arm(phase = 'armed'): Promise<void> {
  await call('device.start_guided_load', { targetWeightLbs: 20 }, 10_000);
  expect(unit().guidedLoadState.phase).not.toBe('idle');
  Object.assign(unit(), { _guidedLoadState: { ...unit().guidedLoadState, phase } });
}

/** A set's stop that the unit confirmed. */
async function endSet(): Promise<void> {
  vi.spyOn(unit(), 'isRecording', 'get').mockReturnValue(true);
  vi.spyOn(unit(), 'endSet').mockResolvedValue(undefined);
  Object.assign(unit(), { _motorState: 'unloaded' });
  expect(await stopSlotMotorForRest(state, state.slots.get('primary')!)).toBe('confirmed');
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'vmcp-guided-restart-'));
  vi.spyOn(log, 'warn').mockImplementation(() => undefined);
  await boot();
  vi.useFakeTimers();
  await connect();
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await state.store.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('after a restart with a guided load armed', () => {
  it('the unit does not read unloaded until an unload has sent the exit too', async () => {
    await arm();
    await restart();
    await connect();

    expect(loadState()).toBe('unknown');
    const exit = vi.spyOn(unit(), 'exitGuidedLoad');
    expect(await call('device.unload')).toMatchObject({ ok: true });
    expect(exit).toHaveBeenCalledTimes(1);
    expect(loadState()).toBe('unloaded');
  });

  it('says why, and a second restart changes nothing until that unload', async () => {
    await arm();
    await restart();
    await connect();
    await restart();
    await connect();
    expect(await call('device.get_state')).toMatchObject({
      load_state: 'unknown',
      load_note: expect.stringContaining('may still engage') as string,
    });
  });

  it('the doubt is gone for good after that unload', async () => {
    await arm();
    await restart();
    await connect();
    await call('device.unload');
    await restart();
    await connect();
    expect(loadState()).toBe('unloaded');
  });

  it('a trigger that never finished counts as well', async () => {
    vi.spyOn(unit(), 'startGuidedLoad').mockReturnValue(new Promise(() => undefined));
    const handler = coach.placeholders.get('device.start_guided_load')!.handler as (
      args: unknown,
      extra: unknown,
    ) => Promise<unknown>;
    void handler({ targetWeightLbs: 20 }, {});
    await pass(10_000);
    expect(unit().startGuidedLoad).toHaveBeenCalledTimes(1);
    await restart();
    await connect();
    expect(loadState()).toBe('unknown');
  });
});

describe('after a restart with no guided load left running', () => {
  it.each([
    ['there never was one', () => Promise.resolve()],
    ['its exit went out', () => arm().then(() => call('device.exit_guided_load'))],
    ['the set that followed was released', () => arm('active').then(endSet)],
  ])('a unit reads as it reports when %s', async (_name, act) => {
    await act();
    await restart();
    await connect();
    expect(loadState()).toBe('unloaded');
  });

  it.each(['armed', 'countdown', 'engaging'])(
    'a stop while the flow is only %s does not count as its end',
    async (phase) => {
      await arm(phase);
      await endSet();
      await restart();
      await connect();
      expect(loadState()).toBe('unknown');
    },
  );
});

it('a stop on a unit that still owes its exit does not count either', async () => {
  await arm();
  await restart();
  await connect();
  await endSet();
  await restart();
  await connect();
  expect(loadState()).toBe('unknown');
});

describe('when the store fails', () => {
  it('a mark that cannot be stored is logged, and the guided load goes on', async () => {
    vi.spyOn(state.store, 'putGuidedLoadMark').mockRejectedValue(new Error('synthetic failure'));
    await arm();
    expect(log.warn).toHaveBeenCalledWith(
      expect.stringContaining('could not be stored'),
      expect.anything(),
    );
  });

  it('marks that cannot be read put every unit in doubt, once', async () => {
    vi.spyOn(SqliteSessionStore.prototype, 'listGuidedLoadMarks').mockRejectedValue(
      new Error('synthetic failure'),
    );
    await restart();
    await connect();
    expect(loadState()).toBe('unknown');
    const exit = vi.spyOn(unit(), 'exitGuidedLoad');
    await call('device.unload');
    expect(exit).toHaveBeenCalledTimes(1);
    await call('device.disconnect');
    await connect();
    expect(loadState()).toBe('unloaded');
  });
});
