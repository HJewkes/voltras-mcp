// VMCP-02.78 P6 — the reusable `unloadSlot` primitive and the
// `isSafetyUnloadWarranted` predicate that the voice safety fast-path drives
// WITHOUT an MCP/LLM round-trip. `unloadSlot` is the extracted single source of
// truth behind the `device.unload` tool; this file covers the primitives in
// isolation plus a behavior-preservation check on the tool callback.

import { describe, expect, it, beforeEach, vi } from 'vitest';
import type { Mock } from 'vitest';

class FakeVoltraSDKError extends Error {
  readonly code: string;
  constructor(message: string, code: string) {
    super(message);
    this.name = 'VoltraSDKError';
    this.code = code;
  }
}

const FakeTrainingMode = {
  Idle: 0,
  WeightTraining: 1,
  ResistanceBand: 2,
  Rowing: 3,
  Damper: 4,
  CustomCurves: 6,
  Isokinetic: 7,
  Isometric: 8,
} as const;

vi.mock('@voltras/node-sdk', () => ({
  TrainingMode: FakeTrainingMode,
  TrainingModeNames: {},
  VoltraSDKError: FakeVoltraSDKError,
  VoltraClient: class {},
}));

// The bridge's onGuidedLoadState publish is covered by the event-bridge tests;
// here we only need the tool callbacks installable.
vi.mock('../../state/event-bridge.js', () => ({
  wireBridgeForSlot: vi.fn(() => vi.fn()),
}));

const { startBarUnload } = await import('../../state/device-exit.js');
const { isSafetyUnloadWarranted, registerDeviceTools, weightChangeWarning } =
  await import('../device-tools.js');
const { markGuidedLoadTimeout, observeMotorState } = await import('../../state/load-state.js');
const { isDeviceEngaged } = await import('../../state/server-state.js');
const { makeVoiceSafety } = await import('../voice-safety.js');

type GuidedLoadPhase =
  | 'idle'
  | 'armed'
  | 'countdown'
  | 'engaging'
  | 'active'
  | 'exited'
  | 'timeout';

interface FakeClient {
  isConnected: boolean;
  connectionState: string;
  guidedLoadState: { phase: GuidedLoadPhase; countdownRemainingMs: number | null };
  isRowingActive: boolean;
  motorState: string;
  unloadDevice: Mock<() => Promise<void>>;
  exitGuidedLoad: Mock<() => Promise<void>>;
}

interface FakeLive {
  session: undefined;
  set: undefined;
  snapshotSet: Mock<() => { status: string } | undefined>;
}

interface Fixture {
  state: unknown;
  client: FakeClient;
  live: FakeLive;
}

function makeFixture(overrides: {
  isConnected?: boolean;
  phase?: GuidedLoadPhase;
  isRowingActive?: boolean;
  activeSet?: { status: string } | undefined;
  motorState?: string;
}): Fixture {
  const client: FakeClient = {
    isConnected: overrides.isConnected ?? true,
    connectionState: 'connected',
    guidedLoadState: { phase: overrides.phase ?? 'idle', countdownRemainingMs: null },
    isRowingActive: overrides.isRowingActive ?? false,
    motorState: overrides.motorState ?? 'unknown',
    unloadDevice: vi.fn(async () => undefined),
    exitGuidedLoad: vi.fn(async () => undefined),
  };
  const live: FakeLive = {
    session: undefined,
    set: undefined,
    snapshotSet: vi.fn(() => overrides.activeSet),
  };
  const slots = new Map();
  slots.set('primary', { slotId: 'primary', client, live, modeRevertGuard: {} });
  const state = {
    slots,
    store: { putSession: vi.fn(async () => undefined), putSet: vi.fn(async () => undefined) },
    setStartDeviceSnapshots: new Map(),
    // v7: finalizeSet records each close here so the next set can measure its
    // achieved rest. Empty stub — these harnesses assert other behaviour.
    lastSetEndedAtMs: new Map(),
  };
  return { state, client, live };
}

