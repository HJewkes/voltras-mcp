// VW-1198: a hung write to one unit must not hold back the answer to an unload, or the
// other unit. Synthetic units whose writes go out one at a time, as in the SDK's
// `NoblePeripheral.write`: each waits for the one before it to settle.
//
// MUTATION CONTROL: `unload-deadline.test.mutations.json`.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createClientConnection, type ClientConnection } from '../client-connection.js';
import { loadConfig } from '../config.js';
import { addUnit } from '../control/__tests__/fixtures/release-units.js';
import { log } from '../logger.js';
import { LOAD_COMMANDS } from '../lease-guard.js';
import { bindUnit } from '../state/device-load-marks.js';
import { noteSlotDisconnect, readSlotLoadState } from '../state/load-state.js';
import { bootstrapState, type ServerState } from '../state/server-state.js';
import { beginSetStart } from '../state/set-start-latch.js';
import { createSlot, removeSlot, resetPrimarySlot, swapSlots } from '../state/slot-manager.js';
import { isReleaseHeld, UNLOAD_ANSWER_MS } from '../state/unload-hold.js';
import { isDeviceCommand } from '../state/device-command-gate.js';
import { createWeightFastPath } from '../tools/voice-weight.js';
import { makeVoiceWeight } from '../tools/voice-weight-context.js';
import { startPairedGuidedLoad, TRIGGER_ANSWER_MS } from '../tools/bilateral-guided-load.js';
import { callOffPair, type CalledOffSide } from '../tools/pair-call-off.js';
import { makeVoiceSafety } from '../tools/voice-safety.js';
import { runSafetyFastPath, STOP_REPLY_MS, unconfirmedStopAck } from '../tools/voice-tools.js';
import type { WriteToolName } from '../actions/command-summary.js';

// The handover's wait for a set.start uses this module, which fake timers do not reach.
vi.mock('node:timers/promises', () => ({
  setTimeout: (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)),
}));

/** How long a handover waits for a set.start before it gives up on it. */
const SET_START_SETTLE_MS = 3000;

interface QueuedUnit {
  /** Queue a write that never settles until `finish`, as a stalled radio write would. */
  hang(): { finish: () => void };
  drop(): void;
}

const slotOf = (slotId: string) => state.slots.get(slotId)!;
const loadOf = (slotId: string) => readSlotLoadState(slotOf(slotId));

let state: ServerState;
let coach: ClientConnection;
let writes: string[];

type Payload = Record<string, unknown> & { code?: string; sides?: Record<string, unknown>[] };

async function call(name: string, args: object = {}, client = coach): Promise<Payload> {
  const handler = client.placeholders.get(name)!.handler as (
    args: unknown,
    extra: unknown,
  ) => Promise<{ content: { text: string }[] }>;
  return JSON.parse((await handler(args, {})).content[0].text) as Payload;
}

/** The call's answer, or `undefined` while it has none. */
function start(name: string, args: object = {}): { answer: Payload | undefined } {
  const seen: { answer: Payload | undefined } = { answer: undefined };
  void call(name, args).then((answer) => (seen.answer = answer));
  return seen;
}

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

function connect(slotId: string, answer: 'confirms' | 'fails' = 'confirms'): QueuedUnit {
  addUnit(state, slotId, writes, { motorState: 'engaged' });
  const client = state.slots.get(slotId)!.client as unknown as Record<string, unknown>;
  let queue: Promise<unknown> = Promise.resolve();
  const inTurn = (write: () => unknown): Promise<unknown> => {
    const mine = queue.then(write);
    queue = mine.catch(() => undefined);
    return mine;
  };
  const record = (name: string) => () => inTurn(() => writes.push(`${name}:${slotId}`));
  for (const name of ['setMode', 'setWeight', 'startRecording', 'startGuidedLoad']) {
    client[name] = record(name);
  }
  client.recordingState = 'ready';
  client.exitGuidedLoad = async () => {
    await record('exit')();
    client.guidedLoadState = { phase: 'exited' };
  };
  client.unloadDevice = () =>
    inTurn(() => {
      writes.push(`unload:${slotId}`);
      if (answer === 'fails') throw new Error('synthetic write failure');
      client.motorState = 'unloaded';
    });
  return {
    hang: () => {
      let finish!: () => void;
      void inTurn(() => new Promise<void>((resolve) => (finish = resolve)));
      return { finish: () => finish() };
    },
    // What the event bridge does on a drop.
    drop: () => {
      client.isConnected = false;
      noteSlotDisconnect(slotOf(slotId), false);
    },
  };
}

