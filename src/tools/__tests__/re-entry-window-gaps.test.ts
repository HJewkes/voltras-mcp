// The return window's two gaps (VW-1024): a unit already in Isokinetic or Isometric, set on its
// own screen, must not start a set, and a change into Isometric is refused like a max test. A set
// the server did not start is recorded as usual and the coach is told once.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { seedTrainingDay } from '../../__tests__/fixtures/training-day.js';
import type { LiveState as LiveStateType } from '../../state/live-state.js';
import type { ServerState } from '../../state/server-state.js';
import { openTestStore, type SessionStore } from '../../store/__tests__/open-test-store.js';

vi.mock('@voltras/node-sdk', () => {
  class FakeVoltraSDKError extends Error {
    readonly code: string;
    constructor(message: string, code: string) {
      super(message);
      this.code = code;
    }
  }
  return {
    VoltraSDKError: FakeVoltraSDKError,
    TrainingMode: { Idle: 0, WeightTraining: 1, Damper: 4, Isokinetic: 7, Isometric: 8 },
    TrainingModeNames: {
      0: 'Idle',
      1: 'WeightTraining',
      4: 'Damper',
      7: 'Isokinetic',
      8: 'Isometric',
    },
  };
});

vi.mock('../../state/event-bridge.js', () => ({ wireBridgeForSlot: vi.fn(() => vi.fn()) }));

const { LiveState } = await import('../../state/live-state.js');
const { ModeRevertGuard } = await import('../../state/mode-revert-guard.js');
const { SetWatchdog } = await import('../../state/set-watchdog.js');
const { RestTimerRegistry } = await import('../../state/rest-timer.js');
const { onSetStarted } = await import('../../state/set-start-seam.js');
const { registerDeviceTools } = await import('../device-tools.js');
const { registerSetTools } = await import('../set-tools.js');
const { CORE_TOOL_NAMES } = await import('../../tool-registry.js');

type Callback = (args: unknown) => Promise<{ content: { text: string }[]; isError?: boolean }>;
type Spy = ReturnType<typeof vi.fn>;

const WINDOW_ENDS_ON = '2026-10-13';
const GUEST = 'Jordan';
const SLOTS = ['primary', 'secondary'] as const;
const CASCADE_ARGS = {
  mode: 'Isometric',
  weightLbs: 50,
  eccentricOverloadLbs: 0,
  chainsLbs: 0,
  slots: [...SLOTS],
};

interface Published {
  meta: Record<string, string>;
  content: string;
}

let store: SessionStore;
let callbacks: Map<string, Callback>;
let lives: Map<string, LiveStateType>;
let clients: Map<string, Record<string, Spy | boolean | object>>;
let published: Published[];
let state: ServerState;

function fakeClient(): Record<string, Spy | boolean | object> {
  const write = (): Spy => vi.fn(async () => undefined);
  return {
    isConnected: true,
    isRowingActive: false,
    guidedLoadState: { phase: 'idle' },
    recordingState: 'ready',
    startRecording: write(),
    endSet: write(),
    unloadDevice: write(),
    setMode: write(),
    setWeight: write(),
    setEccentric: write(),
    setChains: write(),
  };
}

function registerTools(): void {
  lives = new Map(SLOTS.map((id) => [id, new LiveState()]));
  clients = new Map(SLOTS.map((id) => [id, fakeClient()]));
  published = [];
  const channels = {
    publish: (event: Published) => published.push(event),
    forSlot: () => channels,
  };
  state = {
    config: { adapter: 'mock', mountRatingLbs: undefined, restTimer: 'off' },
    store,
    lease: { generation: () => 0, isTransferring: () => false },
    channels,
    slots: new Map(
      SLOTS.map((slotId) => [
        slotId,
        {
          slotId,
          client: clients.get(slotId),
          live: lives.get(slotId),
          modeRevertGuard: new ModeRevertGuard(),
        },
      ]),
    ),
    setStartDeviceSnapshots: new Map(),
    lastSetEndedAtMs: new Map(),
    setWatchdog: new SetWatchdog(),
    restTimers: new RestTimerRegistry(),
    slotBindings: { get: () => null },
  } as unknown as ServerState;
  callbacks = new Map();
  const placeholders = new Map(
    CORE_TOOL_NAMES.map((name) => [
      name,
      { update: (u: { callback: Callback }) => callbacks.set(name, u.callback), remove: () => {} },
    ]),
  );
  registerDeviceTools({} as never, state, placeholders as never);
  registerSetTools({} as never, state, placeholders as never);
}

