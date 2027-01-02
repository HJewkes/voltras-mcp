// VW-1216: `device.start_guided_load` is several writes. A `slot.swap`, or a new
// connection on the slot, in a gap between two of them must not send a later one
// to another unit. Real tool handlers and event bridge, synthetic units.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Write = 'mode' | 'unload' | 'trigger' | 'exit';

/** Every `on*` subscription is a no-op, except the ones a test drives. */
class FakeUnit {
  isConnected = true;
  connectionState = 'connected';
  isRecording = false;
  isRowingActive = false;
  hasConfirmedState = true;
  motorState = 'unloaded';
  settings: Record<string, unknown> = {};
  guidedLoadState = { phase: 'idle', countdownRemainingMs: null, fitnessModeRaw: null };
  readonly writes: Write[] = [];
  /** Writes of these kinds go out and then fail. */
  readonly failing = new Set<Write>();
  /** Writes of these kinds stay in flight until released. */
  private readonly held = new Map<Write, Promise<void>>();
  private readonly guidedListeners = new Set<(state: unknown) => void>();

  constructor(readonly connectedDeviceId: string) {}

  hold(kind: Write): () => void {
    const { promise, resolve } = Promise.withResolvers<void>();
    this.held.set(kind, promise);
    return resolve;
  }
  /** As in the SDK: with no link the write is refused before it goes out. */
  private async write(kind: Write): Promise<void> {
    if (!this.isConnected) throw new Error('not connected');
    this.writes.push(kind);
    await this.held.get(kind);
    if (this.failing.has(kind)) throw new Error(`${kind} failed`);
  }
  setMode = (): Promise<void> => this.write('mode');
  unloadDevice = (): Promise<void> => this.write('unload');
  async startGuidedLoad(): Promise<void> {
    await this.write('trigger');
    this.setPhase('armed');
  }
  async exitGuidedLoad(): Promise<void> {
    await this.write('exit');
    this.setPhase('exited');
  }
  onGuidedLoadState(listener: (state: unknown) => void): () => void {
    this.guidedListeners.add(listener);
    return () => this.guidedListeners.delete(listener);
  }
  setPhase(phase: string): void {
    this.guidedLoadState = { ...this.guidedLoadState, phase };
    for (const listener of this.guidedListeners) listener(this.guidedLoadState);
  }
  getAdapter = (): null => null;
  dispose = (): void => undefined;
}

