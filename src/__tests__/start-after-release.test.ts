// VW-1198: starting the motor is two writes with a pause between them, in the SDK's own client. A
// release that comes in the pause must never be followed by the write that loads the cable. The
// SDK's client and mock device with the real tool handlers; the writes to the unit go out one at
// a time, as in the SDK's `NoblePeripheral.write`.
//
// MUTATION CONTROL: `start-after-release.test.mutations.json`.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Workout } from '@voltras/node-sdk';

import { createClientConnection, type ClientConnection } from '../client-connection.js';
import { loadConfig } from '../config.js';
import { log } from '../logger.js';
import { readSlotLoadState } from '../state/load-state.js';
import { bootstrapState, type ServerState } from '../state/server-state.js';
import { UNLOAD_ANSWER_MS } from '../state/unload-hold.js';
import { makeVoiceSafety } from '../tools/voice-safety.js';

// The handover's wait for a set.start uses this module, which fake timers do not reach.
vi.mock('node:timers/promises', () => ({
  setTimeout: (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)),
}));

const SET_START_SETTLE_MS = 3000;
/** Inside the SDK's pause between the two writes of a cold start. */
const IN_THE_PAUSE_MS = 100;

type Payload = Record<string, unknown> & { code?: string };
type Write = 'setup' | 'start' | 'stop' | 'other';

let state: ServerState;
let coach: ClientConnection;
let next: ClientConnection;
let sent: Write[];

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const slotOf = (slot: string) => state.slots.get(slot)!;

function start(name: string, args: object = {}, client = coach): { answer: Payload | undefined } {
  const handler = client.placeholders.get(name)!.handler as (
    args: unknown,
    extra: unknown,
  ) => Promise<{ content: { text: string }[] }>;
  const seen: { answer: Payload | undefined } = { answer: undefined };
  void handler(args, {}).then((result) => {
    seen.answer = JSON.parse(result.content[0].text) as Payload;
  });
  return seen;
}

async function settled(name: string, args: object = {}, ms = 30_000): Promise<Payload> {
  const call = start(name, args);
  await pass(ms);
  expect(call.answer, name).toBeDefined();
  return call.answer!;
}

/** What the unit was sent, by the SDK's own names for the frames. */
function kindOf(data: Uint8Array): Write {
  const is = (frame: Uint8Array) => frame.join() === data.join();
  if (is(Workout.SETUP)) return 'setup';
  if (is(Workout.GO)) return 'start';
  return is(Workout.STOP) ? 'stop' : 'other';
}

/** The mock unit never reports its motor, so this one does: loaded by a start, slack by a stop. */
function reportMotor(slot: string, kind: Write): void {
  if (kind !== 'start' && kind !== 'stop') return;
  const client = slotOf(slot).client as unknown as { recordMotorReport(report: string): void };
  client.recordMotorReport(kind === 'start' ? 'engaged' : 'released');
}

/** Send the slot's writes in turn. The first one of the kind `hung` waits for `finish`. */
function queueWrites(slot: string, hung?: Write): { finish: () => void } {
  const adapter = slotOf(slot).client.getAdapter()!;
  const write = adapter.write.bind(adapter);
  let finish!: () => void;
  const held = new Promise<void>((resolve) => (finish = resolve));
  let queue: Promise<unknown> = Promise.resolve();
  vi.spyOn(adapter, 'write').mockImplementation((data) => {
    const kind = kindOf(data);
    const mine = queue.then(async () => {
      if (kind === hung) await held;
      await write(data);
      sent.push(kind);
      reportMotor(slot, kind);
    });
    queue = mine.catch(() => undefined);
    return mine;
  });
  return { finish };
}

const motorWrites = () => sent.filter((kind) => kind !== 'other');

/** The cable is slack, no set is open, and the server says so. */
function expectReleased(slot: string): void {
  expect(motorWrites().at(-1)).not.toBe('start');
  expect(slotOf(slot).client.motorState).toBe('unloaded');
  expect(readSlotLoadState(slotOf(slot))).toBe('unloaded');
  expect(slotOf(slot).live.set).toBeUndefined();
}

beforeEach(async () => {
  sent = [];
  vi.spyOn(log, 'warn').mockImplementation(() => undefined);
  state = await bootstrapState(loadConfig({ VOLTRA_ADAPTER: 'mock', VMCP_DB_PATH: ':memory:' }));
  coach = createClientConnection('coach', { debugTools: 'off' });
  next = createClientConnection('next', { debugTools: 'off' });
  for (const client of [coach, next]) client.activate(state);
  state.lease.tryAcquire('coach');
  vi.useFakeTimers();
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await state.store.close();
});

