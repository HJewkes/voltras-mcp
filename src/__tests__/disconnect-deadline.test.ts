// VW-1228: `device.disconnect` is the way out for a unit whose Bluetooth write hangs, so it must
// not wait on that unit. The SDK's own client and mock device, and the real tool handlers; a hung
// link is one whose writes never settle. Whether the real Bluetooth host drops a link while a
// write is on the wire is not shown here.
//
// MUTATION CONTROL: `disconnect-deadline.test.mutations.json`.

import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import { createClientConnection, type ClientConnection } from '../client-connection.js';
import { loadConfig } from '../config.js';
import { log } from '../logger.js';
import { readSlotLoadState } from '../state/load-state.js';
import { bootstrapState } from '../state/bootstrap-state.js';
import type { ServerState } from '../state/server-state.js';
import { createSlot } from '../state/slot-manager.js';
import { UNLOAD_ANSWER_MS, isReleaseHeld } from '../state/unload-hold.js';
import { DISCONNECT_WRITES_MS, LINK_CLOSE_MS } from '../tools/device-disconnect.js';

type Payload = Record<string, unknown> & { code?: string };

let state: ServerState;
let coach: ClientConnection;
let deviceId: string;

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const slotOf = (slotId: string) => state.slots.get(slotId)!;

/** The call's answer, or `undefined` while it has none. */
function start(name: string, args: object = {}): { answer: Payload | undefined } {
  const handler = coach.placeholders.get(name)!.handler as (
    args: unknown,
    extra: unknown,
  ) => Promise<{ content: { text: string }[] }>;
  const seen: { answer: Payload | undefined } = { answer: undefined };
  void handler(args, {}).then((result) => {
    seen.answer = JSON.parse(result.content[0].text) as Payload;
  });
  return seen;
}

/** Run a call to its answer; the mock device takes its time to scan and connect. */
async function settled(name: string, args: object = {}, ms = 30_000): Promise<Payload> {
  const call = start(name, args);
  await pass(ms);
  expect(call.answer, name).toBeDefined();
  return call.answer!;
}

async function connect(slot: string): Promise<void> {
  await settled('device.scan');
  deviceId = state.manager.devices[0].id;
  expect(await settled('device.connect', { deviceId, slot })).toMatchObject({ ok: true });
}

/** The mock unit lifts by itself once a set runs: about two reps in the time given here. */
async function startLifting(slot: string): Promise<string> {
  await settled('session.start', { slot, exerciseId: 'cable-chest-press' }, 100);
  const { setId } = await settled('set.start', { slot }, 6000);
  expect(slotOf(slot).client.isRecording).toBe(true);
  return setId as string;
}

function reportReleased(slot: string): void {
  Object.assign(slotOf(slot).client, { _motorState: 'unloaded' });
  expect(readSlotLoadState(slotOf(slot))).toBe('unloaded');
}

interface HungLink {
  /** Writes the SDK asked for, sent or not. */
  asked: MockInstance;
  /** Writes that got past the hung one and out to the unit. */
  sent: unknown[];
  finish: () => void;
}

/**
 * Hang the unit's next write. Writes go out one at a time, each once the one before has settled,
 * as in the SDK's `NoblePeripheral.write`; the mock's own write then refuses on a dead link.
 */
function hangWrites(slot: string): HungLink {
  const adapter = slotOf(slot).client.getAdapter()!;
  const write = adapter.write.bind(adapter);
  const sent: unknown[] = [];
  let finish!: () => void;
  let queue: Promise<unknown> = new Promise<void>((resolve) => (finish = resolve));
  const asked = vi.spyOn(adapter, 'write').mockImplementation((data) => {
    const mine = queue.then(() => write(data)).then(() => void sent.push(data));
    queue = mine.catch(() => undefined);
    return mine;
  });
  return { asked, sent, finish };
}

beforeEach(async () => {
  vi.spyOn(log, 'warn').mockImplementation(() => undefined);
  state = await bootstrapState(loadConfig({ VOLTRA_ADAPTER: 'mock', VMCP_DB_PATH: ':memory:' }));
  coach = createClientConnection('coach', { debugTools: 'off' });
  coach.activate(state);
  vi.useFakeTimers();
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await state.store.close();
});