function withNoopListeners(unit: FakeUnit): FakeUnit {
  return new Proxy(unit, {
    get(target, key) {
      if (typeof key === 'string' && /^on[A-Z]/.test(key) && !(key in target)) {
        return () => () => undefined;
      }
      const value = Reflect.get(target, key, target) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

class FakeVoltraSDKError extends Error {}
class FakeManager {
  static forMock(): FakeManager {
    return new FakeManager();
  }
  dispose(): void {}
}

vi.mock('@voltras/node-sdk', () => ({
  VoltraSDKError: FakeVoltraSDKError,
  VoltraClient: class {
    constructor() {
      const unit = new FakeUnit('unbound');
      unit.isConnected = false;
      return withNoopListeners(unit) as object;
    }
  },
  VoltraManager: FakeManager,
  TrainingMode: { Idle: 0, WeightTraining: 1, Damper: 4, 0: 'Idle', 1: 'WeightTraining' },
  TrainingModeNames: { 0: 'Idle', 1: 'WeightTraining', 4: 'Damper' },
}));

const { bootstrapState } = await import('../../state/bootstrap-state.js');
const { getSlot } = await import('../../state/server-state.js');
const { createSlot, swapSlots } = await import('../../state/slot-manager.js');
const { registerDeviceTools } = await import('../../tools/device-tools.js');
const { registerIsometricTools } = await import('../../tools/isometric-tools.js');
const { UNLOAD_ANSWER_MS, isReleaseHeld } = await import('../../state/unload-hold.js');
const { startOnSlots } = await import('../../tools/set-start-units.js');

import type { ServerState } from '../../state/server-state.js';

type Handler = (args: Record<string, unknown>) => Promise<{
  isError?: boolean;
  content: Array<{ text: string }>;
}>;

describe('a guided-load start keeps every write on the unit it named (VW-1216)', () => {
  let state: ServerState;
  let dbDir: string;
  let handlers: Map<string, Handler>;
  let left: FakeUnit;
  let right: FakeUnit;

  beforeEach(async () => {
    dbDir = mkdtempSync(join(tmpdir(), 'vmcp-start-swap-'));
    state = await bootstrapState({
      adapter: 'mock',
      dbPath: join(dbDir, 'it.sqlite'),
      logLevel: 'error',
      autoArm: 'on',
      slotBindingsPath: join(dbDir, 'slot-bindings.json'),
    } as never);
    const channels = { publish: () => undefined, forSlot: () => channels };
    state.channels = channels as never;
    handlers = new Map();
    const placeholder = (name: string): unknown => ({
      update: (spec: { callback: Handler }) => handlers.set(name, spec.callback),
    });
    const placeholders = { get: placeholder, has: () => true } as never;
    registerDeviceTools({} as never, state, placeholders);
    registerIsometricTools({} as never, state, placeholders);
    left = new FakeUnit('unit-1');
    right = new FakeUnit('unit-2');
    createSlot(state, 'left', withNoopListeners(left) as never);
    createSlot(state, 'right', withNoopListeners(right) as never);
  });

  afterEach(async () => {
    await state.store.close();
    rmSync(dbDir, { recursive: true, force: true });
  });

  async function call(name: string, args: Record<string, unknown> = {}) {
    const result = await handlers.get(name)!(args);
    const payload = JSON.parse(result.content[0]!.text) as Record<string, unknown>;
    return { isError: result.isError === true, payload };
  }

  const written = (unit: FakeUnit, kind: Write): Promise<void> =>
    vi.waitFor(() => expect(unit.writes).toContain(kind));

  async function expectSwapRefused(): Promise<void> {
    const { payload } = await call('slot.swap');
    expect(payload.code).toBe('RELEASE_PENDING');
  }

  function setMode(slotId: string, trainingMode: string): void {
    getSlot(state, slotId).live.applySettings({ trainingMode } as never);
  }

  const START = { slot: 'left', targetWeightLbs: 20 };

  describe('device.start_guided_load', () => {
    it.each(['mode', 'unload', 'trigger'] as const)(
      'refuses a swap while its %s write is in flight',
      async (kind) => {
        if (kind !== 'mode') setMode('left', 'WeightTraining');
        const letEnd = left.hold(kind);
        const start = call('device.start_guided_load', START);
        await written(left, kind);

        await expectSwapRefused();
        letEnd();
        await written(left, 'trigger');
        left.setPhase('active');
        await start;

        expect(right.writes).toEqual([]);
      },
    );

    it('refuses a swap at every step between the preparation and the trigger', async () => {
      setMode('left', 'WeightTraining');
      const letEnd = left.hold('unload');
      const start = call('device.start_guided_load', START);
      await written(left, 'unload');

      letEnd();
      for (let step = 0; step < 1000 && !left.writes.includes('trigger'); step += 1) {
        expect(() => swapSlots(state)).toThrow(/Not swapped/);
        await Promise.resolve();
      }

      expect(left.writes).toEqual(['unload', 'trigger']);
      left.setPhase('active');
      await start;
    });

    it('refuses a swap while it waits for the unit to confirm an auto-switch', async () => {
      setMode('left', 'Damper');
      const start = call('device.start_guided_load', { ...START, autoSwitchMode: true });
      await written(left, 'mode');
      await new Promise((resolve) => setTimeout(resolve, 20));

      await expectSwapRefused();
      getSlot(state, 'left').modeRevertGuard.onSettingsUpdate(1 as never);
      await written(left, 'trigger');
      left.setPhase('active');
      await start;

      expect(left.writes).toEqual(['mode', 'unload', 'trigger']);
      expect(right.writes).toEqual([]);
    });

    it.each(['mode', 'unload'] as const)(
      'sends nothing to a unit that connects on the slot during its %s write',
      async (kind) => {
        if (kind !== 'mode') setMode('left', 'WeightTraining');
        const letEnd = left.hold(kind);
        const start = call('device.start_guided_load', START);
        await written(left, kind);
        const next = new FakeUnit('unit-3');
        left.isConnected = false;
        getSlot(state, 'left').client = withNoopListeners(next) as never;

        letEnd();
        const { isError } = await start;

        expect(isError).toBe(true);
        expect(left.writes).toEqual([kind]);
        expect(next.writes).toEqual([]);
      },
    );

    it('sends no auto-switch to a unit that connects before the first write', async () => {
      setMode('left', 'Damper');
      const next = new FakeUnit('unit-3');
      const start = call('device.start_guided_load', { ...START, autoSwitchMode: true });
      left.isConnected = false;
      getSlot(state, 'left').client = withNoopListeners(next) as never;

      expect((await start).isError).toBe(true);
      expect(next.writes).toEqual([]);
    });

    it('allows a swap once started, and a lease steal then stops the unit it started', async () => {
      setMode('left', 'WeightTraining');
      const start = call('device.start_guided_load', START);
      await written(left, 'trigger');
      left.setPhase('active');
      await start;
      expect((await call('slot.swap')).isError).toBe(false);

      state.lease.steal();
      await written(left, 'exit');

      expect(right.writes).toEqual([]);
    });
  });

  describe('bilateral.start_guided_load', () => {
    it('refuses a swap after one side is prepared while the other is not', async () => {
      setMode('left', 'WeightTraining');
      const letEnd = right.hold('mode');
      const start = call('bilateral.start_guided_load', { targetWeightLbs: 20 });
      await Promise.all([written(left, 'unload'), written(right, 'mode')]);
      await new Promise((resolve) => setTimeout(resolve, 20));

      await expectSwapRefused();
      letEnd();
      await Promise.all([written(left, 'trigger'), written(right, 'trigger')]);
      left.setPhase('active');
      right.setPhase('active');

      expect((await start).payload.ok).toBe(true);
      expect((await call('slot.swap')).isError).toBe(false);
    });

    it('refuses a swap until the other side has stopped writing, when one side is refused', async () => {
      setMode('left', 'WeightTraining');
      setMode('right', 'Damper');
      const letEnd = left.hold('unload');

      const { payload } = await call('bilateral.start_guided_load', { targetWeightLbs: 20 });

      expect(payload.code).toBe('GUIDED_LOAD_MODE_MISMATCH');
      expect(left.writes).toEqual(['unload']);
      await expectSwapRefused();
      letEnd();
      await vi.waitFor(async () => expect((await call('slot.swap')).isError).toBe(false));
      expect([...left.writes, ...right.writes]).toEqual(['unload']);
    });

    it('refuses a swap while one side waits on its auto-switch after the other failed', async () => {
      setMode('left', 'Damper');
      setMode('right', 'Damper');
      right.setMode = () => Promise.reject(new Error('mode write failed'));
      const letEnd = left.hold('mode');

      const { isError } = await call('bilateral.start_guided_load', {
        targetWeightLbs: 20,
        autoSwitchMode: true,
      });

      expect(isError).toBe(true);
      await expectSwapRefused();
      letEnd();
      await new Promise((resolve) => setTimeout(resolve, 20));
      await expectSwapRefused();
      getSlot(state, 'left').modeRevertGuard.onSettingsUpdate(1 as never);
      await vi.waitFor(async () => expect((await call('slot.swap')).isError).toBe(false));
      expect(left.writes).toEqual(['mode', 'unload']);
      expect(right.writes).toEqual([]);
    });

    it('refuses a swap while it watches the two sides engage', async () => {
      const start = call('bilateral.start_guided_load', { targetWeightLbs: 20 });
      await Promise.all([written(left, 'trigger'), written(right, 'trigger')]);
      left.setPhase('active');
      await new Promise((resolve) => setTimeout(resolve, 20));

      await expectSwapRefused();
      right.setPhase('active');
      await start;
    });
  });

  // VW-1217: a side that is gone must never stand between a fault and the other side's release.
  describe('when one side goes missing', () => {
    /** What `device.disconnect` leaves: the link is down and the slot is gone. */
    function removeLeft(): void {
      left.isConnected = false;
      state.slots.delete('left');
    }
    function putOnLeft(unit: FakeUnit): void {
      left.isConnected = false;
      getSlot(state, 'left').client = withNoopListeners(unit) as never;
    }
    async function watchedPair() {
      const start = call('bilateral.start_guided_load', { targetWeightLbs: 20 });
      await Promise.all([written(left, 'trigger'), written(right, 'trigger')]);
      right.setPhase('active');
      return start;
    }
    const released = (unit: FakeUnit): Write[] => unit.writes.slice(-2);

    it('a pair unloads and ends the other side, and names the missing one', async () => {
      const start = watchedPair();
      await written(right, 'trigger');
      removeLeft();

      const { payload } = await start;

      expect(released(right)).toEqual(['unload', 'exit']);
      expect(payload.ok).toBe(false);
      expect(payload.warning).toMatch(/Not confirmed released: left\..*may still be loaded/s);
      expect(payload.sides).toMatchObject([
        { slot: 'left', release: 'offline', flow_end: 'failed', load_state: 'unknown' },
        { slot: 'right', release: 'confirmed', flow_end: 'sent' },
      ]);
    });

    it.each(['unload', 'exit'] as const)(
      'a pair still tries both writes on the other side when its %s fails too',
      async (kind) => {
        right.failing.add(kind);
        const start = watchedPair();
        await written(right, 'trigger');
        removeLeft();

        const { payload } = await start;

        expect(released(right)).toEqual(['unload', 'exit']);
        expect(payload.warning).toMatch(/left/);
        expect(payload.warning).toMatch(/right/);
      },
    );

    it('a pair releases the other side when the teardown of one throws', async () => {
      const start = watchedPair();
      await written(right, 'trigger');
      removeLeft();
      Object.defineProperty(left, 'guidedLoadState', {
        get: () => {
          throw new Error('unreadable');
        },
      });

      const { payload } = await start;

      expect(released(right)).toEqual(['unload', 'exit']);
      expect(payload.sides).toMatchObject([
        { slot: 'left', release: 'failed', flow_end: 'failed', load_state: 'unknown' },
        { slot: 'right', release: 'confirmed', flow_end: 'sent' },
      ]);
    });

    it('a pair called off by a lost lease still releases the other side', async () => {
      const start = watchedPair();
      await written(right, 'trigger');
      removeLeft();
      state.lease.steal();

      const { isError, payload } = await start;

      expect(right.writes).toEqual(expect.arrayContaining(['unload', 'exit']));
      if (isError) expect(payload.message).toMatch(/left/);
    });

    it('a pair writes nothing to another unit that took the slot', async () => {
      const start = watchedPair();
      await written(right, 'trigger');
      const other = new FakeUnit('unit-3');
      putOnLeft(other);

      const { payload } = await start;

      expect(released(right)).toEqual(['unload', 'exit']);
      expect(other.writes).toEqual([]);
      expect(payload.sides).toMatchObject([{ slot: 'left', release: 'offline' }, {}]);
    });

    it('a pair releases the same unit when it is back on a new connection', async () => {
      const start = watchedPair();
      await written(right, 'trigger');
      const back = new FakeUnit('unit-1');
      putOnLeft(back);

      const { payload } = await start;

      expect(back.writes).toEqual(['unload', 'exit']);
      expect(released(right)).toEqual(['unload', 'exit']);
      expect(payload.ok).toBe(false);
    });

    it('an isometric test cut off by a lost lease unloads the side that is left', async () => {
      const run = call('isometric.measure_imbalance', {
        primarySlot: 'right',
        secondarySlot: 'left',
        primarySide: 'right',
      });
      await new Promise((resolve) => setTimeout(resolve, 50));
      removeLeft();
      state.lease.steal();

      expect((await run).payload.code).toBe('LEASE_LOST');
      expect(right.writes).toEqual(['unload']);
    });

    it('an isometric test cut off by a lost lease releases one side at once while the other hangs', async () => {
      left.hold('unload');
      vi.useFakeTimers();
      try {
        let answer: unknown;
        const run = call('isometric.measure_imbalance', {
          primarySlot: 'left',
          secondarySlot: 'right',
          primarySide: 'left',
        }).then(({ payload }) => (answer = payload.code));
        await vi.advanceTimersByTimeAsync(50);

        state.lease.steal();
        await vi.advanceTimersByTimeAsync(0);

        expect(left.writes).toEqual(['unload']);
        expect(right.writes).toEqual(['unload']);
        expect(getSlot(state, 'right').unloadHold).toBeUndefined();
        expect(answer).toBeUndefined();
        await vi.advanceTimersByTimeAsync(UNLOAD_ANSWER_MS);
        await run;
        expect(answer).toBe('LEASE_LOST');
        expect(isReleaseHeld(getSlot(state, 'left'))).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });

    it('a two-unit set start unloads the side that started', async () => {
      for (const slotId of ['left', 'right']) {
        getSlot(state, slotId).live.startSession({
          sessionId: `s-${slotId}`,
          startedAt: new Date().toISOString(),
          setIds: [],
        } as never);
      }

      const result = await startOnSlots(state, ['left', 'right'], async (slotId) => {
        if (slotId === 'right') return { setId: 'set-1' };
        removeLeft();
        throw new Error('the unit was disconnected');
      });

      expect(right.writes).toEqual(['unload']);
      expect(result.sets).toEqual([{ slot: 'right', setId: 'set-1' }]);
      expect(result.unload?.sides).toMatchObject([
        { slot: 'left', verdict: 'offline', observed_load_state: 'unknown' },
        { slot: 'right', verdict: 'confirmed' },
      ]);
      expect(result.warning).toContain('Not confirmed released: left (offline)');
      expect(result.warning).toContain('The set on right is still open');
      expect(result.warning).not.toContain('the cable is released');
    });
  });
});