beforeEach(async () => {
  writes = [];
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

describe('with a write to one unit hung', () => {
  it('device.unload answers unconfirmed in time and says to use the unit itself', async () => {
    connect('left').hang();

    const unload = start('device.unload', { slot: 'left' });
    await pass(UNLOAD_ANSWER_MS);

    expect(unload.answer?.read_back).toMatchObject({
      verdict: 'unconfirmed',
      observed_load_state: 'unknown',
      unconfirmed_reason: expect.stringContaining("the unit's own controls") as string,
    });
    expect(writes).toEqual([]);
  });

  it('bilateral.unload names that side and releases the other at once', async () => {
    connect('left').hang();
    connect('right');

    const unload = start('bilateral.unload', { slots: ['left', 'right'] });
    await pass(0);
    expect(writes).toEqual(['unload:right']);
    await pass(UNLOAD_ANSWER_MS);

    expect(unload.answer).toMatchObject({
      ok: false,
      sides: [
        { slot: 'left', verdict: 'unconfirmed', observed_load_state: 'unknown' },
        { slot: 'right', verdict: 'confirmed' },
      ],
    });
  });
});

/** A unit whose write hangs, with an unload already answered as unconfirmed. */
async function heldUnit(answer?: 'confirms' | 'fails') {
  const unit = connect('left', answer);
  const older = unit.hang();
  const unload = start('device.unload', { slot: 'left' });
  await pass(UNLOAD_ANSWER_MS);
  expect(unload.answer).toBeDefined();
  // A second unit beside it was released in the same call (VW-1326).
  writes.length = 0;
  return { ...unit, older };
}

/** Say a weight, and read what the coach is told about it. */
async function sayFifty(): Promise<unknown> {
  const publish = vi.fn();
  const spoken = createWeightFastPath(
    { publish } as never,
    makeVoiceWeight(state, () => undefined),
  );
  await spoken({
    command: { kind: 'absolute', lbs: 50 },
    transcript: 'set it to fifty',
    sttModel: 'synthetic',
    latencyMs: 1,
    audioDurationMs: 1,
  });
  return (publish.mock.calls[0][0] as { meta: unknown }).meta;
}

describe('a side whose release is still queued', () => {
  it('is held until the release itself has finished, not an older write', async () => {
    const unit = connect('left');
    const first = unit.hang();
    const second = unit.hang();
    start('device.unload', { slot: 'left' });
    await pass(UNLOAD_ANSWER_MS);

    first.finish();
    await pass(0);
    expect(loadOf('left')).toBe('unknown');
    expect(isReleaseHeld(slotOf('left'))).toBe(true);

    second.finish();
    await pass(0);
    expect(writes).toEqual(['unload:left']);
    expect(loadOf('left')).toBe('unloaded');
    expect(isReleaseHeld(slotOf('left'))).toBe(false);
  });

  it('is held until the guided-load exit behind the release has finished too', async () => {
    const { hang } = connect('left');
    const client = slotOf('left').client as unknown as Record<string, unknown>;
    client.guidedLoadState = { phase: 'active' };
    const older = hang();
    const unload = start('device.unload', { slot: 'left' });
    await pass(UNLOAD_ANSWER_MS);
    expect(unload.answer?.read_back).toMatchObject({ verdict: 'unconfirmed' });
    // The exit is queued only once the release has finished: hang the queue between the two.
    const between = hang();

    older.finish();
    await pass(0);
    expect(writes).toEqual(['unload:left']);
    expect(isReleaseHeld(slotOf('left'))).toBe(true);
    between.finish();
    await pass(0);
    expect(writes).toEqual(['unload:left', 'exit:left']);
    expect(isReleaseHeld(slotOf('left'))).toBe(false);
  });

  it('stays unknown when the late release fails, even over an older released report', async () => {
    const { older } = await heldUnit('fails');
    (slotOf('left').client as { motorState: string }).motorState = 'unloaded';
    older.finish();
    await pass(0);

    expect(isReleaseHeld(slotOf('left'))).toBe(false);
    expect(loadOf('left')).toBe('unknown');
  });

  it.each([
    ['device.set_weight', { slot: 'left', lbs: 50 }],
    ['set.start', { slot: 'left' }],
    ['bilateral.cascade', { slots: ['left', 'right'] }],
    ['set.start', {}],
    ['slot.swap', {}],
  ])('refuses %s %o before anything is queued', async (name, args) => {
    connect('right');
    const { older } = await heldUnit();

    const refused = await call(name, args);
    expect(refused.code).toBe('RELEASE_PENDING');
    expect(refused.message).toContain('from its own screen either');
    older.finish();
    await pass(0);
    expect(writes).toEqual(['unload:left']);
  });

  it('leaves the other unit usable by name', async () => {
    connect('right');
    await heldUnit();
    expect((await call('device.set_weight', { slot: 'right', lbs: 50 })).code).toBeUndefined();
    expect(writes).toContain('setWeight:right');
  });

  it('answers a second unload at once and queues no second release', async () => {
    const { older } = await heldUnit();
    const again = start('bilateral.unload', { slots: ['left'] });
    await pass(0);
    expect(again.answer).toMatchObject({ ok: false, sides: [{ verdict: 'unconfirmed' }] });
    expect(again.answer?.warning).toContain('Do not load this unit again');
    older.finish();
    await pass(0);
    expect(writes).toEqual(['unload:left']);
  });

  it('refuses a spoken weight', async () => {
    await heldUnit();
    expect(await sayFifty()).toMatchObject({ reason: 'engaged', applied: 'false' });
    expect(writes).toEqual([]);
  });

  it('can be disconnected without waiting on the hung write', async () => {
    await heldUnit();
    Object.assign(slotOf('left').client, {
      connectedDeviceId: 'unit-left',
      getAdapter: () => null,
      dispose: () => undefined,
    });
    const gone = start('device.disconnect', { slot: 'left' });
    await pass(0);
    expect(gone.answer).toEqual({ ok: true });
  });
});

describe('two units on one bar with one side held', () => {
  /** Both sides are in a session on `exerciseId`; no set is open. `left` is the held side. */
  const onExercise = async (exerciseId: string) => {
    connect('right');
    const held = await heldUnit();
    await call('session.start', { slot: 'left', exerciseId });
    await call('session.start', { slot: 'right', exerciseId });
    return held;
  };

  it.each([
    ['set.start', { slot: 'right' }],
    ['device.set_weight', { slot: 'right', lbs: 50 }],
    ['device.start_guided_load', { slot: 'right', targetWeightLbs: 50 }],
  ])('refuses %s on the other side, and names the held one', async (name, args) => {
    await onExercise('vts-bench-press');
    const refused = await call(name, args);
    expect(refused.code).toBe('RELEASE_PENDING');
    expect(refused.message).toContain('`left`');
    expect(refused.message).toContain('one bar');
    expect(writes).toEqual([]);
  });

  it('refuses a spoken weight on the other side', async () => {
    await onExercise('vts-bench-press');
    expect(await sayFifty()).toMatchObject({ reason: 'engaged', applied: 'false' });
    expect(writes).toEqual([]);
  });

  it('refuses a guided load that names the bar lift itself, with no session open', async () => {
    connect('right');
    await heldUnit();
    const args = { slot: 'right', targetWeightLbs: 50, exerciseId: 'vts-squat' };
    expect((await call('device.start_guided_load', args)).code).toBe('RELEASE_PENDING');
  });

  it('keeps two separate handles independent', async () => {
    await onExercise('cable-chest-press');
    expect((await call('set.start', { slot: 'right' })).code).toBeUndefined();
    expect(writes).toEqual(['startRecording:right']);
  });

  it('allows the other side again once the late release has finished', async () => {
    const { older } = await onExercise('vts-bench-press');
    older.finish();
    await pass(0);
    expect((await call('set.start', { slot: 'right' })).code).toBeUndefined();
  });

  it('waits for the other side to finish before it starts a motor', async () => {
    const left = connect('left');
    connect('right');
    await call('session.start', { slot: 'left', exerciseId: 'vts-bench-press' });
    await call('session.start', { slot: 'right', exerciseId: 'vts-bench-press' });
    const older = left.hang();
    start('device.unload', { slot: 'left' });
    const set = start('set.start', { slot: 'right' });
    await pass(1000);
    expect(set.answer).toBeUndefined();
    older.finish();
    await pass(0);
    expect(writes).toEqual(['unload:right', 'unload:left', 'startRecording:right']);
  });
});

describe('a command that starts the motor while an unload is still running', () => {
  const startSet = async () => {
    await call('session.start', { slot: 'left', exerciseId: 'cable-chest-press' });
    const { hang } = connectedLeft;
    const older = hang();
    const unload = start('device.unload', { slot: 'left' });
    const set = start('set.start', { slot: 'left' });
    return { older, unload, set };
  };
  let connectedLeft: QueuedUnit;
  beforeEach(() => {
    connectedLeft = connect('left');
  });

  it('follows the release once it has settled, as it does after any unload', async () => {
    const { older, unload, set } = await startSet();
    await pass(3000);
    expect(set.answer).toBeUndefined();

    older.finish();
    await pass(0);
    expect(unload.answer?.read_back).toMatchObject({ verdict: 'confirmed' });
    expect(set.answer?.code).toBeUndefined();
    expect(set.answer).toBeDefined();
    expect(writes).toEqual(['unload:left', 'startRecording:left']);
  });

  it('waits for every unload, not only the latest, when a later one finishes first', async () => {
    await call('session.start', { slot: 'left', exerciseId: 'cable-chest-press' });
    const client = slotOf('left').client as unknown as Record<string, unknown>;
    const release = client.unloadDevice as () => Promise<void>;
    let settleFirst!: () => void;
    client.unloadDevice = vi
      .fn(release)
      .mockImplementationOnce(() => new Promise<void>((resolve) => (settleFirst = resolve)));
    start('device.unload', { slot: 'left' });
    start('device.unload', { slot: 'left' });
    const set = start('set.start', { slot: 'left' });
    await pass(1000);
    expect(set.answer).toBeUndefined();

    settleFirst();
    await pass(0);
    expect(set.answer).toBeDefined();
    expect(writes).toEqual(['unload:left', 'startRecording:left']);
  });

  it('is refused when the release does not settle in time', async () => {
    const { older, set } = await startSet();
    await pass(UNLOAD_ANSWER_MS);
    expect(set.answer?.code).toBe('RELEASE_PENDING');

    older.finish();
    await pass(0);
    expect(writes).toEqual(['unload:left']);
  });

  it('starts at once with no unload running, and a setter never waits for one', async () => {
    await call('session.start', { slot: 'left', exerciseId: 'cable-chest-press' });
    await call('device.unload', { slot: 'left' });
    expect((await call('set.start', { slot: 'left' })).code).toBeUndefined();
    expect(writes).toEqual(['unload:left', 'startRecording:left']);

    connectedLeft.hang();
    start('device.unload', { slot: 'left' });
    const setWeight = vi.spyOn(slotOf('left').client, 'setWeight');
    start('device.set_weight', { slot: 'left', lbs: 50 });
    await pass(0);
    expect(setWeight).toHaveBeenCalled();
  });
});

describe('a call already running when the release is held', () => {
  it('does not trigger a guided load once its own earlier writes come through', async () => {
    const unit = connect('left');
    const older = unit.hang();
    const guided = start('device.start_guided_load', { slot: 'left', targetWeightLbs: 50 });
    await pass(0);
    const between = unit.hang();
    start('device.unload', { slot: 'left' });
    await pass(UNLOAD_ANSWER_MS);

    older.finish();
    await pass(0);
    expect(guided.answer?.code).toBe('RELEASE_PENDING');
    between.finish();
    await pass(0);
    expect(writes).not.toContain('startGuidedLoad:left');
  });

  it.each([
    ['still running', 0],
    ['held', UNLOAD_ANSWER_MS],
  ])('does not start the motor for a waiting set while a later unload is %s', async (_, ms) => {
    const unit = connect('left');
    await call('session.start', { slot: 'left', exerciseId: 'cable-chest-press' });
    let stopped!: () => void;
    slotOf('left').releaseInFlight = new Promise<void>((resolve) => (stopped = resolve));
    unit.hang();
    const set = start('set.start', { slot: 'left' });
    await pass(0);
    start('device.unload', { slot: 'left' });
    await pass(ms);

    stopped();
    await pass(0);
    expect(set.answer?.code).toBe('RELEASE_PENDING');
    expect(writes).not.toContain('startRecording:left');
  });
});

it('refuses a slot swap while an unload is still running on either side', async () => {
  const left = connect('left');
  connect('right');
  // A swap wires the event bridge to each client, so every listener the bridge asks for must exist.
  for (const slotId of ['left', 'right']) {
    slotOf(slotId).client = new Proxy(slotOf(slotId).client, {
      get: (target, key) =>
        key in target ? (Reflect.get(target, key) as unknown) : () => () => undefined,
    });
    Object.assign(slotOf(slotId).client, { connectedDeviceId: null });
  }
  const [leftClient, rightClient] = [slotOf('left').client, slotOf('right').client];
  const older = left.hang();
  start('device.unload', { slot: 'left' });
  await pass(1000);
  expect(() => swapSlots(state)).toThrow('has not ended');
  expect((await call('slot.swap')).code).toBe('RELEASE_PENDING');
  expect(slotOf('left').client).toBe(leftClient);
  expect(slotOf('right').client).toBe(rightClient);

  await pass(UNLOAD_ANSWER_MS);
  expect(isReleaseHeld(slotOf('left'))).toBe(true);
  expect(isReleaseHeld(slotOf('right'))).toBe(false);
  older.finish();
});

describe('a link drop', () => {
  it('ends the hold, leaves the load unknown, and a late result does not settle it', async () => {
    const { older, drop } = await heldUnit();
    drop();
    expect(isReleaseHeld(slotOf('left'))).toBe(false);
    expect(loadOf('left')).toBe('unknown');
    (slotOf('left').client as { isConnected: boolean }).isConnected = true;
    (slotOf('left').client as { motorState: string }).motorState = 'unknown';
    expect(loadOf('left')).toBe('unknown');
    // A hold that belongs to the new connection must outlive the old connection's result.
    const next = { running: 1, held: true, exitOwed: false, answered: Promise.resolve() };
    slotOf('left').unloadHold = next;
    older.finish();
    await pass(0);
    expect(slotOf('left').unloadHold).toBe(next);
  });

  /** Run a tool on the SDK's own mock device, which takes its time to scan and connect. */
  const settled = async (name: string, args: object = {}): Promise<Payload> => {
    const work = call(name, args);
    await pass(30_000);
    return work;
  };

  it.each([
    ['already answered', 'left', 'left', UNLOAD_ANSWER_MS],
    ['already answered', 'left', 'right', UNLOAD_ANSWER_MS],
    ['already answered', 'primary', 'primary', UNLOAD_ANSWER_MS],
    ['not answered yet', 'left', 'left', 1000],
    ['not answered yet', 'primary', 'primary', 1000],
  ])(
    'keeps the exit owed through a real disconnect, unload %s, from %s to %s',
    async (_, from, backOn, ms) => {
      await settled('device.scan');
      const deviceId = state.manager.devices[0].id;
      await settled('device.connect', { deviceId, slot: from });
      const before = slotOf(from).client;
      Object.assign(before, { _guidedLoadState: { phase: 'active' } });
      const hung: (() => void)[] = [];
      vi.spyOn(before.getAdapter()!, 'write').mockImplementation(
        () => new Promise((resolve) => hung.push(resolve)),
      );
      start('device.unload', { slot: from });
      await pass(ms);

      if (ms < UNLOAD_ANSWER_MS) await state.manager.disconnect(deviceId);
      expect(await settled('device.disconnect', { slot: from })).toEqual({ ok: true });
      expect(state.slots.has(from)).toBe(from === 'primary');
      await settled('device.scan');
      await settled('device.connect', { deviceId, slot: backOn });

      const after = slotOf(backOn).client;
      expect(after).not.toBe(before);
      expect(loadOf(backOn)).not.toBe('unloaded');
      expect(slotOf(backOn).loadUncertainty?.flowMayRun).toBe(true);
      // The old link's write ends only now, and says nothing about the new one.
      expect(hung.length).toBeGreaterThan(0);
      hung.forEach((end) => end());
      await pass(1000);
      expect(loadOf(backOn)).not.toBe('unloaded');
      expect(slotOf(backOn).loadUncertainty?.flowMayRun).toBe(true);
      const exit = vi.spyOn(after, 'exitGuidedLoad');
      await settled('device.unload', { slot: backOn });
      expect(exit).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps the doubt about a held unit whose slot goes with no drop reported', async () => {
    const unit = connect('left');
    unit.hang();
    const { client } = slotOf('left');
    client.guidedLoadState.phase = 'active';
    Object.assign(client, { connectedDeviceId: 'unit-a' });
    start('device.unload', { slot: 'left' });
    await pass(UNLOAD_ANSWER_MS);

    removeSlot(state, 'left');

    expect(state.stowedLoadMarks?.get('unit-a')).toMatchObject({ flowMayRun: true });
  });

  it('before the deadline starts no hold on the next connection', async () => {
    const unit = connect('left');
    unit.hang();
    start('device.unload', { slot: 'left' });
    await pass(UNLOAD_ANSWER_MS - 1);
    unit.drop();
    (slotOf('left').client as { isConnected: boolean }).isConnected = true;
    await pass(1);
    expect(isReleaseHeld(slotOf('left'))).toBe(false);
  });
});

it('a reconnect gets a new client and link, and does not read released', async () => {
  /** The mock device takes its own time to scan and connect. */
  const soon = async <T>(work: Promise<T>): Promise<T> => {
    await pass(30_000);
    return work;
  };
  const [device] = await soon(state.manager.scan());
  const before = await soon(state.manager.connect(device));
  const oldLink = before.getAdapter();
  await soon(state.manager.disconnect(device.id));
  const [again] = await soon(state.manager.scan());
  const after = await soon(state.manager.connect(again));

  expect(after).not.toBe(before);
  expect(after.getAdapter()).not.toBe(oldLink);
  await expect(before.unloadDevice()).rejects.toThrow();
  createSlot(state, 'left', after);
  // The mock reports an engaged motor as it connects; what matters is that nothing reads clean.
  expect(loadOf('left')).not.toBe('unloaded');
});

it('every device command is either refused on a held slot or known to be safe there', () => {
  const allowed = [...coach.placeholders.keys()].filter(
    (name) => isDeviceCommand(name as WriteToolName) && !LOAD_COMMANDS.has(name as WriteToolName),
  );
  expect(allowed.sort()).toEqual(
    [
      'bilateral.unload',
      'device.connect',
      'device.disconnect',
      'device.exit_guided_load',
      'device.scan',
      'device.set_passive_scan',
      'device.unload',
      'session.checkin',
      'session.end',
      'session.mark_kind',
      'session.set_exercise',
      'session.set_lifter',
      'session.start',
      'set.end',
      'slot.bind',
      'slot.unbind',
    ].sort(),
  );
});

describe('VW-1202: the other paths, with a write to the left unit hung', () => {
  const onlyRight = ['unload:right'];

  /** Say "stop" with both units connected and warranted. */
  const sayStop = () => {
    const spoken = vi.fn();
    const events: { meta: Record<string, string>; content: string }[] = [];
    const safety = { ...makeVoiceSafety(state), speakAck: spoken };
    void runSafetyFastPath({ publish: (event) => void events.push(event as never) }, safety, {
      matchedPhrase: 'stop',
      transcript: 'stop',
      sttModel: 'tiny.en',
      latencyMs: 1,
      audioDurationMs: 1,
    });
    return { spoken, events };
  };

  it('the spoken stop replies in time, names the side, and releases the other at once', async () => {
    connect('left').hang();
    connect('right');
    const { spoken, events } = sayStop();
    await pass(0);
    expect(writes).toEqual(onlyRight);

    await pass(STOP_REPLY_MS);
    expect(spoken.mock.calls).toEqual([[unconfirmedStopAck(['left'])]]);
    expect(unconfirmedStopAck(['left'])).toContain("Not confirmed: left. Use the unit's own");

    await pass(UNLOAD_ANSWER_MS);
    expect(events.map(({ meta }) => [meta.slot, meta.unloaded])).toEqual([
      ['left', 'unconfirmed'],
      ['right', 'true'],
    ]);
    expect(events[0].content).toContain('Do not load this unit again');
    expect(spoken).toHaveBeenCalledTimes(1);
    expect(isReleaseHeld(slotOf('left'))).toBe(true);
  });

  it.each([
    ['left', 'hung'],
    ['right', 'released'],
  ])('the spoken stop still reports both when %s, the %s side, goes away', async (gone) => {
    connect('left').hang();
    connect('right');
    const { events } = sayStop();
    await pass(STOP_REPLY_MS);
    removeSlot(state, gone);
    await pass(UNLOAD_ANSWER_MS);
    expect(events.map(({ meta }) => [meta.slot, meta.unloaded])).toEqual([
      ['left', 'unconfirmed'],
      ['right', 'true'],
    ]);
  });

  it('a set.end stop that is confirmed late leaves no release open', async () => {
    const unit = connect('left');
    const client = slotOf('left').client as unknown as Record<string, unknown>;
    await call('session.start', { slot: 'left', exerciseId: 'cable-chest-press' });
    await call('set.start', { slot: 'left' });
    Object.assign(client, { isRecording: true, endSet: client.unloadDevice });
    slotOf('left').cableRest = { stillSince: Date.now() - 60_000, lastFrameAt: Date.now() };
    const older = unit.hang();
    start('set.end', { slot: 'left' });
    await pass(UNLOAD_ANSWER_MS);
    expect(slotOf('left').motorRelease?.status).toBe('unconfirmed');

    older.finish();
    await pass(0);
    expect(loadOf('left')).toBe('unloaded');
    expect(slotOf('left').motorRelease).toBeUndefined();
  });

  it('the spoken stop does not wait out its limit once every side has answered', async () => {
    connect('left');
    connect('right');
    const { spoken } = sayStop();
    await pass(0);
    expect(spoken).toHaveBeenCalledTimes(1);
    expect(spoken.mock.calls[0][0]).toContain('off.');
  });

  it('set.end answers in time, and the set is saved', async () => {
    const unit = connect('left');
    const client = slotOf('left').client as unknown as Record<string, unknown>;
    await call('session.start', { slot: 'left', exerciseId: 'cable-chest-press' });
    await call('set.start', { slot: 'left' });
    client.isRecording = true;
    client.endSet = client.unloadDevice;
    // The cable is at rest, so the stop goes out at once instead of waiting for the lifter.
    slotOf('left').cableRest = { stillSince: Date.now() - 60_000, lastFrameAt: Date.now() };
    unit.hang();

    const ended = start('set.end', { slot: 'left' });
    await pass(UNLOAD_ANSWER_MS);
    expect(ended.answer).toMatchObject({ ok: true, motor_stop: 'unconfirmed' });
    expect(ended.answer?.motor_stop_note).toContain('Do not load this unit again');
    expect(isReleaseHeld(slotOf('left'))).toBe(true);
  });

  it.each(['active', 'timeout'])(
    'device.exit_guided_load answers in time from phase %s',
    async (phase) => {
      const unit = connect('left');
      Object.assign(slotOf('left').client, { guidedLoadState: { phase } });
      const older = unit.hang();
      const exit = start('device.exit_guided_load', { slot: 'left' });
      await pass(UNLOAD_ANSWER_MS);
      expect(exit.answer?.read_back).toMatchObject({
        verdict: 'unconfirmed',
        unconfirmed_reason: expect.stringContaining('Do not load this unit again') as string,
      });

      older.finish();
      await pass(0);
      expect(writes.at(-1)).toBe('exit:left');
      expect(isReleaseHeld(slotOf('left'))).toBe(false);
    },
  );

  it.each<[string, object]>([
    ['device.unload', { slot: 'left' }],
    ['device.exit_guided_load', { slot: 'left' }],
    ['a spoken stop', {}],
  ])('%s behind a held set.end still ends the guided load', async (name, args) => {
    const unit = connect('left');
    const client = slotOf('left').client as unknown as Record<string, unknown>;
    await call('session.start', { slot: 'left', exerciseId: 'cable-chest-press' });
    await call('set.start', { slot: 'left' });
    Object.assign(client, { isRecording: true, endSet: client.unloadDevice });
    client.guidedLoadState = { phase: 'active' };
    slotOf('left').cableRest = { stillSince: Date.now() - 60_000, lastFrameAt: Date.now() };
    const older = unit.hang();
    start('set.end', { slot: 'left' });
    await pass(UNLOAD_ANSWER_MS);
    expect(isReleaseHeld(slotOf('left'))).toBe(true);

    if (name === 'a spoken stop') sayStop();
    else {
      const asked = start(name, args);
      await pass(0);
      expect(asked.answer?.read_back).toMatchObject({ verdict: 'unconfirmed' });
    }
    await pass(0);
    writes.length = 0;
    older.finish();
    await pass(0);

    expect(writes.filter((write) => write === 'exit:left')).toHaveLength(1);
    expect(isReleaseHeld(slotOf('left'))).toBe(false);
    expect(loadOf('left')).toBe('unloaded');
  });

  it('calling off a pair answers in time and does not hold up the other side', async () => {
    connect('left').hang();
    connect('right');
    const seen: { sides?: CalledOffSide[] } = {};
    void callOffPair(state, [bindUnit(slotOf('left')), bindUnit(slotOf('right'))]).then(
      (sides) => (seen.sides = sides),
    );
    await pass(0);
    expect(writes).toEqual(['unload:right', 'exit:right']);
    await pass(UNLOAD_ANSWER_MS);
    expect(seen.sides).toMatchObject([
      { slot: 'left', release: 'unconfirmed', flow_end: 'failed', load_state: 'unknown' },
      { slot: 'right', release: 'confirmed', flow_end: 'sent', load_state: 'unloaded' },
    ]);
  });

  it('a hung trigger calls off the armed side in time, and its own late trigger is ended', async () => {
    const left = connect('left');
    connect('right');
    // As in the SDK: the target weight, then the trigger once that write has settled.
    for (const slotId of ['left', 'right']) {
      const client = slotOf(slotId).client as unknown as Record<string, () => Promise<unknown>>;
      const [weight, trigger] = [client.setWeight, client.startGuidedLoad];
      client.startGuidedLoad = async () => {
        await weight();
        await trigger();
        Object.assign(client, { guidedLoadState: { phase: 'armed' } });
      };
    }
    let older!: { finish: () => void };
    const deps = {
      prepare: async (input: { slot?: string }) => () => {
        if (input.slot === 'left') older = left.hang();
        return slotOf(input.slot!).client.startGuidedLoad({} as never);
      },
      fencePoll: () => Promise.resolve(),
      checkLoadLimit: () => undefined,
    };
    const seen: { report?: unknown } = {};
    const input = { targetWeightLbs: 50 } as never;
    void startPairedGuidedLoad(state, input, deps as never).then((r) => (seen.report = r));
    await pass(TRIGGER_ANSWER_MS);
    expect(writes).toEqual([
      'setWeight:right',
      'startGuidedLoad:right',
      'unload:right',
      'exit:right',
    ]);
    await pass(UNLOAD_ANSWER_MS);
    expect(seen.report).toMatchObject({ ok: false, reason: 'trigger_rejected' });

    writes.length = 0;
    older.finish();
    await pass(0);
    expect(writes).toContain('startGuidedLoad:left');
    expect(writes.at(-1)).toBe('exit:left');
  });
});

describe('a handover with a write to one unit hung', () => {
  let next: ClientConnection;

  /** The call's answer on the client that wants the lease, or `undefined` while it has none. */
  function onNext(name: string, args: object = {}): { answer: Payload | undefined } {
    const seen: { answer: Payload | undefined } = { answer: undefined };
    void call(name, args, next).then((answer) => (seen.answer = answer));
    return seen;
  }

  const sideOf = (answer: Payload | undefined, slotId: string) =>
    (answer?.surrender as Payload[] | undefined)?.find((side) => side.slotId === slotId);

  beforeEach(() => {
    next = createClientConnection('next', { debugTools: 'off' });
    next.activate(state);
    state.lease.tryAcquire('coach');
  });

  it('a forced takeover ends in time, and names the side that may be loaded', async () => {
    connect('left').hang();
    connect('right');

    const takeover = onNext('system.lease_acquire', { force: true });
    await pass(0);
    expect(writes).toEqual(['unload:right']);
    await pass(UNLOAD_ANSWER_MS);

    expect(takeover.answer).toMatchObject({ acquired: true, takenFrom: 'coach' });
    expect(takeover.answer?.warning).toContain('may still be loaded');
    expect(sideOf(takeover.answer, 'right')).toMatchObject({ unloaded: true });
    expect(sideOf(takeover.answer, 'left')).toMatchObject({
      unloaded: false,
      error: expect.stringContaining("the unit's own controls") as string,
    });
    expect((await call('device.set_weight', { slot: 'right', lbs: 20 }, next)).code).toBe(
      undefined,
    );
    expect(writes).toContain('setWeight:right');
    expect((await call('device.set_weight', { slot: 'left', lbs: 20 }, next)).code).toBe(
      'RELEASE_PENDING',
    );
  });

  it('with no side released it is refused in time, and the holder can go on', async () => {
    const unit = connect('left');
    const older = unit.hang();

    const takeover = onNext('system.lease_acquire', { force: true });
    await pass(UNLOAD_ANSWER_MS);

    expect(takeover.answer).toMatchObject({ acquired: false, forced: true });
    expect(takeover.answer?.warning).toContain('THE CABLE MAY STILL BE LOADED');
    expect(state.lease.isTransferring()).toBe(false);
    expect(state.lease.isHeldBy('coach')).toBe(true);
    older.finish();
    await pass(0);
    expect((await call('device.set_weight', { slot: 'left', lbs: 20 })).code).toBe(undefined);
  });

  it('acceptLoadedDevice moves the lease, and the held side stays refused to its new holder', async () => {
    const older = connect('left').hang();

    const takeover = onNext('system.lease_acquire', { force: true, acceptLoadedDevice: true });
    await pass(UNLOAD_ANSWER_MS);

    expect(takeover.answer).toMatchObject({ acquired: true, takenFrom: 'coach' });
    const refused = await call('device.set_weight', { slot: 'left', lbs: 20 }, next);
    expect(refused.code).toBe('RELEASE_PENDING');
    older.finish();
    await pass(0);
    expect((await call('device.set_weight', { slot: 'left', lbs: 20 }, next)).code).toBe(undefined);
    expect(writes).toEqual(['unload:left', 'setWeight:left']);
  });

  it('a takeover asked again while the side is held answers at once and queues nothing', async () => {
    const older = connect('left').hang();
    onNext('system.lease_acquire', { force: true });
    await pass(UNLOAD_ANSWER_MS);

    const again = onNext('system.lease_acquire', { force: true });
    await pass(0);

    expect(again.answer).toMatchObject({ acquired: false });
    older.finish();
    await pass(0);
    expect(writes).toEqual(['unload:left']);
  });

  describe('that is a set.start', () => {
    async function hungSetStart() {
      const unit = connect('left');
      await call('session.start', { slot: 'left', exerciseId: 'cable-chest-press' });
      const older = unit.hang();
      const setStart = start('set.start', { slot: 'left' });
      await pass(0);
      return { older, setStart };
    }

    it('the takeover is refused in time, and says the side may be loaded', async () => {
      const { older } = await hungSetStart();

      const takeover = onNext('system.lease_acquire', { force: true });
      await pass(SET_START_SETTLE_MS + UNLOAD_ANSWER_MS);

      expect(takeover.answer).toMatchObject({ acquired: false, forced: true });
      expect(takeover.answer?.warning).toContain('may still be loaded');
      expect(state.lease.isTransferring()).toBe(false);
      older.finish();
      await pass(0);
      expect(writes).toEqual(['startRecording:left', 'unload:left']);
    });

    it('acceptLoadedDevice still moves the lease, and the late start opens no set', async () => {
      const { older, setStart } = await hungSetStart();

      const takeover = onNext('system.lease_acquire', { force: true, acceptLoadedDevice: true });
      await pass(SET_START_SETTLE_MS + UNLOAD_ANSWER_MS);

      expect(takeover.answer).toMatchObject({ acquired: true, takenFrom: 'coach' });
      expect(sideOf(takeover.answer, 'left')).toMatchObject({ unloaded: false });
      older.finish();
      await pass(0);
      expect(setStart.answer?.code).toBe('LEASE_LOST');
      expect(slotOf('left').live.set).toBeUndefined();
      expect(writes).toEqual(['startRecording:left', 'unload:left']);
      expect(loadOf('left')).toBe('unloaded');
    });
  });

  it('a set.start still waiting to begin does not start the motor after the takeover', async () => {
    connect('left');
    await call('session.start', { slot: 'left', exerciseId: 'cable-chest-press' });
    const setUp = vi.fn(async () => undefined);
    Object.assign(slotOf('left').client, { recordingState: 'idle', prepareRecording: setUp });
    let release!: () => void;
    slotOf('left').releaseInFlight = new Promise((resolve) => (release = resolve));
    const setStart = start('set.start', { slot: 'left' });
    await pass(0);

    const takeover = onNext('system.lease_acquire', { force: true, acceptLoadedDevice: true });
    await pass(SET_START_SETTLE_MS + UNLOAD_ANSWER_MS);
    expect(takeover.answer).toMatchObject({ acquired: true });
    release();
    await pass(0);

    expect(setStart.answer?.code).toBe('LEASE_LOST');
    expect(setUp).not.toHaveBeenCalled();
    expect(writes).toEqual(['unload:left']);
  });

  it('a reset of the primary slot ends a start still on its old client', () => {
    beginSetStart(slotOf('primary'));

    resetPrimarySlot(state);

    expect(slotOf('primary').setStartInFlight).toBe(false);
  });

  it('a set.start cut off by a drop does not block the next connection', async () => {
    const settled = async (name: string, args: object = {}): Promise<Payload> => {
      const work = call(name, args);
      await pass(30_000);
      return work;
    };
    await settled('device.scan');
    const deviceId = state.manager.devices[0].id;
    await settled('device.connect', { deviceId });
    // Not `settled`: with a session open the mock unit soon starts lifting on its own.
    start('session.start', { exerciseId: 'cable-chest-press' });
    await pass(100);
    const adapter = slotOf('primary').client.getAdapter()!;
    vi.spyOn(adapter, 'write').mockImplementation(() => new Promise(() => {}));
    start('set.start');
    await pass(0);
    expect(slotOf('primary').setStartInFlight).toBe(true);

    await adapter.disconnect();
    expect(slotOf('primary').setStartInFlight).toBe(false);
    await settled('device.scan');
    await settled('device.connect', { deviceId });
    start('session.start', { exerciseId: 'cable-chest-press' });
    await pass(100);
    const next = start('set.start');
    await pass(1000);
    expect(next.answer).toHaveProperty('setId');
  });

  it('lease_release and a client that goes away let go in time', async () => {
    const older = connect('left').hang();

    const release = start('system.lease_release');
    await pass(UNLOAD_ANSWER_MS);
    expect(release.answer).toMatchObject({ released: true });
    expect(release.answer?.warning).toContain('may still be loaded');
    older.finish();
    await pass(0);

    state.lease.tryAcquire('coach');
    (slotOf('left').client as { motorState: string }).motorState = 'engaged';
    connect('right').hang();
    let closed = false;
    void coach.close(state).then(() => (closed = true));
    await pass(UNLOAD_ANSWER_MS);
    expect(closed).toBe(true);
    expect(state.lease.peek()).toBeNull();
    expect(state.lease.isTransferring()).toBe(false);
  });
});
