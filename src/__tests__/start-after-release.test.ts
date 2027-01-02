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
import { bootstrapState } from '../state/bootstrap-state.js';
import type { ServerState } from '../state/server-state.js';
import { createSlot } from '../state/slot-manager.js';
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
    const { client } = slotOf(slot);
    const end = client.exitGuidedLoad.bind(client);
    let before: string | undefined;
    const exit = vi.spyOn(client, 'exitGuidedLoad').mockImplementation(() => {
      before = readSlotLoadState(slotOf(slot));
      return end();
    });

    const answer = await settled('device.start_guided_load', { targetWeightLbs: 40 }, 5000);

    expect(answer.code).toBe('START_CALLED_OFF');
    expect(exit).toHaveBeenCalledTimes(1);
    expect(motorWrites()).toEqual(['stop', 'stop', 'stop']);
    expect(before).toBe('unknown');
    expectReleased(slot);
  });
});

/** What the voice listener does with a stop phrase: a side it finds no reason to stop is left. */
async function speakStop(): Promise<void> {
  const safety = makeVoiceSafety(state);
  const slots = safety.connectedSlots();
  if (!slots.some((slot) => safety.evaluate(slot).warranted)) return;
  await Promise.all(slots.map((slot) => safety.unload(slot)));
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('a spoken stop while a load is being started', () => {
  const slot = 'primary';

  beforeEach(async () => {
    await settled('device.scan');
    await settled('device.connect', { deviceId: state.manager.devices[0].id });
    queueWrites(slot);
    reportMotor(slot, 'stop');
  });

  it.each<[string, 'setMode' | 'unloadDevice' | 'setWeight']>([
    ['its mode change', 'setMode'],
    ['its own unload', 'unloadDevice'],
    ['its weight', 'setWeight'],
  ])('calls off a guided load after %s', async (_what, name) => {
    const { client, live } = slotOf(slot);
    if (name === 'setMode') live.applySettings({ trainingMode: 'Idle' });
    const real = client[name].bind(client) as (value: number) => Promise<void>;
    const write = vi.spyOn(client, name).mockImplementationOnce(async (value: number) => {
      await real(value);
      await speakStop();
    });

    const answer = await settled('device.start_guided_load', { targetWeightLbs: 40 }, 5000);

    expect(write).toHaveBeenCalled();
    expect(answer.code).toBe('START_CALLED_OFF');
    expectReleased(slot);
  });

  it('ends a guided load whose trigger is on its way', async () => {
    const { client } = slotOf(slot);
    const link = client.getAdapter()!;
    const write = link.write.bind(link);
    const weigh = client.setWeight.bind(client);
    vi.spyOn(client, 'setWeight').mockImplementationOnce(async (lbs) => {
      await weigh(lbs);
      vi.spyOn(link, 'write').mockImplementationOnce(async (data) => {
        const trigger = write(data);
        void speakStop();
        await trigger;
      });
    });
    const exit = vi.spyOn(client, 'exitGuidedLoad');

    const answer = await settled('device.start_guided_load', { targetWeightLbs: 40 }, 5000);

    expect(['START_CALLED_OFF', 'RELEASE_PENDING']).toContain(answer.code);
    expect(exit).toHaveBeenCalled();
    expect(motorWrites().at(-1)).toBe('stop');
  });

  it('calls off a pair while one side waits for the other', async () => {
    const connecting = state.manager.connect({ id: 'mock-other', name: 'VTR-OTHER' } as never);
    await pass(30_000);
    createSlot(state, 'right', await connecting);
    queueWrites('right');
    reportMotor('right', 'stop');
    const other = slotOf('right').client;
    const unload = other.unloadDevice.bind(other);
    vi.spyOn(other, 'unloadDevice').mockImplementationOnce(async () => {
      await unload();
      await pause(500);
    });
    const triggers = [slot, 'right'].map((side) =>
      vi.spyOn(slotOf(side).client, 'startGuidedLoad'),
    );
    const paired = start('bilateral.start_guided_load', { targetWeightLbs: 40 });
    await pass(250);

    const safety = makeVoiceSafety(state);
    expect(safety.evaluate(slot).warranted).toBe(true);
    await speakStop();
    await pass(5000);

    expect(paired.answer).toMatchObject({ ok: false, reason: 'trigger_rejected' });
    for (const trigger of triggers) expect(trigger).not.toHaveBeenCalled();
    for (const side of [slot, 'right']) expect(slotOf(side).client.motorState).toBe('unloaded');
    expect(safety.evaluate(slot).warranted).toBe(false);
  });

  it('calls off a set.start that has not reached the unit yet', async () => {
    await settled('session.start', { exerciseId: 'cable-chest-press' }, 100);
    const read = vi
      .spyOn(state.store, 'listTrainingDayInstants')
      .mockImplementationOnce(async () => {
        await speakStop();
        return [];
      });
    const setMode = slotOf(slot).live;
    setMode.applySettings({ trainingMode: 'Isokinetic' });

    const answer = await settled('set.start', {}, 1000);

    expect(read).toHaveBeenCalled();
    expect(answer.code).toBe('START_CALLED_OFF');
    expect(motorWrites()).not.toContain('start');
  });
});

describe('a start while the unit is being disconnected', () => {
  const slot = 'primary';

  beforeEach(async () => {
    await settled('device.scan');
    await settled('device.connect', { deviceId: state.manager.devices[0].id });
    await settled('session.start', { exerciseId: 'cable-chest-press' }, 100);
    queueWrites(slot);
  });

  it.each<[string, object]>([
    ['set.start', {}],
    ['device.start_guided_load', { targetWeightLbs: 40, skipUnload: true }],
  ])('%s is refused when it begins during the disconnect', async (name, args) => {
    const { client } = slotOf(slot);
    const idle = client.setMode.bind(client);
    vi.spyOn(client, 'setMode').mockImplementationOnce(async (mode) => {
      await idle(mode);
      await pause(1000);
    });
    const guided = vi.spyOn(client, 'startGuidedLoad');
    const disconnect = start('device.disconnect');
    await pass(100);

    const started = start(name, args);
    await pass(500);

    expect(started.answer?.code).toBe('START_CALLED_OFF');
    expect(motorWrites()).not.toContain('start');
    expect(guided).not.toHaveBeenCalled();
    await pass(2000);
    expect(disconnect.answer).toEqual({ ok: true });
  });

  it('a set.start already between its two writes is called off by it', async () => {
    const setStart = start('set.start');
    await pass(IN_THE_PAUSE_MS);

    const disconnect = start('device.disconnect');
    await pass(3000);

    expect(['START_CALLED_OFF', 'NOT_CONNECTED']).toContain(setStart.answer?.code);
    expect(motorWrites()).not.toContain('start');
    expect(disconnect.answer).toEqual({ ok: true });
  });
});

describe('a guided load that hangs past a release, and then lands', () => {
  const slot = 'primary';

  /** Every write to the unit in order, the guided load's own by name. */
  let order: string[];

  /** Hang the weight or the trigger write until `finish`. The unit takes writes one at a time. */
  function hangWrite(
    hung: 'weight' | 'trigger',
    opts: { stopFails?: boolean } = {},
  ): { finish: () => void } {
    const { client } = slotOf(slot);
    const adapter = client.getAdapter()!;
    const write = adapter.write.bind(adapter);
    let finish!: () => void;
    const held = new Promise<void>((resolve) => (finish = resolve));
    let queue: Promise<unknown> = Promise.resolve();
    let sending: string | undefined;
    vi.spyOn(adapter, 'write').mockImplementation((data) => {
      const kind = kindOf(data);
      const name = kind === 'other' ? (sending ?? 'other') : kind;
      if (sending === 'weight') sending = 'trigger';
      else if (kind === 'other') sending = undefined;
      const mine = queue.then(async () => {
        if (name === hung) await held;
        // Long enough for the unit to report a stop that went out before it.
        if (name === 'trigger') await pause(50);
        if (name === 'stop' && opts.stopFails === true) throw new Error('write failed');
        await write(data);
        order.push(name);
        if (name === 'exit') order.push(`read ${readSlotLoadState(slotOf(slot))}`);
        // The unit reports a release a moment after the write.
        if (name === 'stop' || name === 'exit') setTimeout(() => reportMotor(slot, 'stop'), 20);
        if (name === 'trigger') setTimeout(() => (triggered = true), 0);
      });
      queue = mine.catch(() => undefined);
      return mine;
    });
    const begin = client.startGuidedLoad.bind(client);
    vi.spyOn(client, 'startGuidedLoad').mockImplementation((opts) => {
      sending = 'weight';
      return begin(opts);
    });
    const exit = client.exitGuidedLoad.bind(client);
    vi.spyOn(client, 'exitGuidedLoad').mockImplementation(() => {
      const before = sending;
      sending = 'exit';
      const sent = exit();
      sending = before;
      return sent;
    });
    return { finish };
  }

  let triggered: boolean;

  beforeEach(async () => {
    order = [];
    triggered = false;
    await settled('device.scan');
    await settled('device.connect', { deviceId: state.manager.devices[0].id });
  });

  it.each<['weight' | 'trigger', 'an unload' | 'a handover']>([
    ['weight', 'an unload'],
    ['weight', 'a handover'],
    ['trigger', 'an unload'],
    ['trigger', 'a handover'],
  ])('with its %s write hung through %s, is ended before it reads unloaded', async (hung, by) => {
    const link = hangWrite(hung);
    const load = start('device.start_guided_load', { targetWeightLbs: 40, skipUnload: true });
    await pass(100);
    const release =
      by === 'an unload'
        ? start('device.unload', { slot })
        : start('system.lease_acquire', { force: true, acceptLoadedDevice: true }, next);
    await pass(SET_START_SETTLE_MS + UNLOAD_ANSWER_MS);
    expect(release.answer).toBeDefined();
    expect(order).not.toContain('trigger');

    link.finish();
    const seen: string[] = [];
    for (let ms = 0; ms < 200; ms += 1) {
      await pass(1);
      if (!order.includes('exit')) seen.push(readSlotLoadState(slotOf(slot)));
    }
    await pass(6000);

    expect(triggered).toBe(true);
    expect(load.answer?.code).toBeDefined();
    expect(seen).not.toContain('unloaded');
    expect(order.lastIndexOf('exit')).toBeGreaterThan(order.lastIndexOf('trigger'));
    expect(slotOf(slot).client.guidedLoadState.phase).toBe('exited');
    expect(readSlotLoadState(slotOf(slot))).toBe('unloaded');
  });

  /** Past an earlier flow that timed out, so the held release owes an exit from the start. */
  async function hangSecondLoad(hung: 'weight' | 'trigger', opts: { stopFails?: boolean } = {}) {
    start('device.start_guided_load', { targetWeightLbs: 40, skipUnload: true });
    await pass(30_000);
    expect(slotOf(slot).client.guidedLoadState.phase).toBe('timeout');
    const link = hangWrite(hung, opts);
    start('device.start_guided_load', { targetWeightLbs: 40, skipUnload: true });
    await pass(100);
    start('device.unload', { slot });
    start('device.exit_guided_load', { slot });
    await pass(UNLOAD_ANSWER_MS);
    expect(slotOf(slot).unloadHold).toMatchObject({ held: true, exitOwed: true });
    link.finish();
    await pass(20_000);
  }

  it.each(['weight', 'trigger'] as const)(
    'with its %s write hung after an earlier one timed out, gets the owed exit after its trigger',
    async (hung) => {
      await hangSecondLoad(hung);

      expect(order).toContain('trigger');
      expect(order.indexOf('exit')).toBeGreaterThan(order.indexOf('trigger'));
      expect(slotOf(slot).client.guidedLoadState.phase).toBe('exited');
    },
  );

  // The SDK takes a failed write for a lost link, so no hold outlives an exit that failed.
  it.each(['weight', 'trigger'] as const)(
    'with its %s write hung and the stop then failing, stays in doubt with no hold left',
    async (hung) => {
      await hangSecondLoad(hung, { stopFails: true });

      expect(slotOf(slot).client.isConnected).toBe(false);
      expect(slotOf(slot).unloadHold).toBeUndefined();
      expect(slotOf(slot).loadUncertainty?.flowMayRun).toBe(true);
      expect(readSlotLoadState(slotOf(slot))).toBe('unknown');
    },
  );
});