describe.each(['primary', 'left'])('a cold set.start on %s', (slot) => {
  beforeEach(async () => {
    await settled('device.scan');
    const deviceId = state.manager.devices[0].id;
    expect(await settled('device.connect', { deviceId, slot })).toMatchObject({ ok: true });
    await settled('session.start', { slot, exerciseId: 'cable-chest-press' }, 100);
  });

  it('starts the motor and opens a set when nothing comes between', async () => {
    queueWrites(slot);

    expect(await settled('set.start', { slot }, 1000)).toHaveProperty('setId');

    expect(motorWrites()).toEqual(['setup', 'start']);
  });

  it.each<[string, () => Promise<unknown>]>([
    ['device.unload', () => settled('device.unload', { slot }, 50)],
    [
      'a spoken stop',
      () => {
        const safety = makeVoiceSafety(state);
        expect(safety.evaluate(slot).warranted).toBe(true);
        return safety.unload(slot);
      },
    ],
  ])('is called off by %s between its two writes', async (_what, release) => {
    queueWrites(slot);
    // Its last report was a release, so only the start itself makes a stop worth sending.
    reportMotor(slot, 'stop');
    const setStart = start('set.start', { slot });
    await pass(IN_THE_PAUSE_MS);
    expect(motorWrites()).toEqual(['setup']);

    await release();
    await pass(1000);

    expect(setStart.answer?.code).toBe('START_CALLED_OFF');
    expect(motorWrites()).not.toContain('start');
    expectReleased(slot);
  });

  it('sets the unit up again for the next start after one that was called off', async () => {
    queueWrites(slot);
    start('set.start', { slot });
    await pass(IN_THE_PAUSE_MS);
    await settled('device.unload', { slot }, 1000);
    sent = [];

    expect(await settled('set.start', { slot }, 1000)).toHaveProperty('setId');

    expect(motorWrites()).toEqual(['setup', 'start']);
  });

  it.each<Write>(['setup', 'start'])(
    'with its %s write hung through a handover, leaves no loaded cable when it lands',
    async (hung) => {
      const link = queueWrites(slot, hung);
      const setStart = start('set.start', { slot });
      await pass(400);
      const takeover = start(
        'system.lease_acquire',
        { force: true, acceptLoadedDevice: true },
        next,
      );
      await pass(SET_START_SETTLE_MS + UNLOAD_ANSWER_MS);
      expect(takeover.answer).toMatchObject({ acquired: true });
      expect(readSlotLoadState(slotOf(slot))).not.toBe('unloaded');

      link.finish();
      await pass(1000);

      expect(setStart.answer?.code).toBe('LEASE_LOST');
      expectReleased(slot);
    },
  );

  it('with its start write hung, is called off by a plain unload', async () => {
    const link = queueWrites(slot, 'start');
    const setStart = start('set.start', { slot });
    await pass(400);
    start('device.unload', { slot });
    await pass(100);

    link.finish();
    await pass(1000);

    expect(setStart.answer?.code).toBe('RELEASE_PENDING');
    expectReleased(slot);
  });
});

describe('a guided load', () => {
  const slot = 'primary';

  /** Release the unit, to the end, right after the SDK call `name` has been written. */
  function releaseAfter(name: 'unloadDevice' | 'setWeight'): void {
    const { client } = slotOf(slot);
    const real = client[name].bind(client) as (value: number) => Promise<void>;
    vi.spyOn(client, name).mockImplementationOnce(async (value: number) => {
      await real(value);
      start('device.unload', { slot });
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(sent.at(-1)).toBe('stop');
    });
  }

  beforeEach(async () => {
    await settled('device.scan');
    await settled('device.connect', { deviceId: state.manager.devices[0].id });
    queueWrites(slot);
  });

  it('is called off by a release between its own preparation and its start', async () => {
    releaseAfter('unloadDevice');
    const trigger = vi.spyOn(slotOf(slot).client, 'startGuidedLoad');

    const answer = await settled('device.start_guided_load', { targetWeightLbs: 40 }, 5000);

    expect(answer.code).toBe('START_CALLED_OFF');
    expect(trigger).not.toHaveBeenCalled();
    expectReleased(slot);
  });

  it('is ended again when a release went out between its weight and its trigger', async () => {
    releaseAfter('setWeight');
    const exit = vi.spyOn(slotOf(slot).client, 'exitGuidedLoad');

    const answer = await settled('device.start_guided_load', { targetWeightLbs: 40 }, 5000);

    expect(answer.code).toBe('START_CALLED_OFF');
    expect(exit).toHaveBeenCalledTimes(1);
    expect(motorWrites()).toEqual(['stop', 'stop', 'stop']);
    expectReleased(slot);
  });
});