describe.each(['primary', 'left'])('with every write to %s hung', (slot) => {
  it.each(['mid-set', 'at rest'])(
    'a held unit disconnects at once %s, and can be connected and unloaded again',
    async (when) => {
      await connect(slot);
      if (when === 'mid-set') await startLifting(slot);
      const old = slotOf(slot).client;
      const link = hangWrites(slot);
      await settled('device.unload', { slot }, UNLOAD_ANSWER_MS);
      expect(isReleaseHeld(slotOf(slot))).toBe(true);
      link.asked.mockClear();

      expect(await settled('device.disconnect', { slot }, 0)).toEqual({ ok: true });

      expect(link.asked).not.toHaveBeenCalled();
      expect(old.isConnected).toBe(false);
      await connect(slot);
      expect(slotOf(slot).client).not.toBe(old);
      expect(readSlotLoadState(slotOf(slot))).not.toBe('unloaded');
      expect(slotOf(slot).loadUncertainty).toBeDefined();
      const write = vi.spyOn(slotOf(slot).client.getAdapter()!, 'write');
      link.finish();
      expect(await settled('device.unload', { slot })).toMatchObject({ ok: true });
      expect(write).toHaveBeenCalled();
      expect(link.sent).toEqual([]);
    },
  );

  it.each(['mid-set', 'at rest'])(
    'with no unload before it, disconnects within its limit %s and keeps the doubt',
    async (when) => {
      await connect(slot);
      if (when === 'mid-set') await startLifting(slot);
      // Its last report was a release, so only the writes it never took put its load in doubt.
      if (when === 'at rest') reportReleased(slot);
      const link = hangWrites(slot);

      const disconnect = start('device.disconnect', { slot });
      await pass(DISCONNECT_WRITES_MS - 1);
      expect(disconnect.answer).toBeUndefined();
      await pass(1);

      expect(disconnect.answer).toEqual({ ok: true });
      await connect(slot);
      expect(slotOf(slot).loadUncertainty).toBeDefined();
      link.finish();
      await pass(1000);
      expect(link.sent).toEqual([]);
    },
  );

  // VW-1226: the unload has not reached its limit yet, so nothing holds the slot.
  it('with an unload still running, disconnects within its own limit and keeps the doubt', async () => {
    await connect(slot);
    Object.assign(slotOf(slot).client, { _guidedLoadState: { phase: 'active' } });
    const link = hangWrites(slot);
    const unload = start('device.unload', { slot });
    await pass(1000);
    expect(isReleaseHeld(slotOf(slot))).toBe(false);

    expect(await settled('device.disconnect', { slot }, DISCONNECT_WRITES_MS)).toEqual({
      ok: true,
    });

    await pass(UNLOAD_ANSWER_MS);
    expect(unload.answer).toBeDefined();
    expect(unload.answer).not.toMatchObject({ read_back: { verdict: 'confirmed' } });
    await connect(slot);
    expect(readSlotLoadState(slotOf(slot))).not.toBe('unloaded');
    const exit = vi.spyOn(slotOf(slot).client, 'exitGuidedLoad');
    expect(await settled('device.unload', { slot })).toMatchObject({ ok: true });
    expect(exit).toHaveBeenCalledTimes(1);
    link.finish();
    await pass(1000);
    expect(link.sent).toEqual([]);
  });

  it('a write that fails leaves the load in doubt too', async () => {
    await connect(slot);
    reportReleased(slot);
    const { client } = slotOf(slot);
    vi.spyOn(client, 'setMode').mockRejectedValue(new Error('synthetic write failure'));

    expect(await settled('device.disconnect', { slot }, 0)).toEqual({ ok: true });

    await connect(slot);
    expect(slotOf(slot).loadUncertainty).toBeDefined();
  });

  it('keeps the exit owed by a guided load that was running', async () => {
    await connect(slot);
    Object.assign(slotOf(slot).client, { _guidedLoadState: { phase: 'active' } });
    hangWrites(slot);
    await settled('device.unload', { slot }, UNLOAD_ANSWER_MS);
    await settled('device.disconnect', { slot }, 0);

    await connect(slot);
    const exit = vi.spyOn(slotOf(slot).client, 'exitGuidedLoad');
    await settled('device.unload', { slot });

    expect(exit).toHaveBeenCalledTimes(1);
  });

  it('keeps the set that was running', async () => {
    await connect(slot);
    const setId = await startLifting(slot);
    const reps = slotOf(slot).live.set!.reps.length;
    expect(reps).toBeGreaterThan(0);
    hangWrites(slot);
    await settled('device.disconnect', { slot }, DISCONNECT_WRITES_MS);

    // `primary` survives a disconnect with its set still open, as after a lost link.
    if (slot === 'primary') await settled('set.end', { slot });

    const stored = await state.store.getSet(setId);
    expect(stored?.reps).toHaveLength(reps);
    expect(stored?.deviceId).toBe(slot === 'primary' ? undefined : deviceId);
  });

  it('leaves no rest timer behind for a set it saved', async () => {
    Object.assign(state, { config: { ...state.config, restTimer: 'on' } });
    await connect(slot);
    await startLifting(slot);
    hangWrites(slot);
    const starts = vi.spyOn(state.restTimers, 'start');
    await settled('device.disconnect', { slot }, DISCONNECT_WRITES_MS);
    expect(starts).toHaveBeenCalledTimes(slot === 'primary' ? 0 : 1);
    expect(state.restTimers.has(slot)).toBe(false);
  });

  it('says so when the link itself does not close, and can be asked again', async () => {
    await connect(slot);
    const { client } = slotOf(slot);
    hangWrites(slot);
    const close = vi
      .spyOn(client.getAdapter()!, 'disconnect')
      .mockImplementation(() => new Promise(() => {}));

    const refused = await settled(
      'device.disconnect',
      { slot },
      DISCONNECT_WRITES_MS + LINK_CLOSE_MS,
    );

    expect(refused.code).toBe('DISCONNECT_TIMEOUT');
    expect(refused.message).toContain("the unit's own controls");
    expect(slotOf(slot).client).toBe(client);
    close.mockRestore();
    expect(await settled('device.disconnect', { slot }, DISCONNECT_WRITES_MS)).toEqual({
      ok: true,
    });
  });
});