async function call(name: string, args: unknown): Promise<Record<string, unknown>> {
  const result = await callbacks.get(name)!(args);
  return { isError: result.isError, ...(JSON.parse(result.content[0].text) as object) };
}

async function trainOn(id: string, day: string, lifter?: string): Promise<void> {
  const startedAt = `${day}T12:00:00.000Z`;
  await seedTrainingDay(store, { id, startedAt, endedAt: startedAt, ...(lifter && { lifter }) });
}

/** A 60-day break closed on 2026-09-30, opening a two-week window. */
async function seedMediumReturn(lifter?: string): Promise<void> {
  const who = lifter ?? 'owner';
  await trainOn(`s-before-${who}`, '2026-08-01', lifter);
  await trainOn(`s-back-${who}`, '2026-09-30', lifter);
}

async function seedSteadyTraining(lifter?: string): Promise<void> {
  const who = lifter ?? 'owner';
  await trainOn(`s-steady-a-${who}`, '2026-09-27', lifter);
  await trainOn(`s-steady-b-${who}`, '2026-09-30', lifter);
}

/** A live session on `slotId` in `mode`, with its row stored; no working set, so no training day. */
async function openSession(slotId: string, mode?: string, lifter?: string): Promise<void> {
  const sessionId = `live-${slotId}`;
  const startedAt = new Date().toISOString();
  await store.putSession({ id: sessionId, startedAt, kind: 'training' });
  const live = lives.get(slotId)!;
  live.startSession({
    sessionId,
    startedAt,
    setIds: [],
    status: 'active',
    ...(lifter && { lifter }),
  });
  if (mode !== undefined) live.applySettings({ trainingMode: mode as never });
}

/** The set auto-arm opens on the lifter's own reps: installed, then announced through the seam. */
async function armAutoSet(slotId: string): Promise<string> {
  const live = lives.get(slotId)!;
  const setId = `auto-${slotId}`;
  live.startSet({
    setId,
    sessionId: live.session!.sessionId,
    startedAt: new Date().toISOString(),
    reps: [],
    status: 'active',
    autoCreatedBy: 'idle_rep',
  });
  state.setStartDeviceSnapshots.set(setId, live.snapshotDevice());
  await onSetStarted(state, { slotId, setId });
  return setId;
}

function startRecordings(slotId: string): number {
  return (clients.get(slotId)!.startRecording as Spy).mock.calls.length;
}

function windowNotes(): Published[] {
  return published.filter((event) => event.meta.event_type === 'return_window_set');
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-03T12:00:00.000Z'));
  store = openTestStore();
  registerTools();
});

afterEach(async () => {
  vi.useRealTimers();
  await store.close();
});

describe('set.start on a unit already in a held mode, inside the window', () => {
  it.each(['Isokinetic', 'Isometric'])('refuses in %s before the motor engages', async (mode) => {
    await seedMediumReturn();
    await openSession('primary', mode);

    const result = await call('set.start', {});

    expect(result.code).toBe('RE_ENTRY_WINDOW');
    expect(result.message).toContain(WINDOW_ENDS_ON);
    expect(startRecordings('primary')).toBe(0);
    expect(lives.get('primary')!.set).toBeUndefined();
  });

  it('starts neither side of a paired start', async () => {
    await seedMediumReturn();
    for (const slot of SLOTS) await openSession(slot, 'Isokinetic');

    const results = await Promise.all(SLOTS.map((slot) => call('set.start', { slot })));

    expect(results.map((result) => result.code)).toEqual(['RE_ENTRY_WINDOW', 'RE_ENTRY_WINDOW']);
    expect(SLOTS.map(startRecordings)).toEqual([0, 0]);
  });

  it('starts a set in WeightTraining', async () => {
    await seedMediumReturn();
    await openSession('primary', 'WeightTraining');

    const result = await call('set.start', {});

    expect(result.isError).toBeUndefined();
    expect(startRecordings('primary')).toBe(1);
  });

  it('starts a set when the live mode is not known yet', async () => {
    await seedMediumReturn();
    await openSession('primary');

    const result = await call('set.start', {});

    expect(result.isError).toBeUndefined();
    expect(startRecordings('primary')).toBe(1);
  });

  it("starts a guest's set by the guest's own days, as the other guards do", async () => {
    await seedMediumReturn();
    await seedSteadyTraining(GUEST);
    await openSession('primary', 'Isokinetic', GUEST);

    const result = await call('set.start', {});

    expect(result.isError).toBeUndefined();
    expect(startRecordings('primary')).toBe(1);
  });
});