describe('startBarUnload on one unit', () => {
  it('unloads the cable exactly once', async () => {
    const { state, client } = makeFixture({ phase: 'idle' });
    await startBarUnload(state as never, 'primary').named;
    expect(client.unloadDevice).toHaveBeenCalledTimes(1);
  });

  it('from idle: does NOT drive exitGuidedLoad (no active flow to tear down)', async () => {
    const { state, client } = makeFixture({ phase: 'idle' });
    await startBarUnload(state as never, 'primary').named;
    expect(client.exitGuidedLoad).not.toHaveBeenCalled();
  });

  it.each<GuidedLoadPhase>(['armed', 'countdown', 'engaging', 'active'])(
    'from active phase %s: unloads AND drives exitGuidedLoad',
    async (phase) => {
      const { state, client } = makeFixture({ phase });
      await startBarUnload(state as never, 'primary').named;
      expect(client.unloadDevice).toHaveBeenCalledTimes(1);
      expect(client.exitGuidedLoad).toHaveBeenCalledTimes(1);
    },
  );
});

describe('isSafetyUnloadWarranted', () => {
  it('disconnected → not warranted (nothing to unload)', () => {
    const { state } = makeFixture({ isConnected: false, activeSet: { status: 'active' } });
    expect(isSafetyUnloadWarranted(state as never, 'primary')).toEqual({
      warranted: false,
      reason: 'none',
    });
  });

  it('active set → warranted via active_set (operative gate for weight-training)', () => {
    const { state } = makeFixture({ activeSet: { status: 'active' } });
    expect(isSafetyUnloadWarranted(state as never, 'primary')).toEqual({
      warranted: true,
      reason: 'active_set',
    });
  });

  it('no active set but guided-load active → warranted via loaded', () => {
    const { state } = makeFixture({ phase: 'active', activeSet: undefined });
    expect(isSafetyUnloadWarranted(state as never, 'primary')).toEqual({
      warranted: true,
      reason: 'loaded',
    });
  });

  it.each<GuidedLoadPhase>(['armed', 'countdown'])(
    'slack cable, no set open, guided load %s → warranted, it is about to load',
    (phase) => {
      const { state, client } = makeFixture({ phase, activeSet: undefined });
      Object.assign(client, { motorState: 'unloaded' });
      expect(isSafetyUnloadWarranted(state as never, 'primary').warranted).toBe(true);
    },
  );

  it('no active set but guided-load engaging → warranted via loaded', () => {
    const { state } = makeFixture({ phase: 'engaging', activeSet: undefined });
    expect(isSafetyUnloadWarranted(state as never, 'primary')).toEqual({
      warranted: true,
      reason: 'loaded',
    });
  });

  it('rowing active → warranted via loaded', () => {
    const { state } = makeFixture({ isRowingActive: true, activeSet: undefined });
    expect(isSafetyUnloadWarranted(state as never, 'primary')).toEqual({
      warranted: true,
      reason: 'loaded',
    });
  });

  it('ended set does not count as active → not warranted when idle+unloaded', () => {
    const { state } = makeFixture({ activeSet: { status: 'ended' }, motorState: 'unloaded' });
    expect(isSafetyUnloadWarranted(state as never, 'primary')).toEqual({
      warranted: false,
      reason: 'none',
    });
  });

  it('connected + idle + no set → not warranted', () => {
    const { state } = makeFixture({ activeSet: undefined, motorState: 'unloaded' });
    expect(isSafetyUnloadWarranted(state as never, 'primary')).toEqual({
      warranted: false,
      reason: 'none',
    });
  });
});

interface FakeRegisteredTool {
  callback: (args: unknown, extra?: unknown) => Promise<unknown>;
  update: Mock<(updates: { callback?: FakeRegisteredTool['callback'] }) => void>;
}