describe.each(['primary', 'left'])('with a healthy unit on %s', (slot) => {
  it('still sends it to Idle and stops its motor first, mid-set', async () => {
    await connect(slot);
    await startLifting(slot);
    const { client } = slotOf(slot);
    const setMode = vi.spyOn(client, 'setMode');
    const write = vi.spyOn(client.getAdapter()!, 'write');

    expect(await settled('device.disconnect', { slot }, DISCONNECT_WRITES_MS)).toEqual({
      ok: true,
    });

    expect(setMode).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledTimes(2);
    expect(client.isConnected).toBe(false);
  });

  it('at rest it answers without waiting', async () => {
    await connect(slot);

    expect(await settled('device.disconnect', { slot }, 0)).toEqual({ ok: true });
  });
});

it('says so when the open set on a removed slot could not be saved', async () => {
  vi.spyOn(log, 'error').mockImplementation(() => undefined);
  await connect('left');
  await startLifting('left');
  vi.spyOn(state.store, 'putSet').mockRejectedValue(new Error('disk full'));

  const answer = await settled('device.disconnect', { slot: 'left' }, DISCONNECT_WRITES_MS);

  expect(answer).toMatchObject({ ok: true, warning: expect.stringContaining('not be saved') });
  expect(state.slots.has('left')).toBe(false);
});

it('still tears the slot down when the SDK fails and the link does not close', async () => {
  await connect('left');
  vi.spyOn(state.manager, 'disconnect').mockRejectedValue(new Error('synthetic SDK failure'));
  vi.spyOn(slotOf('left').client.getAdapter()!, 'disconnect').mockImplementation(
    () => new Promise(() => {}),
  );

  await settled('device.disconnect', { slot: 'left' }, DISCONNECT_WRITES_MS + LINK_CLOSE_MS);

  expect(state.slots.has('left')).toBe(false);
});

/** A second unit, on the slot `right`. */
async function connectOther(): Promise<void> {
  const connecting = state.manager.connect({ id: 'mock-other', name: 'VTR-OTHER' } as never);
  await pass(30_000);
  createSlot(state, 'right', await connecting);
}

/** The adapter drops the link, but its call never ends. */
function dropWithoutEnding(slot: string): void {
  const adapter = slotOf(slot).client.getAdapter()!;
  const close = adapter.disconnect.bind(adapter);
  vi.spyOn(adapter, 'disconnect').mockImplementation(async () => {
    await close();
    await new Promise(() => {});
  });
}