describe('set.start outside a window', () => {
  it.each(['Isokinetic', 'Isometric'])('starts a set in %s', async (mode) => {
    await seedSteadyTraining();
    await openSession('primary', mode);

    const result = await call('set.start', {});

    expect(result.isError).toBeUndefined();
    expect(startRecordings('primary')).toBe(1);
  });
});

describe('a change into Isometric inside the window', () => {
  it('refuses device.set_mode before any device write', async () => {
    await seedMediumReturn();

    const result = await call('device.set_mode', { mode: 'Isometric' });

    expect(result.code).toBe('RE_ENTRY_WINDOW');
    expect(result.message).toContain(WINDOW_ENDS_ON);
    expect(clients.get('primary')!.setMode).not.toHaveBeenCalled();
  });

  it('refuses bilateral.cascade with neither side written', async () => {
    await seedMediumReturn();

    const result = await call('bilateral.cascade', CASCADE_ARGS);

    expect(result.code).toBe('RE_ENTRY_WINDOW');
    for (const slot of SLOTS) expect(clients.get(slot)!.setMode).not.toHaveBeenCalled();
  });

  it('is written outside a window', async () => {
    await seedSteadyTraining();

    const result = await call('device.set_mode', { mode: 'Isometric' });

    expect(result.isError).toBeUndefined();
    expect(clients.get('primary')!.setMode).toHaveBeenCalledWith(8);
  });
});

describe('leaving a held mode inside the window', () => {
  it.each(['Isokinetic', 'Isometric'])('writes WeightTraining from %s', async (mode) => {
    await seedMediumReturn();
    await openSession('primary', mode);

    const result = await call('device.set_mode', { mode: 'WeightTraining' });

    expect(result.isError).toBeUndefined();
    expect(clients.get('primary')!.setMode).toHaveBeenCalledWith(1);
  });
});

describe('a set the server did not start, in Isokinetic inside the window', () => {
  it('is recorded and the coach is told once', async () => {
    await seedMediumReturn();
    await openSession('primary', 'Isokinetic');

    const setId = await armAutoSet('primary');

    expect(lives.get('primary')!.set?.setId).toBe(setId);
    expect(windowNotes()).toHaveLength(1);
    expect(JSON.parse(windowNotes()[0].content)).toMatchObject({
      set_id: setId,
      mode: 'Isokinetic',
      window_ends_on: WINDOW_ENDS_ON,
    });
  });

  it('says nothing outside a window', async () => {
    await seedSteadyTraining();
    await openSession('primary', 'Isokinetic');

    await armAutoSet('primary');

    expect(windowNotes()).toEqual([]);
  });

  it('ends through set.end', async () => {
    await seedMediumReturn();
    await openSession('primary', 'Isokinetic');
    const setId = await armAutoSet('primary');

    const result = await call('set.end', {});

    expect(result.isError).toBeUndefined();
    expect(lives.get('primary')!.set).toBeUndefined();
    expect(await store.getSet(setId)).toBeDefined();
  });

  it('unloads through device.unload', async () => {
    await seedMediumReturn();
    await openSession('primary', 'Isokinetic');
    await armAutoSet('primary');

    const result = await call('device.unload', {});

    expect(result.isError).toBeUndefined();
    expect(clients.get('primary')!.unloadDevice).toHaveBeenCalledTimes(1);
  });
});