describe('device.unload tool — behavior preserved through the extraction', () => {
  let fixture: Fixture;
  let placeholders: Map<string, FakeRegisteredTool>;

  beforeEach(() => {
    fixture = makeFixture({ phase: 'idle' });
    placeholders = new Map();
    const reg: FakeRegisteredTool = {
      callback: async () => ({ content: [{ type: 'text', text: '{}' }], isError: true }),
      update: vi.fn((updates) => {
        if (updates.callback) reg.callback = updates.callback;
      }),
    };
    placeholders.set('device.unload', reg);
    registerDeviceTools({ tool: vi.fn() } as never, fixture.state as never, placeholders as never);
  });

  it('still returns ok and drives the extracted unload', async () => {
    const reg = placeholders.get('device.unload');
    const result = (await reg!.callback({})) as {
      isError?: boolean;
      content: Array<{ text: string }>;
    };
    expect(result.isError).toBeUndefined();
    const payload = JSON.parse(result.content[0].text) as {
      ok: boolean;
      read_back: { verdict: string };
    };
    expect(payload.ok).toBe(true);
    expect(payload.read_back.verdict).toBe('unconfirmed');
    expect(fixture.client.unloadDevice).toHaveBeenCalledTimes(1);
  });
});

// VW-998: guided load timed out with the cable possibly loaded. The motor
// state on record is the pre-trigger unload's report, which proves nothing.
function timedOut(overrides: { activeSet?: { status: string } } = {}): Fixture {
  const fixture = makeFixture({ phase: 'timeout', motorState: 'unloaded', ...overrides });
  markGuidedLoadTimeout(primarySlot(fixture) as never);
  return fixture;
}

function primarySlot(fixture: Fixture): { loadUncertainty?: unknown } {
  return (fixture.state as { slots: Map<string, { loadUncertainty?: unknown }> }).slots.get(
    'primary',
  )!;
}

function releaseOnUnload(client: FakeClient, reported: string): void {
  client.unloadDevice.mockImplementation(async () => {
    client.motorState = reported;
  });
}

describe('VW-998: after a guided-load timeout', () => {
  it('the safety unload is warranted with no active set', () => {
    const { state } = timedOut();
    expect(isSafetyUnloadWarranted(state as never, 'primary')).toEqual({
      warranted: true,
      reason: 'load_unknown',
    });
  });

  it('the spoken stop unloads the slot', async () => {
    const { state, client } = timedOut();
    const safety = makeVoiceSafety(state as never);
    expect(safety.evaluate('primary').warranted).toBe(true);
    await safety.unload('primary');
    expect(client.unloadDevice).toHaveBeenCalledTimes(1);
  });

  it('a unit that never ran guided load, with no active set, is still not warranted', () => {
    const { state } = makeFixture({ phase: 'idle', motorState: 'unloaded' });
    expect(isSafetyUnloadWarranted(state as never, 'primary')).toEqual({
      warranted: false,
      reason: 'none',
    });
  });

  it('a confirmed unload settles it: the stop is no longer warranted', async () => {
    const fixture = timedOut();
    releaseOnUnload(fixture.client, 'unloaded');
    expect(await startBarUnload(fixture.state as never, 'primary').named).toBe('confirmed');
    expect(primarySlot(fixture).loadUncertainty).toBeUndefined();
    expect(isSafetyUnloadWarranted(fixture.state as never, 'primary').warranted).toBe(false);
  });

  it('an unconfirmed unload leaves it standing', async () => {
    const fixture = timedOut();
    releaseOnUnload(fixture.client, 'unknown');
    expect(await startBarUnload(fixture.state as never, 'primary').named).toBe('unconfirmed');
    expect(isSafetyUnloadWarranted(fixture.state as never, 'primary').reason).toBe('load_unknown');
  });

  it('pins the device as engaged for the lease', () => {
    const { state } = timedOut();
    expect(isDeviceEngaged(state as never)).toBe(true);
  });

  it('a weight change carries the under-tension warning', () => {
    const { state } = timedOut();
    expect(weightChangeWarning(state as never, 'primary')).toContain('the cable may be loaded');
  });
});