describe.each(['primary', 'left'])('while a disconnect of %s is still waiting', (slot) => {
  it.each(['its writes', 'its link'])('on %s, a swap is refused', async (wait) => {
    await connect(slot);
    await connectOther();
    const [mine, other] = [slotOf(slot).client, slotOf('right').client];
    if (wait === 'its writes') hangWrites(slot);
    else {
      const adapter = mine.getAdapter()!;
      vi.spyOn(adapter, 'disconnect').mockImplementationOnce(
        () => new Promise((resolve) => setTimeout(resolve, 1000)),
      );
    }
    const disconnect = start('device.disconnect', { slot });
    await pass(500);
    expect(disconnect.answer).toBeUndefined();

    expect(await settled('slot.swap', {}, 0)).toMatchObject({ code: 'RELEASE_PENDING' });

    await pass(DISCONNECT_WRITES_MS);
    expect(disconnect.answer).toEqual({ ok: true });
    expect(mine.isConnected).toBe(false);
    expect(slotOf('right').client).toBe(other);
    expect(other.isConnected).toBe(true);
  });

  it('a second one joins it, and nothing is torn down twice', async () => {
    await connect(slot);
    await startLifting(slot);
    const { client } = slotOf(slot);
    const adapter = client.getAdapter()!;
    const link = hangWrites(slot);
    const drop = vi.spyOn(adapter, 'disconnect');
    const closed = vi.spyOn(state.manager, 'disconnect');
    const first = start('device.disconnect', { slot });
    await pass(DISCONNECT_WRITES_MS / 2);
    const asked = link.asked.mock.calls.length;

    const second = start('device.disconnect', { slot });
    await pass(DISCONNECT_WRITES_MS / 2);

    expect(first.answer).toEqual({ ok: true });
    expect(second.answer).toEqual({ ok: true });
    expect(link.asked).toHaveBeenCalledTimes(asked);
    expect(closed).toHaveBeenCalledTimes(1);
    expect(drop).toHaveBeenCalledTimes(2);
  });

  it('a new connection on the slot is left alone when it ends', async () => {
    await connect(slot);
    reportReleased(slot);
    hangWrites(slot);
    dropWithoutEnding(slot);
    const { client: old } = slotOf(slot);
    const disconnect = start('device.disconnect', { slot });
    await pass(DISCONNECT_WRITES_MS + 1);
    expect(old.isConnected).toBe(false);
    const reconnect = start('device.connect', { deviceId, slot });
    await pass(LINK_CLOSE_MS - 100);
    expect(reconnect.answer).toMatchObject({ ok: true });
    const fresh = slotOf(slot).client;
    expect(fresh).not.toBe(old);
    expect(disconnect.answer).toBeUndefined();

    await pass(2 * LINK_CLOSE_MS);

    expect(disconnect.answer).toEqual({ ok: true });
    expect(slotOf(slot).client).toBe(fresh);
    expect(fresh.isConnected).toBe(true);
    expect(slotOf(slot).loadUncertainty).toBeDefined();
  });

  it('a connect that ends after it still gets its slot', async () => {
    await connect(slot);
    hangWrites(slot);
    dropWithoutEnding(slot);
    const disconnect = start('device.disconnect', { slot });
    await pass(DISCONNECT_WRITES_MS + 1);
    const { connect: dial } = state.manager;
    vi.spyOn(state.manager, 'connect').mockImplementation(async (device) => {
      const client = await dial.call(state.manager, device);
      await new Promise((resolve) => setTimeout(resolve, 3 * LINK_CLOSE_MS));
      return client;
    });

    const reconnect = await settled('device.connect', { deviceId, slot });

    expect(disconnect.answer).toEqual({ ok: true });
    expect(reconnect).toMatchObject({ ok: true });
    expect(slotOf(slot).client.isConnected).toBe(true);
    expect(slotOf(slot).loadUncertainty).toBeDefined();
  });
});

describe.each(['primary', 'left'])('a disconnect of %s in the middle of a cascade', (slot) => {
  /** Each write takes 100 ms, one after the other. */
  function slowWrites(): void {
    const adapter = slotOf(slot).client.getAdapter()!;
    const write = adapter.write.bind(adapter);
    let queue: Promise<unknown> = Promise.resolve();
    vi.spyOn(adapter, 'write').mockImplementation((data) => {
      const wait = queue.then(() => new Promise((resolve) => setTimeout(resolve, 100)));
      const mine = wait.then(() => write(data));
      queue = mine.catch(() => undefined);
      return mine;
    });
  }

  const settings = {
    mode: 'WeightTraining',
    weightLbs: 40,
    eccentricOverloadLbs: 0,
    chainsLbs: 0,
  };

  it('before its weight, stops it there', async () => {
    await connect(slot);
    slowWrites();
    const weight = vi.spyOn(slotOf(slot).client, 'setWeight');
    const cascade = start('bilateral.cascade', { slots: [slot], ...settings });
    await pass(50);

    const disconnect = start('device.disconnect', { slot });
    await pass(30_000);

    expect(disconnect.answer).toEqual({ ok: true });
    expect(cascade.answer).toMatchObject({ ok: false, stopped: { code: 'UNIT_CHANGED' } });
    expect(weight).not.toHaveBeenCalled();
  });

  it.each(['is on its way', 'was taken and the read-back is awaited'])(
    'when its last write %s, does not let it answer ok',
    async (when) => {
      await connect(slot);
      slowWrites();
      const chains = vi.spyOn(slotOf(slot).client, 'setChains');
      const cascade = start('bilateral.cascade', { slots: [slot], ...settings });
      const reached = () =>
        when === 'is on its way'
          ? chains.mock.calls.length > 0
          : chains.mock.settledResults[0]?.type === 'fulfilled';
      while (!reached()) await pass(1);
      expect(cascade.answer).toBeUndefined();

      const disconnect = start('device.disconnect', { slot });
      await pass(30_000);

      expect(disconnect.answer).toEqual({ ok: true });
      expect(cascade.answer).toMatchObject({ ok: false, stopped: { code: 'UNIT_CHANGED' } });
    },
  );
});