describe('VW-998: device tools after a guided-load timeout', () => {
  let fixture: Fixture;
  let placeholders: Map<string, FakeRegisteredTool>;

  beforeEach(() => {
    fixture = timedOut();
    placeholders = new Map();
    for (const name of ['device.unload', 'device.exit_guided_load']) {
      const reg: FakeRegisteredTool = {
        callback: async () => ({ content: [{ type: 'text', text: '{}' }], isError: true }),
        update: vi.fn((updates) => {
          if (updates.callback) reg.callback = updates.callback;
        }),
      };
      placeholders.set(name, reg);
    }
    registerDeviceTools({ tool: vi.fn() } as never, fixture.state as never, placeholders as never);
  });

  async function call(name: string): Promise<{ isError?: boolean; payload: ToolPayload }> {
    const result = (await placeholders.get(name)!.callback({})) as {
      isError?: boolean;
      content: Array<{ text: string }>;
    };
    return { isError: result.isError, payload: JSON.parse(result.content[0].text) as ToolPayload };
  }

  it('device.unload reports the load as unknown until the device confirms', async () => {
    releaseOnUnload(fixture.client, 'unknown');
    const { payload } = await call('device.unload');
    expect(payload.read_back.verdict).toBe('unconfirmed');
    expect(payload.read_back.observed_load_state).toBe('unknown');
  });

  it('device.unload with a reported release reads unloaded and confirmed', async () => {
    releaseOnUnload(fixture.client, 'unloaded');
    const { payload } = await call('device.unload');
    expect(payload.read_back.verdict).toBe('confirmed');
    expect(payload.read_back.observed_load_state).toBe('unloaded');
  });

  it('device.exit_guided_load unloads and exits instead of refusing', async () => {
    releaseOnUnload(fixture.client, 'unloaded');
    const { isError, payload } = await call('device.exit_guided_load');
    expect(isError).toBeUndefined();
    expect(fixture.client.unloadDevice).toHaveBeenCalledTimes(1);
    expect(fixture.client.exitGuidedLoad).toHaveBeenCalledTimes(1);
    expect(payload.read_back.verdict).toBe('confirmed');
  });
});

interface ToolPayload {
  ok: boolean;
  read_back: { verdict: string; observed_load_state?: string };
}

// VW-998 follow-up: the release report can land after a read-back already
// returned, or come from the device itself. Each case must settle on a real
// report and only on one.
describe('VW-998: late and device-sourced release reports', () => {
  it('(a) a release reported after an unconfirmed unload settles it', async () => {
    const fixture = timedOut();
    releaseOnUnload(fixture.client, 'unknown');
    expect(await startBarUnload(fixture.state as never, 'primary').named).toBe('unconfirmed');
    // Nothing reads the state in between, as on the voice stop path.
    fixture.client.motorState = 'unloaded';
    expect(isSafetyUnloadWarranted(fixture.state as never, 'primary').warranted).toBe(false);
    expect(primarySlot(fixture).loadUncertainty).toBeUndefined();
  });

  it('(b) an engagement then a release, both seen, settles it', () => {
    const fixture = timedOut();
    fixture.client.motorState = 'engaged';
    observeMotorState(primarySlot(fixture) as never);
    fixture.client.motorState = 'unloaded';
    expect(isSafetyUnloadWarranted(fixture.state as never, 'primary').warranted).toBe(false);
  });

  it('(b) with no report seen since the timeout, a device-closed set leaves it standing', () => {
    const fixture = timedOut();
    observeMotorState(primarySlot(fixture) as never);
    expect(isSafetyUnloadWarranted(fixture.state as never, 'primary').reason).toBe('load_unknown');
  });

  it('(c) a retry unload the device confirms settles it after an unconfirmed first try', async () => {
    const fixture = timedOut();
    releaseOnUnload(fixture.client, 'unknown');
    await startBarUnload(fixture.state as never, 'primary').named;
    releaseOnUnload(fixture.client, 'unloaded');
    expect(await startBarUnload(fixture.state as never, 'primary').named).toBe('confirmed');
    expect(primarySlot(fixture).loadUncertainty).toBeUndefined();
  });
});
