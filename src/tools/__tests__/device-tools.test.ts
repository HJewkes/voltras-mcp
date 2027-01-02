// Unit tests for `device.*` tools (Wave 3A, Task 10).
//
// Strategy: build a fake `VoltraManager` + `VoltraClient` shaped just for the
// surface that `registerDeviceTools` consumes. The MCP server is replaced
// with a minimal fake whose `tool()` records placeholder registrations so we
// can fish out the swapped-in real callbacks. This keeps the test free of
// the @voltras/node-sdk runtime (and its optional native peers).
//
// AC anchors:
// - AC-26: `device.get_state` reads from client.isConnected, connectionState,
//   settings, connectedDeviceId; output never carries a raw enum number.
// - EC-05: `device.set_mode` with `Idle` → INVALID_INPUT.
// - AC-14: no `noble`/`webbluetooth` imports in src/tools/.
// - Critic FIX #9 reflected here: `device.scan` passes a ScanOptions OBJECT
//   to `manager.scan`, never a bare number. The live SDK's `ScanOptions`
//   uses `timeout` (the briefing/critic prose said `timeoutMs`, which was a
//   typo against the actual SDK shape — see report.md deviation note); the
//   tests assert the actual SDK property.

import { describe, expect, it, afterEach, beforeEach, vi } from 'vitest';
import type { Mock } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// Stub the SDK to keep test runs free of native peers. We need:
// - `TrainingMode` (enum object, both name→num and num→name) for Idle
//   filtering and forward/reverse mapping in the device-tools handler.
// - `VoltraSDKError` for the errors module's instanceof check.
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
  // Reverse mapping (TS enum behaviour).
  0: 'Idle',
  1: 'WeightTraining',
  2: 'ResistanceBand',
  3: 'Rowing',
  4: 'Damper',
  6: 'CustomCurves',
  7: 'Isokinetic',
  8: 'Isometric',
} as const;

// Display names, NOT enum keys: the SDK's `TrainingModeNames` spells the
// multi-word modes with a space, and that spelling is what reaches the device
// snapshot. VMCP-02.90's gate compares against it, so the fixture has to carry
// the real strings.
const FakeTrainingModeNames: Record<number, string> = {
  0: 'Idle',
  1: 'Weight Training',
  2: 'Resistance Band',
  3: 'Rowing',
  4: 'Damper',
  6: 'Custom Curves',
  7: 'Isokinetic',
  8: 'Isometric',
};

vi.mock('@voltras/node-sdk', () => ({
  TrainingMode: FakeTrainingMode,
  TrainingModeNames: FakeTrainingModeNames,
  VoltraSDKError: FakeVoltraSDKError,
  // Stubbed for `resetPrimarySlot`, which constructs a fresh placeholder
  // client when an actually-connected primary slot disconnects (Step 3 of
  // dual-Voltras). The body is unused — the production helper only needs
  // a constructable shape, and the slot reference goes stale immediately
  // after disconnect anyway.
  VoltraClient: class {},
}));

// Stub the per-slot event-bridge wirer used by `slot-manager` and the
// primary-rebind branch of `device.connect`. The device-tools tests don't
// observe channel/publisher behavior — only slot-map and SDK call-shape
// invariants — so a no-op wirer keeps the fake state minimal.
vi.mock('../../state/event-bridge.js', () => ({
  wireBridgeForSlot: vi.fn(() => vi.fn()),
}));

const { registerDeviceTools } = await import('../device-tools.js');
const { markGuidedLoadTimeout, readSlotLoadState } = await import('../../state/load-state.js');
const { MODE_ECHO_POLL_MS } = await import('../../state/mode-echo.js');
const { CoercionWatch } = await import('../../state/coercion-watch.js');
type CoercionWatchT = InstanceType<typeof CoercionWatch>;
const { ModeRevertGuard, MODE_REVERT_WINDOW_MS } = await import('../../state/mode-revert-guard.js');
type ModeRevertGuardT = InstanceType<typeof ModeRevertGuard>;
const { makeFakeLease, makeRecordingChannels } =
  await import('../../state/__tests__/fixtures/lease-fence.js');
type FakeLease = ReturnType<typeof makeFakeLease>;
type RecordingChannels = ReturnType<typeof makeRecordingChannels>;

// ── Fakes ────────────────────────────────────────────────────────────────

interface FakeSettings {
  weight: number;
  chains: number;
  inverseChains: number;
  eccentric: number;
  mode: number;
  battery: number | null;
  damperLevel?: number;
}

interface FakeClient {
  isConnected: boolean;
  connectionState:
    | 'disconnected'
    | 'connecting'
    | 'authenticating'
    | 'awaitingAcceptance'
    | 'connected';
  hasConfirmedState: boolean;
  motorState: 'unknown' | 'pending' | 'engaged' | 'unloaded';
  connectedDeviceId: string | null;
  settings: FakeSettings;
  setAdapter: Mock<(adapter: unknown) => void>;
  getAdapter: Mock<() => unknown>;
  dispose: Mock<() => void>;
  connect: Mock<(device: unknown) => Promise<void>>;
  disconnect: Mock<() => Promise<void>>;
  setWeight: Mock<(lbs: number) => Promise<void>>;
  setMode: Mock<(mode: number) => Promise<void>>;
  setChains: Mock<(lbs: number) => Promise<void>>;
  setEccentric: Mock<(overloadLbs: number) => Promise<void>>;
  unloadDevice: Mock<() => Promise<void>>;
  setDamperLevel: Mock<(level: number) => Promise<void>>;
  setAssistMode: Mock<(mode: 'off' | 'on') => Promise<void>>;
  setBandMaxForce: Mock<(lbs: number) => Promise<void>>;
  setIsokineticTargetSpeed: Mock<(mmPerSec: number) => Promise<void>>;
  setIsokineticEccMode: Mock<(mode: 'isokinetic' | 'constant') => Promise<void>>;
  setIsokineticEccSpeedLimit: Mock<(mmPerSec: number) => Promise<void>>;
  setIsokineticEccConstWeight: Mock<(lbs: number) => Promise<void>>;
  setIsokineticEccOverloadWeight: Mock<(lbs: number) => Promise<void>>;
  startGuidedLoad: Mock<
    (opts: {
      targetWeightLbs: number;
      pollIntervalMs?: number;
      pollDurationMs?: number;
    }) => Promise<void>
  >;
  exitGuidedLoad: Mock<() => Promise<void>>;
  guidedLoadState: {
    phase: 'idle' | 'armed' | 'countdown' | 'engaging' | 'active' | 'exited' | 'timeout';
    countdownRemainingMs: number | null;
    fitnessModeRaw: number | null;
  };
  // VW-200: the fence over the SDK's status poll detaches on the terminal
  // phase, so it needs the same phase subscription the event-bridge takes.
  onGuidedLoadState: Mock<(cb: (gls: { phase: string }) => void) => () => void>;
  guidedLoadListeners: Array<(gls: { phase: string }) => void>;
  // <Bug-22>
  enterRowMode: Mock<() => Promise<void>>;
  startRow: Mock<(distance?: string) => Promise<void>>;
  isRowingActive: boolean;
  // </Bug-22>
  isRecording: boolean;
  onPerRep: Mock<(cb: (event: unknown) => void) => void>;
  onInProgress: Mock<(cb: (event: unknown) => void) => void>;
  onSummary: Mock<(cb: (event: unknown) => void) => void>;
  onSetSummary: Mock<(cb: (event: unknown) => void) => void>;
  onSettingsUpdate: Mock<(cb: (settings: unknown) => void) => void>;
  onConnectionStateChange: Mock<(cb: (state: unknown) => void) => void>;
  onFrame: Mock<(cb: (frame: unknown) => void) => void>;
}

interface FakeManager {
  getClient: Mock<(deviceId: string) => undefined>;
  devices: Array<{ id: string; name: string | null; rssi: number | null }>;
  scan: Mock<(opts?: { timeout?: number; filterVoltra?: boolean }) => Promise<unknown[]>>;
  connect: Mock<(device: unknown) => Promise<FakeClient>>;
  disconnect: Mock<(deviceId: string) => Promise<void>>;
  isConnected: Mock<(deviceId: string) => boolean>;
}

function makeFakeClient(overrides: Partial<FakeClient> = {}): FakeClient {
  const guidedLoadListeners: Array<(gls: { phase: string }) => void> = [];
  const client: FakeClient = {
    isConnected: false,
    connectionState: 'disconnected',
    hasConfirmedState: true,
    motorState: 'unloaded',
    connectedDeviceId: null,
    settings: {
      weight: 5,
      chains: 0,
      inverseChains: 0,
      eccentric: 0,
      mode: FakeTrainingMode.Idle,
      battery: null,
    },
    setAdapter: vi.fn(() => undefined),
    getAdapter: vi.fn(() => null),
    dispose: vi.fn(() => undefined),
    connect: vi.fn(async () => undefined),
    disconnect: vi.fn(async () => undefined),
    setWeight: vi.fn(async () => undefined),
    setMode: vi.fn(async () => undefined),
    setChains: vi.fn(async () => undefined),
    setEccentric: vi.fn(async () => undefined),
    unloadDevice: vi.fn(async () => undefined),
    setDamperLevel: vi.fn(async () => undefined),
    setAssistMode: vi.fn(async () => undefined),
    setBandMaxForce: vi.fn(async () => undefined),
    setIsokineticTargetSpeed: vi.fn(async () => undefined),
    setIsokineticEccMode: vi.fn(async () => undefined),
    setIsokineticEccSpeedLimit: vi.fn(async () => undefined),
    setIsokineticEccConstWeight: vi.fn(async () => undefined),
    setIsokineticEccOverloadWeight: vi.fn(async () => undefined),
    // Both mirror the SDK's own phase bookkeeping, which the VMCP-02.88
    // read-back reads: the trigger drives the flow off `idle`, and a device
    // that answers its status poll reports `countdown`. A test that needs a
    // silent device, or a device that never armed, overrides these.
    startGuidedLoad: vi.fn(async () => {
      client.guidedLoadState.phase = 'countdown';
    }),
    exitGuidedLoad: vi.fn(async () => {
      client.guidedLoadState.phase = 'exited';
    }),
    guidedLoadState: { phase: 'idle', countdownRemainingMs: null, fitnessModeRaw: null },
    guidedLoadListeners,
    onGuidedLoadState: vi.fn((cb: (gls: { phase: string }) => void) => {
      guidedLoadListeners.push(cb);
      return () => {
        const at = guidedLoadListeners.indexOf(cb);
        if (at >= 0) guidedLoadListeners.splice(at, 1);
      };
    }),
    // <Bug-22>
    enterRowMode: vi.fn(async () => undefined),
    startRow: vi.fn(async () => undefined),
    isRowingActive: false,
    // </Bug-22>
    isRecording: false,
    onPerRep: vi.fn(() => undefined),
    onInProgress: vi.fn(() => undefined),
    onSummary: vi.fn(() => undefined),
    onSetSummary: vi.fn(() => undefined),
    onSettingsUpdate: vi.fn(() => undefined),
    onConnectionStateChange: vi.fn(() => undefined),
    onFrame: vi.fn(() => undefined),
    ...overrides,
  };
  return client;
}

function makeFakeManager(): FakeManager {
  return {
    devices: [],
    scan: vi.fn(async () => []),
    connect: vi.fn(async () => makeFakeClient()),
    disconnect: vi.fn(async () => undefined),
    isConnected: vi.fn(() => false),
    getClient: vi.fn(() => undefined),
  };
}

// ── Fake McpServer + placeholder registry ────────────────────────────────

interface RecordedTool {
  callback: (args: unknown, extra?: unknown) => Promise<unknown>;
  update: Mock<
    (updates: { callback?: (args: unknown, extra?: unknown) => Promise<unknown> }) => void
  >;
}

interface FakeServer {
  tool: Mock<(name: string, ...rest: unknown[]) => RecordedTool>;
}

function makeFakeServer(): FakeServer {
  const tool = vi.fn((_name: string, ...rest: unknown[]) => {
    const cb = rest[rest.length - 1] as RecordedTool['callback'];
    const reg: RecordedTool = {
      callback: cb,
      update: vi.fn((updates) => {
        if (updates.callback) {
          reg.callback = updates.callback;
        }
      }),
    };
    return reg;
  });
  return { tool };
}

function buildPlaceholderMap(server: FakeServer, names: string[]): Map<string, RecordedTool> {
  const placeholders = new Map<string, RecordedTool>();
  const stub = (): unknown => ({
    content: [{ type: 'text', text: '{"code":"STARTING"}' }],
    isError: true,
  });
  for (const name of names) {
    placeholders.set(name, server.tool(name, stub));
  }
  return placeholders;
}

const DEVICE_TOOL_NAMES = [
  'device.scan',
  'device.connect',
  'device.disconnect',
  'device.set_weight',
  'device.set_mode',
  'device.set_chains',
  'device.set_eccentric',
  'device.set_damper_level',
  'device.set_assist_mode',
  'device.set_band_max_force',
  'device.set_isokinetic_target_speed',
  'device.set_isokinetic_ecc_mode',
  'device.set_isokinetic_ecc_speed_limit',
  'device.set_isokinetic_ecc_const_weight',
  'device.set_isokinetic_ecc_overload_weight',
  'device.configure_isokinetic',
  'device.unload',
  'device.start_guided_load',
  'device.exit_guided_load',
  // <Bug-22>
  'device.enter_row_mode',
  'device.start_row',
  // </Bug-22>
  'device.get_state',
  'device.send_raw',
  'slot.swap',
] as const;

interface FakeLive {
  snapshotDevice: () => {
    connected: boolean;
    deviceId?: string;
    weightLbs?: number;
    trainingMode?: string;
    batteryPercent?: number;
    damperLevel?: number;
    chainSettingLbs?: number;
    assistMode?: number;
    trainingModeRaw?: number;
    chainTargetForceTenths?: number;
    weightLbsTenths?: number;
    eccentricPercentTenths?: number;
    staleSinceDisconnect?: string;
    isStale?: boolean;
    disconnectedAt?: string;
    awaitingAcceptance?: true;
  };
  snapshotSet: () =>
    | undefined
    | {
        setId: string;
        sessionId: string;
        startedAt: string;
        reps: unknown[];
        status: 'active' | 'ended' | 'partial';
      };
  markDisconnected: (at: string) => void;
  // device.connect's primary-rebind path seeds `{connected, deviceId}` via
  // applySettings (see seedConnectedState in slot-manager.ts).
  applySettings: (delta: Record<string, unknown>) => void;
  setAwaitingAcceptance: Mock<(pending: boolean) => void>;
  // VMCP-02.32: get_state / bilateral.cascade drain a one-shot disconnect
  // advisory off the slot's live state. The fake returns `undefined` (no
  // pending notice) by default; dedicated tests override it.
  takePendingDisconnectNotice: () => unknown;
}

interface FakeSlot {
  slotId: string;
  client: FakeClient;
  live: FakeLive;
  coercionWatch: CoercionWatchT;
  modeRevertGuard: ModeRevertGuardT;
  pendingGuidedLoadInactivityMs?: number;
  pendingGuidedLoadExerciseName?: string;
  pendingGuidedLoadExerciseId?: string;
  pendingGuidedLoadTargetLbs?: number;
  pendingGuidedLoadIsWarmup?: boolean;
  pendingGuidedLoadWatch?: { notifyOn: unknown[]; inactivityTimeoutMs?: number };
}

interface FakeSlotBindings {
  get: Mock<
    (deviceId: string) => {
      deviceId: string;
      physicalSide: 'left' | 'right';
      boundAt: string;
      lastSeen?: string;
    } | null
  >;
  bind: Mock<(deviceId: string, side: 'left' | 'right') => unknown>;
  touch: Mock<(deviceId: string) => void>;
  remove: Mock<(deviceId: string) => unknown>;
  list: Mock<() => unknown[]>;
}

/** The client these tools are registered for, and the lease holder by default. */
const SELF = 'client-under-test';

/** VW-1052: these tests are about other behaviour, so the lifter's load limit sits out of reach. */
const HIGH_TEST_LOAD_LIMIT_LBS = 1000;

interface State {
  manager: FakeManager;
  slots: Map<string, FakeSlot>;
  slotBindings: FakeSlotBindings;
  // VMCP-01.65: the multi-step writers take a lease fence, which reads both.
  lease: FakeLease;
  channels: RecordingChannels;
  // VW-274: mutable so a test can set `state.config.mountRatingLbs` before
  // invoking; unconfigured (the default) exercises the warning-only path.
  config: { mountRatingLbs: number | undefined; loadLimitLbs: number };
  // VW-978: the return-window guard reads training days; none, so no window is open.
  store: { listTrainingDayInstants: () => Promise<[]>; getTrainingProfile: () => Promise<null> };
}

function makeFakeSlotBindings(): FakeSlotBindings {
  return {
    get: vi.fn(() => null),
    bind: vi.fn(),
    touch: vi.fn(),
    remove: vi.fn(() => null),
    list: vi.fn(() => []),
  };
}

function makeFakeLive(overrides: Partial<ReturnType<FakeLive['snapshotDevice']>> = {}): FakeLive {
  return {
    snapshotDevice: () => ({ connected: false, ...overrides }),
    snapshotSet: () => undefined,
    markDisconnected: vi.fn(),
    applySettings: vi.fn(),
    setAwaitingAcceptance: vi.fn(),
    takePendingDisconnectNotice: vi.fn(() => undefined),
  };
}

function makeState(): State {
  const slots = new Map<string, FakeSlot>();
  slots.set('primary', {
    slotId: 'primary',
    client: makeFakeClient(),
    live: makeFakeLive(),
    coercionWatch: new CoercionWatch(),
    modeRevertGuard: new ModeRevertGuard(),
  });
  return {
    manager: makeFakeManager(),
    slots,
    slotBindings: makeFakeSlotBindings(),
    lease: makeFakeLease(SELF),
    channels: makeRecordingChannels(),
    config: { mountRatingLbs: undefined, loadLimitLbs: HIGH_TEST_LOAD_LIMIT_LBS },
    store: { listTrainingDayInstants: async () => [], getTrainingProfile: async () => null },
  };
}

/**
 * Convenience accessor — every test was written against a flat `state.client`
 * before Step 1 of dual-Voltras introduced slots. Returning the primary slot's
 * client keeps the test bodies single-line without re-implementing the
 * production `getSlot` helper.
 */
function primaryClient(state: State): FakeClient {
  return state.slots.get('primary')!.client;
}

// Helper: invoke a registered tool and parse the result envelope.
async function invoke(
  reg: RecordedTool,
  args: unknown,
): Promise<{ isError?: boolean; payload: Record<string, unknown> }> {
  const result = (await reg.callback(args)) as {
    isError?: boolean;
    content: Array<{ type: 'text'; text: string }>;
  };
  return {
    isError: result.isError,
    payload: JSON.parse(result.content[0].text) as Record<string, unknown>,
  };
}

// ── Tests ────────────────────────────────────────────────────────────────

describe('registerDeviceTools', () => {
  let state: State;
  let server: FakeServer;
  let placeholders: Map<string, RecordedTool>;

  beforeEach(() => {
    state = makeState();
    server = makeFakeServer();
    placeholders = buildPlaceholderMap(server, [...DEVICE_TOOL_NAMES]);
    registerDeviceTools(
      server as unknown as Parameters<typeof registerDeviceTools>[0],
      state as unknown as Parameters<typeof registerDeviceTools>[1],
      placeholders as unknown as Parameters<typeof registerDeviceTools>[2],
      SELF,
    );
  });

  it('swaps in real handlers via placeholder.update() for every device tool', () => {
    for (const name of DEVICE_TOOL_NAMES) {
      const reg = placeholders.get(name);
      expect(reg, `placeholder for ${name}`).toBeDefined();
      expect(reg?.update).toHaveBeenCalledWith(
        expect.objectContaining({ callback: expect.any(Function) }),
      );
    }
  });

  describe('device.scan', () => {
    it('passes the timeout to manager.scan as a ScanOptions object (critic FIX #9)', async () => {
      state.manager.scan.mockResolvedValueOnce([{ id: 'V-1', name: 'Voltra-1', rssi: -45 }]);
      const reg = placeholders.get('device.scan')!;
      const { isError, payload } = await invoke(reg, { timeoutMs: 2000 });
      expect(isError).toBeUndefined();
      expect(state.manager.scan).toHaveBeenCalledTimes(1);
      const opts = state.manager.scan.mock.calls[0][0];
      // Object shape — neither a bare number nor undefined.
      expect(typeof opts).toBe('object');
      expect(opts).not.toBeNull();
      expect((opts as { timeout?: number }).timeout).toBe(2000);
      // Returned device list serialized as-is (id/name/rssi from scan).
      expect(payload).toEqual({
        devices: [{ id: 'V-1', name: 'Voltra-1', rssi: -45 }],
      });
    });

    it('defaults timeout to 10000ms when input omits timeoutMs', async () => {
      state.manager.scan.mockResolvedValueOnce([]);
      const reg = placeholders.get('device.scan')!;
      await invoke(reg, {});
      const opts = state.manager.scan.mock.calls[0][0];
      expect((opts as { timeout?: number }).timeout).toBe(10000);
    });

    it('rejects timeoutMs below the 1000ms floor with INVALID_INPUT', async () => {
      const reg = placeholders.get('device.scan')!;
      const { isError, payload } = await invoke(reg, { timeoutMs: 500 });
      expect(isError).toBe(true);
      expect(payload.code).toBe('INVALID_INPUT');
      expect(state.manager.scan).not.toHaveBeenCalled();
    });
  });

  describe('device.connect', () => {
    it('returns ok:true on success after locating the device by id from manager.devices', async () => {
      state.manager.devices = [{ id: 'V-1', name: 'Voltra-1', rssi: -50 }];
      const connected = makeFakeClient({
        isConnected: true,
        connectionState: 'connected',
        connectedDeviceId: 'V-1',
      });
      state.manager.connect.mockResolvedValueOnce(connected);
      const reg = placeholders.get('device.connect')!;
      const { isError, payload } = await invoke(reg, { deviceId: 'V-1' });
      expect(isError).toBeUndefined();
      expect(payload).toEqual({ ok: true, deviceId: 'V-1', stateConfirmed: true });
      // Handler must hand the DiscoveredDevice (not a bare string) to manager.connect.
      expect(state.manager.connect).toHaveBeenCalledWith({
        id: 'V-1',
        name: 'Voltra-1',
        rssi: -50,
      });
    });

    it('seeds LiveState connected:true on the primary-rebind path (OFFLINE-while-LIVE regression)', async () => {
      // The bridge's onConnectionStateChange wires AFTER manager.connect
      // already fired the initial 'connected' event, so without an explicit
      // seed device.connected stays false and the dashboard header shows
      // OFFLINE while a set streams. The rebind path must seed like createSlot.
      state.manager.devices = [{ id: 'V-1', name: 'Voltra-1', rssi: -50 }];
      const connected = makeFakeClient({
        isConnected: true,
        connectionState: 'connected',
        connectedDeviceId: 'V-1',
      });
      state.manager.connect.mockResolvedValueOnce(connected);
      const reg = placeholders.get('device.connect')!;
      await invoke(reg, { deviceId: 'V-1' });
      const primaryLive = state.slots.get('primary')!.live;
      expect(primaryLive.applySettings).toHaveBeenCalledWith({
        connected: true,
        deviceId: 'V-1',
      });
    });

    it('returns DEVICE_NOT_FOUND when the deviceId is absent from the last scan', async () => {
      state.manager.devices = [{ id: 'V-2', name: null, rssi: null }];
      const reg = placeholders.get('device.connect')!;
      const { isError, payload } = await invoke(reg, { deviceId: 'V-1' });
      expect(isError).toBe(true);
      expect(payload.code).toBe('DEVICE_NOT_FOUND');
      expect(state.manager.connect).not.toHaveBeenCalled();
    });

    it('returns ALREADY_CONNECTED when the primary slot client is already connected (EC-08)', async () => {
      const client = primaryClient(state);
      client.isConnected = true;
      client.connectedDeviceId = 'V-existing';
      state.manager.devices = [{ id: 'V-1', name: null, rssi: null }];
      const reg = placeholders.get('device.connect')!;
      const { isError, payload } = await invoke(reg, { deviceId: 'V-1' });
      expect(isError).toBe(true);
      expect(payload.code).toBe('ALREADY_CONNECTED');
      expect(state.manager.connect).not.toHaveBeenCalled();
    });

    it('maps a thrown VoltraSDKError to its code (CONNECTION_LOST)', async () => {
      state.manager.devices = [{ id: 'V-1', name: null, rssi: null }];
      state.manager.connect.mockRejectedValueOnce(
        new FakeVoltraSDKError('lost mid-handshake', 'CONNECTION_LOST'),
      );
      const reg = placeholders.get('device.connect')!;
      const { isError, payload } = await invoke(reg, { deviceId: 'V-1' });
      expect(isError).toBe(true);
      expect(payload.code).toBe('CONNECTION_LOST');
    });

    it('reports a refused connection as CONNECTION_REFUSED even when wrapped in a generic failure', async () => {
      state.manager.devices = [{ id: 'V-1', name: null, rssi: null }];
      const refusal = new FakeVoltraSDKError('refused', 'CONNECTION_REFUSED');
      const wrapped = Object.assign(new Error('Connection failed: refused'), {
        code: 'CONNECTION_FAILED',
        cause: refusal,
      });
      state.manager.connect.mockRejectedValueOnce(wrapped);
      const { isError, payload } = await invoke(placeholders.get('device.connect')!, {
        deviceId: 'V-1',
      });
      expect(isError).toBe(true);
      expect(payload.code).toBe('CONNECTION_REFUSED');
      expect(payload.message).toMatch(/accept the connection on the device/i);
    });

    it('flags the slot as awaiting acceptance only while the connect is in flight', async () => {
      state.manager.devices = [{ id: 'V-1', name: null, rssi: null }];
      const live = state.slots.get('primary')!.live;
      state.manager.connect.mockImplementationOnce(async () => {
        expect(live.setAwaitingAcceptance).toHaveBeenLastCalledWith(true);
        throw new FakeVoltraSDKError('refused', 'CONNECTION_REFUSED');
      });
      await invoke(placeholders.get('device.connect')!, { deviceId: 'V-1' });
      expect(live.setAwaitingAcceptance).toHaveBeenLastCalledWith(false);
    });

    it('says when the device has not reported its settings yet after connecting', async () => {
      state.manager.devices = [{ id: 'V-1', name: null, rssi: null }];
      state.manager.connect.mockResolvedValueOnce(
        makeFakeClient({
          isConnected: true,
          connectionState: 'connected',
          connectedDeviceId: 'V-1',
          hasConfirmedState: false,
        }),
      );
      const { payload } = await invoke(placeholders.get('device.connect')!, { deviceId: 'V-1' });
      expect(payload.stateConfirmed).toBe(false);
      expect(payload.note).toMatch(/DEVICE_STATE_UNKNOWN/);
    });
  });

  describe('device.disconnect', () => {
    it('calls manager.disconnect for the active deviceId and returns ok:true', async () => {
      const client = primaryClient(state);
      client.isConnected = true;
      client.connectedDeviceId = 'V-1';
      const reg = placeholders.get('device.disconnect')!;
      const { isError, payload } = await invoke(reg, {});
      expect(isError).toBeUndefined();
      expect(payload).toEqual({ ok: true });
      expect(state.manager.disconnect).toHaveBeenCalledWith('V-1');
    });

    it('is a graceful no-op when nothing is connected', async () => {
      const reg = placeholders.get('device.disconnect')!;
      const { isError, payload } = await invoke(reg, {});
      expect(isError).toBeUndefined();
      expect(payload).toEqual({ ok: true });
      expect(state.manager.disconnect).not.toHaveBeenCalled();
    });

    // Slot-routing fix (2026-05-08): defensive teardown — see
    // `sources/audits/ble-slot-routing-2026-05-08.md`.
    // After `device.disconnect`, the slot's client must be disposed so a
    // stray write through this client throws ('Client has been disposed')
    // rather than potentially routing through a leaked adapter handle.
    it('disposes the slot client after disconnect (defensive teardown)', async () => {
      const client = primaryClient(state);
      client.isConnected = true;
      client.connectedDeviceId = 'V-1';
      const reg = placeholders.get('device.disconnect')!;
      const { isError } = await invoke(reg, {});
      expect(isError).toBeUndefined();
      expect(client.dispose).toHaveBeenCalled();
    });

    it('force-closes a captured adapter even after manager.disconnect succeeds', async () => {
      const client = primaryClient(state);
      client.isConnected = true;
      client.connectedDeviceId = 'V-1';
      const fakeAdapter = { disconnect: vi.fn(async () => undefined) };
      client.getAdapter.mockReturnValue(fakeAdapter);
      const reg = placeholders.get('device.disconnect')!;
      await invoke(reg, {});
      expect(state.manager.disconnect).toHaveBeenCalledWith('V-1');
      // Belt-and-suspenders adapter close runs regardless of manager success.
      expect(fakeAdapter.disconnect).toHaveBeenCalled();
    });

    it('still tears down the slot when manager.disconnect rejects', async () => {
      const client = primaryClient(state);
      client.isConnected = true;
      client.connectedDeviceId = 'V-1';
      state.manager.disconnect.mockRejectedValueOnce(new Error('manager kaboom'));
      const reg = placeholders.get('device.disconnect')!;
      const { isError, payload } = await invoke(reg, {});
      // The manager error is rethrown so callers see the failure ...
      expect(isError).toBe(true);
      expect(String(payload.message)).not.toMatch(/manager kaboom/);
      // ... but the defensive teardown still ran: client is disposed,
      // adapter close was attempted, primary slot was reset to a fresh client.
      expect(client.dispose).toHaveBeenCalled();
      expect(state.slots.get('primary')!.client).not.toBe(client as unknown);
    });

    it('calls setMode(Idle) before manager.disconnect on a connected device', async () => {
      const client = primaryClient(state);
      client.isConnected = true;
      client.connectedDeviceId = 'V-1';
      const callOrder: string[] = [];
      client.setMode.mockImplementation(async () => {
        callOrder.push('setMode');
      });
      state.manager.disconnect.mockImplementation(async () => {
        callOrder.push('managerDisconnect');
      });
      const reg = placeholders.get('device.disconnect')!;
      const { isError } = await invoke(reg, {});
      expect(isError).toBeUndefined();
      expect(client.setMode).toHaveBeenCalledWith(FakeTrainingMode.Idle);
      // setMode must precede the BLE teardown.
      expect(callOrder.indexOf('setMode')).toBeLessThan(callOrder.indexOf('managerDisconnect'));
    });

    it('proceeds with BLE disconnect even when setMode(Idle) throws', async () => {
      const client = primaryClient(state);
      client.isConnected = true;
      client.connectedDeviceId = 'V-1';
      client.setMode.mockRejectedValueOnce(new Error('link already dead'));
      const reg = placeholders.get('device.disconnect')!;
      const { isError, payload } = await invoke(reg, {});
      // Tool must succeed: best-effort setMode failure is swallowed.
      expect(isError).toBeUndefined();
      expect(payload).toEqual({ ok: true });
      // BLE teardown still ran despite setMode failure.
      expect(state.manager.disconnect).toHaveBeenCalledWith('V-1');
      expect(client.dispose).toHaveBeenCalled();
    });

    it('skips setMode(Idle) when nothing is connected (graceful no-op path)', async () => {
      // Client isConnected=false — the wasConnected guard must short-circuit
      // both the setMode call and manager.disconnect.
      const client = primaryClient(state);
      client.isConnected = false;
      const reg = placeholders.get('device.disconnect')!;
      const { isError } = await invoke(reg, {});
      expect(isError).toBeUndefined();
      expect(client.setMode).not.toHaveBeenCalled();
      expect(state.manager.disconnect).not.toHaveBeenCalled();
    });
  });

  // ── Slot lifecycle (Step 3 of dual-Voltras) ───────────────────────────
  //
  // Connect / disconnect cooperating with the slots map. New slot creation
  // is the path that actually exercises `state.slots.size` change; the
  // primary-only path is covered exhaustively above. Bridge fan-out is a
  // Step 4 concern, so these tests do not assert on event delivery.
  describe('device.connect / device.disconnect slot lifecycle', () => {
    it("explicit slot:'left' creates a new slot in state.slots after manager.connect resolves", async () => {
      state.manager.devices = [{ id: 'V-1', name: 'Voltra-1', rssi: -50 }];
      const connected = makeFakeClient({
        isConnected: true,
        connectionState: 'connected',
        connectedDeviceId: 'V-1',
      });
      state.manager.connect.mockResolvedValueOnce(connected);
      const reg = placeholders.get('device.connect')!;

      const { isError, payload } = await invoke(reg, { deviceId: 'V-1', slot: 'left' });
      expect(isError).toBeUndefined();
      expect(payload).toEqual({ ok: true, deviceId: 'V-1', stateConfirmed: true });

      // Slot map now has both 'primary' and 'left'.
      expect(state.slots.size).toBe(2);
      expect(state.slots.has('left')).toBe(true);
      // The new slot's client is the one returned by manager.connect — not
      // the placeholder allocated at bootstrap.
      expect(state.slots.get('left')!.client).toBe(connected as unknown);
    });

    it('connecting twice to the same explicit slot returns ALREADY_CONNECTED', async () => {
      state.manager.devices = [
        { id: 'V-1', name: null, rssi: null },
        { id: 'V-2', name: null, rssi: null },
      ];
      const first = makeFakeClient({
        isConnected: true,
        connectionState: 'connected',
        connectedDeviceId: 'V-1',
      });
      state.manager.connect.mockResolvedValueOnce(first);
      const reg = placeholders.get('device.connect')!;
      await invoke(reg, { deviceId: 'V-1', slot: 'left' });

      const second = await invoke(reg, { deviceId: 'V-2', slot: 'left' });
      expect(second.isError).toBe(true);
      expect(second.payload.code).toBe('ALREADY_CONNECTED');
      // Helpful message names the slot.
      expect(String(second.payload.message)).toMatch(/`left`/);
      // No second manager.connect call.
      expect(state.manager.connect).toHaveBeenCalledTimes(1);
    });

    it('connect with no slot when primary is taken returns ALREADY_CONNECTED with the dual-device hint', async () => {
      const client = primaryClient(state);
      client.isConnected = true;
      client.connectedDeviceId = 'V-existing';
      state.manager.devices = [{ id: 'V-1', name: null, rssi: null }];
      const reg = placeholders.get('device.connect')!;
      const { isError, payload } = await invoke(reg, { deviceId: 'V-1' });
      expect(isError).toBe(true);
      expect(payload.code).toBe('ALREADY_CONNECTED');
      // Message should hint at the explicit-slot escape hatch.
      expect(String(payload.message)).toMatch(/Primary slot is already connected/i);
      expect(String(payload.message)).toMatch(/explicit `slot`/i);
    });

    it('rejects a third connected slot with SLOT_LIMIT_EXCEEDED (max 2 connected devices)', async () => {
      // Step 4 of dual-Voltras: the cap counts CONNECTED slots, not total
      // map size. Primary's bootstrap stub (`isConnected=false`) is
      // invisible to the cap, so a true bilateral allocation
      // (`'left'` + `'right'`) succeeds. To trip the cap we have to bind
      // primary first (single-device flow) and THEN attempt left + right.
      state.manager.devices = [
        { id: 'V-PRIMARY', name: null, rssi: null },
        { id: 'V-LEFT', name: null, rssi: null },
        { id: 'V-RIGHT', name: null, rssi: null },
      ];
      const reg = placeholders.get('device.connect')!;

      state.manager.connect.mockResolvedValueOnce(
        makeFakeClient({
          isConnected: true,
          connectionState: 'connected',
          connectedDeviceId: 'V-PRIMARY',
        }),
      );
      await invoke(reg, { deviceId: 'V-PRIMARY' });

      state.manager.connect.mockResolvedValueOnce(
        makeFakeClient({
          isConnected: true,
          connectionState: 'connected',
          connectedDeviceId: 'V-LEFT',
        }),
      );
      await invoke(reg, { deviceId: 'V-LEFT', slot: 'left' });

      // primary + left both connected ⇒ the cap is full.
      const third = await invoke(reg, { deviceId: 'V-RIGHT', slot: 'right' });
      expect(third.isError).toBe(true);
      expect(third.payload.code).toBe('SLOT_LIMIT_EXCEEDED');
      expect(state.slots.has('right')).toBe(false);
    });

    it('allows two non-primary slots when primary is idle (true bilateral)', async () => {
      // The bilateral case the cap relaxation was sized for: primary
      // remains in the map (bootstrap leftover) but isConnected=false,
      // so allocating both `'left'` and `'right'` lands two real devices
      // without tripping the cap.
      state.manager.devices = [
        { id: 'V-LEFT', name: null, rssi: null },
        { id: 'V-RIGHT', name: null, rssi: null },
      ];
      const reg = placeholders.get('device.connect')!;

      state.manager.connect.mockResolvedValueOnce(
        makeFakeClient({
          isConnected: true,
          connectionState: 'connected',
          connectedDeviceId: 'V-LEFT',
        }),
      );
      const r1 = await invoke(reg, { deviceId: 'V-LEFT', slot: 'left' });
      expect(r1.isError).toBeUndefined();

      state.manager.connect.mockResolvedValueOnce(
        makeFakeClient({
          isConnected: true,
          connectionState: 'connected',
          connectedDeviceId: 'V-RIGHT',
        }),
      );
      const r2 = await invoke(reg, { deviceId: 'V-RIGHT', slot: 'right' });
      expect(r2.isError).toBeUndefined();
      expect(state.slots.has('left')).toBe(true);
      expect(state.slots.has('right')).toBe(true);
    });

    it("disconnecting an explicit 'left' slot removes it from state.slots", async () => {
      state.manager.devices = [{ id: 'V-1', name: null, rssi: null }];
      const connected = makeFakeClient({
        isConnected: true,
        connectionState: 'connected',
        connectedDeviceId: 'V-1',
      });
      state.manager.connect.mockResolvedValueOnce(connected);
      await invoke(placeholders.get('device.connect')!, { deviceId: 'V-1', slot: 'left' });
      expect(state.slots.has('left')).toBe(true);

      const r = await invoke(placeholders.get('device.disconnect')!, { slot: 'left' });
      expect(r.isError).toBeUndefined();
      expect(r.payload).toEqual({ ok: true });
      expect(state.manager.disconnect).toHaveBeenCalledWith('V-1');
      // Slot is gone — primary remains.
      expect(state.slots.has('left')).toBe(false);
      expect(state.slots.has('primary')).toBe(true);
    });

    it("disconnecting 'primary' resets the slot in place (does not delete it)", async () => {
      const client = primaryClient(state);
      client.isConnected = true;
      client.connectedDeviceId = 'V-1';
      // Capture the SlotState wrapper before reset — `resetPrimarySlot`
      // mutates `slot.client` in place, so reading from the same reference
      // after the reset would see the new client.
      const beforeSlot = state.slots.get('primary');

      const r = await invoke(placeholders.get('device.disconnect')!, { slot: 'primary' });
      expect(r.isError).toBeUndefined();
      expect(r.payload).toEqual({ ok: true });
      expect(state.manager.disconnect).toHaveBeenCalledWith('V-1');
      // Same SlotState wrapper, still present, but the client field has been
      // reset (the BLE-connected client is replaced by a fresh placeholder).
      expect(state.slots.has('primary')).toBe(true);
      expect(state.slots.get('primary')).toBe(beforeSlot);
      // The original `client` was the BLE-connected handle; after reset the
      // slot points at a freshly-constructed VoltraClient stub.
      expect(state.slots.get('primary')!.client).not.toBe(client as unknown);
    });

    it('rejects slot ids with whitespace at the schema layer (INVALID_INPUT)', async () => {
      const reg = placeholders.get('device.connect')!;
      const { isError, payload } = await invoke(reg, { deviceId: 'V-1', slot: 'left side' });
      expect(isError).toBe(true);
      expect(payload.code).toBe('INVALID_INPUT');
      // Manager is never reached.
      expect(state.manager.connect).not.toHaveBeenCalled();
    });
  });

  describe('device.set_weight', () => {
    it('forwards lbs to client.setWeight and returns ok:true', async () => {
      const reg = placeholders.get('device.set_weight')!;
      const { isError, payload } = await invoke(reg, { lbs: 50 });
      expect(isError).toBeUndefined();
      expect(payload).toEqual({ ok: true, weightChangeWarning: null });
      expect(primaryClient(state).setWeight).toHaveBeenCalledWith(50);
    });

    it('rejects out-of-range lbs with INVALID_INPUT', async () => {
      const reg = placeholders.get('device.set_weight')!;
      const { isError, payload } = await invoke(reg, { lbs: 999 });
      expect(isError).toBe(true);
      expect(payload.code).toBe('INVALID_INPUT');
      expect(primaryClient(state).setWeight).not.toHaveBeenCalled();
    });

    // VW-170. The two triggers are tested apart on purpose: `deriveLoadState`
    // can still read `unloaded` with a set open, when the unit's last report was
    // a release, so an implementation gated on load state alone misses the case
    // that produced the bug (45 lb asked for, 31 lb delivered, 2026-09-07).
    describe('under-tension warning', () => {
      it('warns when a set is active, even though load_state reads unloaded', async () => {
        const slot = state.slots.get('primary')!;
        slot.client.isConnected = true;
        slot.live.snapshotSet = () => ({
          setId: 'set-1',
          sessionId: 'sess-1',
          startedAt: '2026-09-07T10:00:00.000Z',
          reps: [],
          status: 'active',
        });

        const { isError, payload } = await invoke(placeholders.get('device.set_weight')!, {
          lbs: 45,
        });

        expect(isError).toBeUndefined();
        expect(String(payload.weightChangeWarning)).toContain('a set is active');
        expect(String(payload.weightChangeWarning)).toContain('goes slack');
        // A warning, not a refusal: the write still happened.
        expect(payload.ok).toBe(true);
        expect(primaryClient(state).setWeight).toHaveBeenCalledWith(45);
      });

      it('warns when the cable reads loaded with no set open', async () => {
        const slot = state.slots.get('primary')!;
        slot.client.isConnected = true;
        slot.client.guidedLoadState = {
          phase: 'active',
          countdownRemainingMs: null,
          fitnessModeRaw: null,
        };

        const { isError, payload } = await invoke(placeholders.get('device.set_weight')!, {
          lbs: 45,
        });

        expect(isError).toBeUndefined();
        expect(String(payload.weightChangeWarning)).toContain('the cable reads loaded');
        expect(payload.ok).toBe(true);
        expect(primaryClient(state).setWeight).toHaveBeenCalledWith(45);
      });

      it('stays silent with no set open and the cable slack', async () => {
        state.slots.get('primary')!.client.isConnected = true;

        const { payload } = await invoke(placeholders.get('device.set_weight')!, { lbs: 45 });

        expect(payload.weightChangeWarning).toBeNull();
      });

      it('stays silent on a closed set', async () => {
        const slot = state.slots.get('primary')!;
        slot.client.isConnected = true;
        slot.live.snapshotSet = () => ({
          setId: 'set-1',
          sessionId: 'sess-1',
          startedAt: '2026-09-07T10:00:00.000Z',
          reps: [],
          status: 'ended',
        });

        const { payload } = await invoke(placeholders.get('device.set_weight')!, { lbs: 45 });

        expect(payload.weightChangeWarning).toBeNull();
      });
    });
  });

  describe('device.set_mode', () => {
    it('maps the enum NAME back to the SDK numeric value before calling setMode', async () => {
      const reg = placeholders.get('device.set_mode')!;
      const { isError, payload } = await invoke(reg, { mode: 'WeightTraining' });
      expect(isError).toBeUndefined();
      expect(payload).toEqual({ ok: true });
      expect(primaryClient(state).setMode).toHaveBeenCalledWith(FakeTrainingMode.WeightTraining);
    });

    it('rejects "Idle" with INVALID_INPUT (EC-05) — Idle is not user-selectable', async () => {
      const reg = placeholders.get('device.set_mode')!;
      const { isError, payload } = await invoke(reg, { mode: 'Idle' });
      expect(isError).toBe(true);
      expect(payload.code).toBe('INVALID_INPUT');
      expect(primaryClient(state).setMode).not.toHaveBeenCalled();
    });

    it('rejects an unknown mode string with INVALID_INPUT', async () => {
      const reg = placeholders.get('device.set_mode')!;
      const { isError, payload } = await invoke(reg, { mode: 'TimeMachine' });
      expect(isError).toBe(true);
      expect(payload.code).toBe('INVALID_INPUT');
    });

    // <Bug-22>
    it('forwards Rowing to client.setMode (which auto-routes via SDK) — never the legacy strength-arm', async () => {
      // Per A10: the SDK's setMode() encapsulates the two-stage entry
      // for Rowing. MCP just forwards the call; SDK handles routing.
      const reg = placeholders.get('device.set_mode')!;
      const { isError, payload } = await invoke(reg, { mode: 'Rowing' });
      expect(isError).toBeUndefined();
      expect(payload).toEqual({ ok: true });
      expect(primaryClient(state).setMode).toHaveBeenCalledWith(FakeTrainingMode.Rowing);
    });
    // </Bug-22>

    // VW-163: an explicit mode write must re-arm the guard, so the device's
    // echo of that mode is recognised as recovery from an earlier revert.
    it('arms the mode-revert guard so a later matching echo clears a stale latch', async () => {
      const slot = state.slots.get('primary')!;
      slot.modeRevertGuard.arm(FakeTrainingMode.Isokinetic);
      slot.modeRevertGuard.onSettingsUpdate(FakeTrainingMode.WeightTraining);
      expect(slot.modeRevertGuard.isAborted()).toBe(true);

      const reg = placeholders.get('device.set_mode')!;
      await invoke(reg, { mode: 'Isokinetic' });
      slot.modeRevertGuard.onSettingsUpdate(FakeTrainingMode.Isokinetic);

      expect(slot.modeRevertGuard.isAborted()).toBe(false);
    });
  });

  // <Bug-22>
  describe('device.enter_row_mode', () => {
    it('forwards to client.enterRowMode', async () => {
      const reg = placeholders.get('device.enter_row_mode')!;
      const { isError, payload } = await invoke(reg, {});
      expect(isError).toBeUndefined();
      expect(payload).toEqual({ ok: true });
      expect(primaryClient(state).enterRowMode).toHaveBeenCalledTimes(1);
    });

    it('does not invoke setMode or startRow', async () => {
      const reg = placeholders.get('device.enter_row_mode')!;
      await invoke(reg, {});
      expect(primaryClient(state).setMode).not.toHaveBeenCalled();
      expect(primaryClient(state).startRow).not.toHaveBeenCalled();
    });
  });

  describe('device.start_row', () => {
    it('forwards distance to client.startRow', async () => {
      const reg = placeholders.get('device.start_row')!;
      const { isError, payload } = await invoke(reg, { distance: 'M500' });
      expect(isError).toBeUndefined();
      expect(payload).toEqual({ ok: true });
      expect(primaryClient(state).startRow).toHaveBeenCalledWith('M500');
    });

    it('passes undefined to client.startRow when distance is omitted', async () => {
      const reg = placeholders.get('device.start_row')!;
      await invoke(reg, {});
      expect(primaryClient(state).startRow).toHaveBeenCalledWith(undefined);
    });

    it('rejects unknown distance presets with INVALID_INPUT', async () => {
      const reg = placeholders.get('device.start_row')!;
      const { isError, payload } = await invoke(reg, { distance: 'M999' });
      expect(isError).toBe(true);
      expect(payload.code).toBe('INVALID_INPUT');
      expect(primaryClient(state).startRow).not.toHaveBeenCalled();
    });
  });
  // </Bug-22>

  describe('device.set_chains', () => {
    it('forwards lbs to client.setChains', async () => {
      const reg = placeholders.get('device.set_chains')!;
      const { isError, payload } = await invoke(reg, { lbs: 25 });
      expect(isError).toBeUndefined();
      expect(payload).toEqual({ ok: true });
      expect(primaryClient(state).setChains).toHaveBeenCalledWith(25);
    });
  });

  describe('device.set_eccentric', () => {
    it('forwards overloadLbs to client.setEccentric (preferred param name)', async () => {
      const reg = placeholders.get('device.set_eccentric')!;
      const { isError, payload } = await invoke(reg, { overloadLbs: -50 });
      expect(isError).toBeUndefined();
      expect(payload).toEqual({ ok: true, mountLoadWarning: null });
      expect(primaryClient(state).setEccentric).toHaveBeenCalledWith(-50);
    });

    it('accepts the deprecated `percent` alias and still forwards to client.setEccentric', async () => {
      const reg = placeholders.get('device.set_eccentric')!;
      const { isError, payload } = await invoke(reg, { percent: -50 });
      expect(isError).toBeUndefined();
      expect(payload).toEqual({ ok: true, mountLoadWarning: null });
      expect(primaryClient(state).setEccentric).toHaveBeenCalledWith(-50);
    });

    it('rejects overloadLbs outside [-195, 195] with INVALID_INPUT', async () => {
      const reg = placeholders.get('device.set_eccentric')!;
      const { isError, payload } = await invoke(reg, { overloadLbs: 300 });
      expect(isError).toBe(true);
      expect(payload.code).toBe('INVALID_INPUT');
    });

    it('rejects when neither overloadLbs nor percent supplied', async () => {
      const reg = placeholders.get('device.set_eccentric')!;
      const { isError, payload } = await invoke(reg, {});
      expect(isError).toBe(true);
      expect(payload.code).toBe('INVALID_INPUT');
    });

    // VW-274: overload adds load on top of the concentric weight, and the
    // vendor's own docs call the addable amount "configurable up to unlimited"
    // — so the anchor, not the firmware, is what a mount rating protects.
    describe('mount-load gate (VW-274)', () => {
      it('proceeds and reports null warning when the rating covers the peak', async () => {
        state.slots.get('primary')!.live = makeFakeLive({ weightLbs: 100 });
        state.config.mountRatingLbs = 400; // 100 concentric + 100 overload = 200, well under.
        const reg = placeholders.get('device.set_eccentric')!;
        const { isError, payload } = await invoke(reg, { overloadLbs: 100 });
        expect(isError).toBeUndefined();
        expect(payload).toEqual({ ok: true, mountLoadWarning: null });
        expect(primaryClient(state).setEccentric).toHaveBeenCalledWith(100);
      });

      it('refuses INVALID_INPUT before writing when concentric + overload exceeds the rating', async () => {
        state.slots.get('primary')!.live = makeFakeLive({ weightLbs: 150 });
        state.config.mountRatingLbs = 200; // 150 + 100 = 250 > 200.
        const reg = placeholders.get('device.set_eccentric')!;
        const { isError, payload } = await invoke(reg, { overloadLbs: 100 });
        expect(isError).toBe(true);
        expect(payload.code).toBe('INVALID_INPUT');
        expect(payload.message).toContain('eccentric overload peak');
        // Refused before any write.
        expect(primaryClient(state).setEccentric).not.toHaveBeenCalled();
      });

      it('warns, and still writes, when no rating is configured', async () => {
        state.slots.get('primary')!.live = makeFakeLive({ weightLbs: 150 });
        state.config.mountRatingLbs = undefined;
        const reg = placeholders.get('device.set_eccentric')!;
        const { isError, payload } = await invoke(reg, { overloadLbs: 100 });
        expect(isError).toBeUndefined();
        expect(payload.ok).toBe(true);
        expect(String(payload.mountLoadWarning)).toContain('UNKNOWN');
        expect(primaryClient(state).setEccentric).toHaveBeenCalledWith(100);
      });

      it('does not gate a non-positive overload even when a rating is configured', async () => {
        state.slots.get('primary')!.live = makeFakeLive({ weightLbs: 300 });
        state.config.mountRatingLbs = 50; // Would exceed if the concentric weight were checked.
        const reg = placeholders.get('device.set_eccentric')!;
        const { isError, payload } = await invoke(reg, { overloadLbs: -20 });
        expect(isError).toBeUndefined();
        expect(payload).toEqual({ ok: true, mountLoadWarning: null });
      });

      it('falls back to the device ceiling for the concentric weight when it is unknown', async () => {
        // No weightLbs override — snapshotDevice() reports it absent.
        state.config.mountRatingLbs = 250; // 200 (unknown-weight fallback) + 100 = 300 > 250.
        const reg = placeholders.get('device.set_eccentric')!;
        const { isError, payload } = await invoke(reg, { overloadLbs: 100 });
        expect(isError).toBe(true);
        expect(payload.code).toBe('INVALID_INPUT');
      });
    });
  });

  describe('device.unload (VMCP-02.06)', () => {
    it('forwards to client.unloadDevice and returns ok with a read-back', async () => {
      const reg = placeholders.get('device.unload')!;
      const { isError, payload } = await invoke(reg, {});
      expect(isError).toBeUndefined();
      expect(payload.ok).toBe(true);
      expect(payload.read_back).toMatchObject({ verdict: 'confirmed', source: 'device' });
      expect(primaryClient(state).unloadDevice).toHaveBeenCalledTimes(1);
    });

    it('reports an unload the device did not answer as unconfirmed, not done', async () => {
      primaryClient(state).unloadDevice.mockImplementationOnce(async () => {
        primaryClient(state).motorState = 'unknown';
      });
      const { isError, payload } = await invoke(placeholders.get('device.unload')!, {});
      expect(isError).toBeUndefined();
      expect(payload.read_back).toMatchObject({ verdict: 'unconfirmed', source: 'server' });
      expect(payload.read_back).toHaveProperty('unconfirmed_reason');
    });

    it('unloads before exiting a live guided-load flow, so the confirmed release comes first', async () => {
      const client = primaryClient(state);
      client.guidedLoadState.phase = 'active';
      const order: string[] = [];
      client.unloadDevice.mockImplementationOnce(async () => {
        order.push('unload');
      });
      const exit = client.exitGuidedLoad.getMockImplementation();
      client.exitGuidedLoad.mockImplementationOnce(async () => {
        order.push('exit');
        await exit?.();
      });
      await invoke(placeholders.get('device.unload')!, {});
      expect(order).toEqual(['unload', 'exit']);
    });

    // VMCP-02.88 mismatch path: the teardown was asked to end a live flow and
    // the flow is still running afterwards. Reporting ok here is the bug.
    it('fails UNLOAD_UNCONFIRMED when the flow it tore down is still running', async () => {
      const client = primaryClient(state);
      client.guidedLoadState.phase = 'active';
      client.exitGuidedLoad.mockImplementationOnce(async () => undefined);
      const { isError, payload } = await invoke(placeholders.get('device.unload')!, {});
      expect(isError).toBe(true);
      expect(payload.code).toBe('UNLOAD_UNCONFIRMED');
      expect(client.unloadDevice).toHaveBeenCalledTimes(1);
    });
  });

  describe('device.get_state (AC-26)', () => {
    // Phase 0.5.2 reshape: device.get_state now reads its substantive fields
    // (deviceId, weightLbs, trainingMode, damperLevel, chainSettingLbs, the
    // periodic state-report fields, batteryPercent) from `live.snapshotDevice()`
    // — the same source `voltra://device/{slot}/current` reads from. Only
    // `connected`, `connectionState`, and `isRowingActive` come from the live
    // client. This keeps the tool aligned with the resource across the
    // disconnect window so callers see preserved last-known values during
    // the soft-reset gap instead of post-cleanup defaults.

    it('reports a connect waiting on the device to accept, and whether state is confirmed', async () => {
      const slot = state.slots.get('primary')!;
      slot.live = makeFakeLive({ awaitingAcceptance: true });
      primaryClient(state).hasConfirmedState = false;
      const { payload } = await invoke(placeholders.get('device.get_state')!, {});
      expect(payload).toMatchObject({
        connected: false,
        connectionState: 'awaitingAcceptance',
        state_confirmed: false,
      });
    });

    it('reports the event handler failures caught on the slot only once there are some', async () => {
      const slot = state.slots.get('primary')!;
      slot.live = makeFakeLive({});
      const reg = placeholders.get('device.get_state')!;

      const before = await invoke(reg, {});
      slot.listenerFaults = { frame: 2 };
      const after = await invoke(reg, {});

      expect(before.payload.listener_faults).toBeUndefined();
      expect(after.payload.listener_faults).toEqual({ frame: 2 });
    });

    it('composes the response from live.snapshotDevice plus client live state', async () => {
      const slot = state.slots.get('primary')!;
      slot.live = makeFakeLive({
        deviceId: 'V-1',
        weightLbs: 75,
        trainingMode: 'Weight Training',
        batteryPercent: 80,
      });
      const client = primaryClient(state);
      client.isConnected = true;
      client.connectionState = 'connected';
      const localServer = makeFakeServer();
      const localPlaceholders = buildPlaceholderMap(localServer, [...DEVICE_TOOL_NAMES]);
      registerDeviceTools(
        localServer as unknown as Parameters<typeof registerDeviceTools>[0],
        state as unknown as Parameters<typeof registerDeviceTools>[1],
        localPlaceholders as unknown as Parameters<typeof registerDeviceTools>[2],
      );
      const reg = localPlaceholders.get('device.get_state')!;
      const { isError, payload } = await invoke(reg, {});
      expect(isError).toBeUndefined();
      expect(payload).toMatchObject({
        connected: true,
        connectionState: 'connected',
        deviceId: 'V-1',
        weightLbs: 75,
        trainingMode: 'Weight Training',
        batteryPercent: 80,
      });
      expect(typeof payload.trainingMode).toBe('string');
      // No `rssi` field leaks (no SDK source for connected RSSI).
      expect(payload.rssi).toBeUndefined();
    });

    it('omits batteryPercent when live.snapshotDevice has no battery (FIX #6)', async () => {
      // The bridge's settingsToSnapshot drops null battery; the tool only
      // surfaces values that survived that pass.
      const reg = placeholders.get('device.get_state')!;
      const { isError, payload } = await invoke(reg, {});
      expect(isError).toBeUndefined();
      expect(payload).not.toHaveProperty('batteryPercent');
      expect(payload.batteryPercent).toBeUndefined();
    });

    it('reports disconnected without crashing when no device is connected', async () => {
      const reg = placeholders.get('device.get_state')!;
      const { isError, payload } = await invoke(reg, {});
      expect(isError).toBeUndefined();
      expect(payload.connected).toBe(false);
      expect(payload.connectionState).toBe('disconnected');
      expect(payload.deviceId).toBeUndefined();
    });

    it('surfaces damperLevel from live.snapshotDevice', async () => {
      const slot = state.slots.get('primary')!;
      slot.live = makeFakeLive({ damperLevel: 4 });
      const localServer = makeFakeServer();
      const localPlaceholders = buildPlaceholderMap(localServer, [...DEVICE_TOOL_NAMES]);
      registerDeviceTools(
        localServer as unknown as Parameters<typeof registerDeviceTools>[0],
        state as unknown as Parameters<typeof registerDeviceTools>[1],
        localPlaceholders as unknown as Parameters<typeof registerDeviceTools>[2],
      );
      const reg = localPlaceholders.get('device.get_state')!;
      const { isError, payload } = await invoke(reg, {});
      expect(isError).toBeUndefined();
      expect(payload.damperLevel).toBe(4);
    });

    it('omits damperLevel when live.snapshotDevice has no damperLevel', async () => {
      const reg = placeholders.get('device.get_state')!;
      const { isError, payload } = await invoke(reg, {});
      expect(isError).toBeUndefined();
      expect(payload).not.toHaveProperty('damperLevel');
      expect(payload.damperLevel).toBeUndefined();
    });

    it('returns isRowingActive:false when Rowing two-stage has not completed', async () => {
      const client = primaryClient(state);
      client.isConnected = true;
      client.connectionState = 'connected';
      client.isRowingActive = false;
      const reg = placeholders.get('device.get_state')!;
      const { isError, payload } = await invoke(reg, {});
      expect(isError).toBeUndefined();
      expect(payload.isRowingActive).toBe(false);
    });

    it('returns isRowingActive:true when Rowing two-stage has completed', async () => {
      const client = primaryClient(state);
      client.isConnected = true;
      client.connectionState = 'connected';
      client.isRowingActive = true;
      const reg = placeholders.get('device.get_state')!;
      const { isError, payload } = await invoke(reg, {});
      expect(isError).toBeUndefined();
      expect(payload.isRowingActive).toBe(true);
    });

    it('surfaces the periodic state-report fields from live.snapshotDevice', async () => {
      // Wire a fake live that returns state-report fields.
      const slot = state.slots.get('primary')!;
      slot.live = makeFakeLive({
        assistMode: 2,
        trainingModeRaw: 1,
        chainTargetForceTenths: 250,
        weightLbsTenths: 1000,
        eccentricPercentTenths: 50,
      });
      const localServer = makeFakeServer();
      const localPlaceholders = buildPlaceholderMap(localServer, [...DEVICE_TOOL_NAMES]);
      registerDeviceTools(
        localServer as unknown as Parameters<typeof registerDeviceTools>[0],
        state as unknown as Parameters<typeof registerDeviceTools>[1],
        localPlaceholders as unknown as Parameters<typeof registerDeviceTools>[2],
      );
      const reg = localPlaceholders.get('device.get_state')!;
      const { isError, payload } = await invoke(reg, {});
      expect(isError).toBeUndefined();
      expect(payload.assistMode).toBe(2);
      expect(payload.trainingModeRaw).toBe(1);
      expect(payload.chainTargetForceTenths).toBe(250);
      expect(payload.weightLbsTenths).toBe(1000);
      expect(payload.eccentricPercentTenths).toBe(50);
    });

    // VMCP-02.70 — active_mode keys on the settings-update echo (the single
    // reliable mode signal), NOT the engagement value on the periodic state
    // report. Here the user is in Isokinetic but that value reads 1, because it
    // cannot represent Iso/Damper at idle;
    // active_mode must report Isokinetic (= requested_mode), not 'Weight Training'.
    it('surfaces active_mode from the settings-update echo, ignoring the engagement value', async () => {
      const slot = state.slots.get('primary')!;
      slot.live = makeFakeLive({ trainingMode: 'Isokinetic', trainingModeRaw: 1 });
      const reg = placeholders.get('device.get_state')!;
      const { isError, payload } = await invoke(reg, {});
      expect(isError).toBeUndefined();
      expect(payload.requested_mode).toBe('Isokinetic');
      expect(payload.active_mode).toBe('Isokinetic');
      // Deprecated aliases retained for one release; the raw value stays for diagnostics.
      expect(payload.trainingMode).toBe('Isokinetic');
      expect(payload.trainingModeRaw).toBe(1);
    });

    it('active_mode is null and requested_mode null when modes are unknown', async () => {
      const reg = placeholders.get('device.get_state')!;
      const { payload } = await invoke(reg, {});
      expect(payload.requested_mode).toBeNull();
      expect(payload.active_mode).toBeNull();
    });

    it('omits the state-report fields when live.snapshotDevice returns them as undefined', async () => {
      const reg = placeholders.get('device.get_state')!;
      const { isError, payload } = await invoke(reg, {});
      expect(isError).toBeUndefined();
      // Default makeFakeLive returns no state-report fields.
      expect(payload).not.toHaveProperty('assistMode');
      expect(payload).not.toHaveProperty('trainingModeRaw');
      expect(payload).not.toHaveProperty('chainTargetForceTenths');
      expect(payload).not.toHaveProperty('weightLbsTenths');
      expect(payload).not.toHaveProperty('eccentricPercentTenths');
    });

    it('surfaces chainSettingLbs from live.snapshotDevice', async () => {
      const slot = state.slots.get('primary')!;
      slot.live = makeFakeLive({ chainSettingLbs: 50 });
      const localServer = makeFakeServer();
      const localPlaceholders = buildPlaceholderMap(localServer, [...DEVICE_TOOL_NAMES]);
      registerDeviceTools(
        localServer as unknown as Parameters<typeof registerDeviceTools>[0],
        state as unknown as Parameters<typeof registerDeviceTools>[1],
        localPlaceholders as unknown as Parameters<typeof registerDeviceTools>[2],
      );
      const reg = localPlaceholders.get('device.get_state')!;
      const { isError, payload } = await invoke(reg, {});
      expect(isError).toBeUndefined();
      expect(payload.chainSettingLbs).toBe(50);
    });

    it('omits chainSettingLbs when live.snapshotDevice has no chainSettingLbs', async () => {
      const reg = placeholders.get('device.get_state')!;
      const { isError, payload } = await invoke(reg, {});
      expect(isError).toBeUndefined();
      expect(payload).not.toHaveProperty('chainSettingLbs');
    });

    it('returns the same preserved-state values as the resource during the disconnect window (Phase 0.5.2)', async () => {
      // Pre-Phase-0.5.2 the tool read fields off `slot.client.settings`,
      // which the SDK resets to defaults when `resetPrimarySlot` swaps in
      // a fresh client. Meanwhile the resource path served from
      // `live.snapshotDevice()` correctly preserved the last-known values.
      // Both surfaces must agree across the soft-reset window.
      const slot = state.slots.get('primary')!;
      const resourceSnapshot = {
        connected: false,
        deviceId: 'V-097082',
        weightLbs: 75,
        trainingMode: 'Weight Training',
        damperLevel: 5,
        chainSettingLbs: 23,
        assistMode: 2,
        trainingModeRaw: 1,
        weightLbsTenths: 750,
        chainTargetForceTenths: 230,
        eccentricPercentTenths: 1020,
        staleSinceDisconnect: '2026-05-08T00:00:00.000Z',
        isStale: true,
        disconnectedAt: '2026-05-08T00:00:00.000Z',
      };
      slot.live = makeFakeLive(resourceSnapshot);
      // Simulate the post-soft-reset disconnect window: fresh client with
      // default state, while LiveState retains the preserved snapshot.
      // The tool now reads only `isConnected`/`connectionState`/`isRowingActive`
      // from the client, so `settings` is irrelevant for this case.
      const client = primaryClient(state);
      client.isConnected = false;
      client.connectionState = 'disconnected';
      client.connectedDeviceId = null;
      client.isRowingActive = false;
      const localServer = makeFakeServer();
      const localPlaceholders = buildPlaceholderMap(localServer, [...DEVICE_TOOL_NAMES]);
      registerDeviceTools(
        localServer as unknown as Parameters<typeof registerDeviceTools>[0],
        state as unknown as Parameters<typeof registerDeviceTools>[1],
        localPlaceholders as unknown as Parameters<typeof registerDeviceTools>[2],
      );
      const reg = localPlaceholders.get('device.get_state')!;
      const { isError, payload } = await invoke(reg, {});
      expect(isError).toBeUndefined();
      expect(payload).toMatchObject({
        deviceId: 'V-097082',
        weightLbs: 75,
        trainingMode: 'Weight Training',
        damperLevel: 5,
        chainSettingLbs: 23,
        assistMode: 2,
        trainingModeRaw: 1,
        weightLbsTenths: 750,
        chainTargetForceTenths: 230,
        eccentricPercentTenths: 1020,
        staleSinceDisconnect: '2026-05-08T00:00:00.000Z',
        isStale: true,
        disconnectedAt: '2026-05-08T00:00:00.000Z',
      });
      // Tool-only transients reflect LIVE client state, not the snapshot.
      expect(payload.connected).toBe(false);
      expect(payload.connectionState).toBe('disconnected');
      expect(payload.isRowingActive).toBe(false);
    });

    // ── VMCP-02.14: mode-revert latch state surfaced via get_state ──
    describe('VMCP-02.14 — mode_revert_latched exposure', () => {
      it('omits mode_revert_latched when the guard is idle', async () => {
        const reg = placeholders.get('device.get_state')!;
        const { isError, payload } = await invoke(reg, {});
        expect(isError).toBeUndefined();
        expect(payload).not.toHaveProperty('mode_revert_latched');
      });

      it('surfaces requested/actual modes + timestamp when an abort is latched', async () => {
        const slot = state.slots.get('primary')!;
        // Drive the guard into a latched state: arm Rowing, then observe a WT echo.
        slot.modeRevertGuard.arm(3 /* TrainingMode.Rowing */);
        slot.modeRevertGuard.onSettingsUpdate(1 /* TrainingMode.WeightTraining */);

        const reg = placeholders.get('device.get_state')!;
        const { isError, payload } = await invoke(reg, {});
        expect(isError).toBeUndefined();
        expect(payload.mode_revert_latched).toBeDefined();
        expect(payload.mode_revert_latched.requested_mode).toBe('Rowing');
        expect(payload.mode_revert_latched.actual_mode).toBe('Weight Training');
        expect(typeof payload.mode_revert_latched.timestamp_ms).toBe('number');
      });

      it('VW-178: still_active tracks whether the next set.start will refuse', async () => {
        const slot = state.slots.get('primary')!;
        slot.live.applySettings({ trainingMode: 'Weight Training' });
        slot.modeRevertGuard.arm(3 /* Rowing */);
        slot.modeRevertGuard.onSettingsUpdate(1 /* WeightTraining */);

        const reg = placeholders.get('device.get_state')!;
        const latched = (await invoke(reg, {})).payload;
        expect(latched.mode_revert_latched.still_active).toBe(true);

        // The device moves off the reverted-to mode: the latch survives (only
        // a matching echo or an arm for the live mode clears it) but it no
        // longer describes a live condition, so set.start stops refusing.
        slot.live.applySettings({ trainingMode: 'Isokinetic' });
        slot.modeRevertGuard.onSettingsUpdate(7 /* Isokinetic */);
        const spent = (await invoke(reg, {})).payload;
        expect(spent.mode_revert_latched).toBeDefined();
        expect(spent.mode_revert_latched.still_active).toBe(false);
      });

      it('get_state inspection does NOT consume the latch (peek-only)', async () => {
        const slot = state.slots.get('primary')!;
        slot.modeRevertGuard.arm(3);
        slot.modeRevertGuard.onSettingsUpdate(1);

        const reg = placeholders.get('device.get_state')!;
        await invoke(reg, {});
        // Latch must still be present on a second call.
        const { payload } = await invoke(reg, {});
        expect(payload.mode_revert_latched).toBeDefined();
        // And the latch is still there (nothing consumes it).
        expect(slot.modeRevertGuard.isAborted()).toBe(true);
      });
    });

    describe('VW-1026 — motor_state', () => {
      it('reads load_state loaded beside a reported engaged motor', async () => {
        primaryClient(state).isConnected = true;
        primaryClient(state).motorState = 'engaged';
        const { payload } = await invoke(placeholders.get('device.get_state')!, {});
        expect(payload.motor_state).toBe('engaged');
        expect(payload.load_state).toBe('loaded');
        expect(payload).not.toHaveProperty('load_note');
        expect(payload).not.toHaveProperty('motor_state_at');
      });

      it('shows unknown when the client holds no report', async () => {
        Object.assign(primaryClient(state), { isConnected: true, motorState: undefined });
        const { payload } = await invoke(placeholders.get('device.get_state')!, {});
        expect(payload.motor_state).toBe('unknown');
        expect(payload.load_state).toBe('unknown');
        expect(payload.load_note).toContain('device.unload');
      });

      it('shows each slot its own value', async () => {
        const leftClient = makeFakeClient();
        leftClient.motorState = 'unloaded';
        state.slots.set('left', {
          slotId: 'left',
          client: leftClient,
          live: makeFakeLive(),
          coercionWatch: new CoercionWatch(),
          modeRevertGuard: new ModeRevertGuard(),
        });
        primaryClient(state).motorState = 'pending';
        const reg = placeholders.get('device.get_state')!;
        const right = await invoke(reg, {});
        const left = await invoke(reg, { slot: 'left' });
        expect(right.payload.motor_state).toBe('pending');
        expect(left.payload.motor_state).toBe('unloaded');
      });
    });

    // ── VMCP-01.39: comprehensive get_state surface ────────────────────────
    describe('VMCP-01.39 — comprehensive surface', () => {
      it('always emits guided_load, load_state, is_recording, active_set, slot_binding', async () => {
        const reg = placeholders.get('device.get_state')!;
        const { isError, payload } = await invoke(reg, {});
        expect(isError).toBeUndefined();
        expect(payload.guided_load).toEqual({
          phase: 'idle',
          countdown_remaining_ms: null,
          fitness_mode_raw: null,
        });
        expect(payload.is_recording).toBe(false);
        expect(payload.load_state).toBe('unloaded');
        expect(payload.active_set).toBeNull();
        expect(payload.slot_binding).toBeNull();
      });

      it("load_state='loaded' when guided_load.phase is 'active'", async () => {
        const client = primaryClient(state);
        client.isConnected = true;
        client.connectionState = 'connected';
        client.guidedLoadState = {
          phase: 'active',
          countdownRemainingMs: null,
          fitnessModeRaw: 0x0027,
        };
        const reg = placeholders.get('device.get_state')!;
        const { payload } = await invoke(reg, {});
        expect(payload.load_state).toBe('loaded');
        expect(payload.guided_load.phase).toBe('active');
        expect(payload.guided_load.fitness_mode_raw).toBe(0x0027);
      });

      it("load_state='loaded' when guided_load.phase is 'engaging'", async () => {
        const client = primaryClient(state);
        client.isConnected = true;
        client.connectionState = 'connected';
        client.guidedLoadState = {
          phase: 'engaging',
          countdownRemainingMs: null,
          fitnessModeRaw: 0x0026,
        };
        const reg = placeholders.get('device.get_state')!;
        const { payload } = await invoke(reg, {});
        expect(payload.load_state).toBe('loaded');
      });

      it("VW-998: load_state='unknown' with a load_note after a guided-load timeout", async () => {
        const client = primaryClient(state);
        client.isConnected = true;
        client.connectionState = 'connected';
        client.guidedLoadState = {
          phase: 'timeout',
          countdownRemainingMs: null,
          fitnessModeRaw: null,
        };
        Object.assign(client, { motorState: 'unloaded' });
        markGuidedLoadTimeout(state.slots.get('primary') as never);
        const reg = placeholders.get('device.get_state')!;
        const { payload } = await invoke(reg, {});
        expect(payload.load_state).toBe('unknown');
        expect(payload.load_note).toContain('device.unload');
      });

      it('carries no load_note when the load state is known', async () => {
        const reg = placeholders.get('device.get_state')!;
        const { payload } = await invoke(reg, {});
        expect(payload).not.toHaveProperty('load_note');
      });

      it("load_state='loaded' when rowing two-stage is active", async () => {
        const client = primaryClient(state);
        client.isConnected = true;
        client.connectionState = 'connected';
        client.isRowingActive = true;
        const reg = placeholders.get('device.get_state')!;
        const { payload } = await invoke(reg, {});
        expect(payload.load_state).toBe('loaded');
      });

      it("load_state='unloaded' when disconnected even if other flags would say loaded", async () => {
        const client = primaryClient(state);
        client.isConnected = false;
        client.connectionState = 'disconnected';
        client.isRowingActive = true;
        client.guidedLoadState = {
          phase: 'active',
          countdownRemainingMs: null,
          fitnessModeRaw: 0x0027,
        };
        const reg = placeholders.get('device.get_state')!;
        const { payload } = await invoke(reg, {});
        expect(payload.load_state).toBe('unloaded');
      });

      it('is_recording reflects client.isRecording', async () => {
        const client = primaryClient(state);
        client.isConnected = true;
        client.connectionState = 'connected';
        client.isRecording = true;
        const reg = placeholders.get('device.get_state')!;
        const { payload } = await invoke(reg, {});
        expect(payload.is_recording).toBe(true);
        // is_recording alone does NOT promote load_state to loaded.
        expect(payload.load_state).toBe('unloaded');
      });

      it('active_set carries setId/sessionId/repCount when a set is open', async () => {
        const slot = state.slots.get('primary')!;
        slot.live.snapshotSet = () => ({
          setId: 'set-42',
          sessionId: 'sess-7',
          startedAt: '2026-05-12T20:00:00.000Z',
          reps: [{}, {}, {}],
          status: 'active',
        });
        const reg = placeholders.get('device.get_state')!;
        const { payload } = await invoke(reg, {});
        expect(payload.active_set).toEqual({
          set_id: 'set-42',
          session_id: 'sess-7',
          started_at: '2026-05-12T20:00:00.000Z',
          rep_count: 3,
          status: 'active',
        });
      });

      it('slot_binding carries physical_side + bound_at when the deviceId is bound', async () => {
        const slot = state.slots.get('primary')!;
        slot.live = makeFakeLive({ deviceId: 'V-097082' });
        state.slotBindings.get.mockImplementation((id) =>
          id === 'V-097082'
            ? {
                deviceId: id,
                physicalSide: 'left',
                boundAt: '2026-05-01T12:00:00.000Z',
                lastSeen: '2026-05-12T20:00:00.000Z',
              }
            : null,
        );
        const localServer = makeFakeServer();
        const localPlaceholders = buildPlaceholderMap(localServer, [...DEVICE_TOOL_NAMES]);
        registerDeviceTools(
          localServer as unknown as Parameters<typeof registerDeviceTools>[0],
          state as unknown as Parameters<typeof registerDeviceTools>[1],
          localPlaceholders as unknown as Parameters<typeof registerDeviceTools>[2],
        );
        const reg = localPlaceholders.get('device.get_state')!;
        const { payload } = await invoke(reg, {});
        expect(payload.slot_binding).toEqual({
          physical_side: 'left',
          bound_at: '2026-05-01T12:00:00.000Z',
          last_seen: '2026-05-12T20:00:00.000Z',
        });
        expect(state.slotBindings.get).toHaveBeenCalledWith('V-097082');
      });

      it('slot_binding stays visible across the disconnect window via preserved deviceId', async () => {
        // Disconnect-window scenario: client is disconnected, but the
        // preserved DeviceSnapshot still carries the deviceId so the
        // binding lookup keeps working.
        const slot = state.slots.get('primary')!;
        slot.live = makeFakeLive({ deviceId: 'V-097082', isStale: true });
        const client = primaryClient(state);
        client.isConnected = false;
        client.connectionState = 'disconnected';
        client.connectedDeviceId = null;
        state.slotBindings.get.mockImplementation(() => ({
          deviceId: 'V-097082',
          physicalSide: 'right',
          boundAt: '2026-05-01T12:00:00.000Z',
        }));
        const localServer = makeFakeServer();
        const localPlaceholders = buildPlaceholderMap(localServer, [...DEVICE_TOOL_NAMES]);
        registerDeviceTools(
          localServer as unknown as Parameters<typeof registerDeviceTools>[0],
          state as unknown as Parameters<typeof registerDeviceTools>[1],
          localPlaceholders as unknown as Parameters<typeof registerDeviceTools>[2],
        );
        const reg = localPlaceholders.get('device.get_state')!;
        const { payload } = await invoke(reg, {});
        expect(payload.slot_binding).toEqual({
          physical_side: 'right',
          bound_at: '2026-05-01T12:00:00.000Z',
          last_seen: null,
        });
      });
    });
  });

  // ── SDK 0.6.0 mode-config setters ─────────────────────────────────────
  //
  // Each setter tool is a thin passthrough; tests assert the schema gate,
  // the SDK call shape, the structured-error mapping, and (for one setter)
  // slot routing. The MCP schema is intentionally permissive on numeric
  // ranges — the SDK's `InvalidSettingError` is the authoritative gate.

  describe('device.set_damper_level', () => {
    it('forwards level to client.setDamperLevel and returns ok:true', async () => {
      const reg = placeholders.get('device.set_damper_level')!;
      const { isError, payload } = await invoke(reg, { level: 5 });
      expect(isError).toBeUndefined();
      expect(payload).toEqual({ ok: true });
      expect(primaryClient(state).setDamperLevel).toHaveBeenCalledWith(5);
    });

    it('rejects out-of-range level (99) with INVALID_INPUT and never calls SDK', async () => {
      const reg = placeholders.get('device.set_damper_level')!;
      const { isError, payload } = await invoke(reg, { level: 99 });
      expect(isError).toBe(true);
      expect(payload.code).toBe('INVALID_INPUT');
      expect(primaryClient(state).setDamperLevel).not.toHaveBeenCalled();
    });

    it('routes to the slot-specified client (slot:left)', async () => {
      const leftClient = makeFakeClient();
      state.slots.set('left', {
        slotId: 'left',
        client: leftClient,
        live: {},
        coercionWatch: new CoercionWatch(),
        modeRevertGuard: new ModeRevertGuard(),
      } as never as FakeSlot);
      const reg = placeholders.get('device.set_damper_level')!;
      const { isError } = await invoke(reg, { level: 3, slot: 'left' });
      expect(isError).toBeUndefined();
      expect(leftClient.setDamperLevel).toHaveBeenCalledWith(3);
      expect(primaryClient(state).setDamperLevel).not.toHaveBeenCalled();
    });
  });

  describe('device.set_assist_mode', () => {
    it("forwards 'on' to client.setAssistMode and returns ok:true", async () => {
      const reg = placeholders.get('device.set_assist_mode')!;
      const { isError, payload } = await invoke(reg, { mode: 'on' });
      expect(isError).toBeUndefined();
      expect(payload).toEqual({ ok: true });
      expect(primaryClient(state).setAssistMode).toHaveBeenCalledWith('on');
    });

    it("forwards 'off' to client.setAssistMode", async () => {
      const reg = placeholders.get('device.set_assist_mode')!;
      const { isError } = await invoke(reg, { mode: 'off' });
      expect(isError).toBeUndefined();
      expect(primaryClient(state).setAssistMode).toHaveBeenCalledWith('off');
    });

    it('rejects an unknown mode string with INVALID_INPUT', async () => {
      const reg = placeholders.get('device.set_assist_mode')!;
      const { isError, payload } = await invoke(reg, { mode: 'maybe' });
      expect(isError).toBe(true);
      expect(payload.code).toBe('INVALID_INPUT');
      expect(primaryClient(state).setAssistMode).not.toHaveBeenCalled();
    });
  });

  describe('device.set_band_max_force', () => {
    it('forwards lbs to client.setBandMaxForce and returns ok:true', async () => {
      const reg = placeholders.get('device.set_band_max_force')!;
      const { isError, payload } = await invoke(reg, { lbs: 50 });
      expect(isError).toBeUndefined();
      expect(payload).toEqual({ ok: true });
      expect(primaryClient(state).setBandMaxForce).toHaveBeenCalledWith(50);
    });

    it('rejects out-of-range lbs (999) with INVALID_INPUT', async () => {
      const reg = placeholders.get('device.set_band_max_force')!;
      const { isError, payload } = await invoke(reg, { lbs: 999 });
      expect(isError).toBe(true);
      expect(payload.code).toBe('INVALID_INPUT');
      expect(primaryClient(state).setBandMaxForce).not.toHaveBeenCalled();
    });

    it('rejects a sub-15 value at the schema layer without calling the SDK', async () => {
      // The schema bounds now mirror the SDK's valid set (15..70), so a value
      // of 5 that formerly slipped through the loose 0..100 bound to the BLE
      // path is rejected up front with INVALID_INPUT and never reaches the SDK.
      const client = primaryClient(state);
      const reg = placeholders.get('device.set_band_max_force')!;
      const { isError, payload } = await invoke(reg, { lbs: 5 });
      expect(isError).toBe(true);
      expect(payload.code).toBe('INVALID_INPUT');
      expect(client.setBandMaxForce).not.toHaveBeenCalled();
    });
  });

  describe('device.set_isokinetic_target_speed', () => {
    it('forwards mmPerSec to client.setIsokineticTargetSpeed and returns ok:true', async () => {
      const reg = placeholders.get('device.set_isokinetic_target_speed')!;
      const { isError, payload } = await invoke(reg, { mmPerSec: 1500 });
      expect(isError).toBeUndefined();
      expect(payload).toEqual({ ok: true });
      expect(primaryClient(state).setIsokineticTargetSpeed).toHaveBeenCalledWith(1500);
    });

    it('rejects mmPerSec above 2000 with INVALID_INPUT', async () => {
      const reg = placeholders.get('device.set_isokinetic_target_speed')!;
      const { isError, payload } = await invoke(reg, { mmPerSec: 5000 });
      expect(isError).toBe(true);
      expect(payload.code).toBe('INVALID_INPUT');
      expect(primaryClient(state).setIsokineticTargetSpeed).not.toHaveBeenCalled();
    });

    it('rejects an off-step value (1505) at the schema layer without calling the SDK', async () => {
      // `.multipleOf(10)` now enforces the SDK's step-of-10 contract at the
      // tool boundary, so an off-step value fails fast with INVALID_INPUT
      // instead of reaching the SDK's InvalidSettingError on the BLE path.
      const client = primaryClient(state);
      const reg = placeholders.get('device.set_isokinetic_target_speed')!;
      const { isError, payload } = await invoke(reg, { mmPerSec: 1505 });
      expect(isError).toBe(true);
      expect(payload.code).toBe('INVALID_INPUT');
      expect(client.setIsokineticTargetSpeed).not.toHaveBeenCalled();
    });
  });

  describe('device.set_isokinetic_ecc_mode', () => {
    it("forwards 'isokinetic' to client.setIsokineticEccMode and returns ok:true", async () => {
      const reg = placeholders.get('device.set_isokinetic_ecc_mode')!;
      const { isError, payload } = await invoke(reg, { mode: 'isokinetic' });
      expect(isError).toBeUndefined();
      expect(payload).toEqual({ ok: true });
      expect(primaryClient(state).setIsokineticEccMode).toHaveBeenCalledWith('isokinetic');
    });

    it("forwards 'constant' to client.setIsokineticEccMode", async () => {
      const reg = placeholders.get('device.set_isokinetic_ecc_mode')!;
      const { isError } = await invoke(reg, { mode: 'constant' });
      expect(isError).toBeUndefined();
      expect(primaryClient(state).setIsokineticEccMode).toHaveBeenCalledWith('constant');
    });

    it('rejects an unknown mode string with INVALID_INPUT', async () => {
      const reg = placeholders.get('device.set_isokinetic_ecc_mode')!;
      const { isError, payload } = await invoke(reg, { mode: 'sometimes' });
      expect(isError).toBe(true);
      expect(payload.code).toBe('INVALID_INPUT');
      expect(primaryClient(state).setIsokineticEccMode).not.toHaveBeenCalled();
    });
  });

  describe('device.set_isokinetic_ecc_speed_limit', () => {
    it('forwards mmPerSec to client.setIsokineticEccSpeedLimit and returns ok:true', async () => {
      const reg = placeholders.get('device.set_isokinetic_ecc_speed_limit')!;
      const { isError, payload } = await invoke(reg, { mmPerSec: 0 });
      expect(isError).toBeUndefined();
      expect(payload).toEqual({ ok: true });
      // 0 = auto.
      expect(primaryClient(state).setIsokineticEccSpeedLimit).toHaveBeenCalledWith(0);
    });

    it('rejects negative mmPerSec with INVALID_INPUT', async () => {
      const reg = placeholders.get('device.set_isokinetic_ecc_speed_limit')!;
      const { isError, payload } = await invoke(reg, { mmPerSec: -100 });
      expect(isError).toBe(true);
      expect(payload.code).toBe('INVALID_INPUT');
      expect(primaryClient(state).setIsokineticEccSpeedLimit).not.toHaveBeenCalled();
    });

    it('rejects an off-step value (1505) at the schema layer without calling the SDK', async () => {
      // `.multipleOf(10)` enforces the SDK's step-of-10 contract up front, so
      // an off-step limit fails with INVALID_INPUT before any SDK round-trip.
      const client = primaryClient(state);
      const reg = placeholders.get('device.set_isokinetic_ecc_speed_limit')!;
      const { isError, payload } = await invoke(reg, { mmPerSec: 1505 });
      expect(isError).toBe(true);
      expect(payload.code).toBe('INVALID_INPUT');
      expect(client.setIsokineticEccSpeedLimit).not.toHaveBeenCalled();
    });
  });

  describe('device.set_isokinetic_ecc_const_weight', () => {
    it('forwards lbs to client.setIsokineticEccConstWeight and returns ok:true', async () => {
      const reg = placeholders.get('device.set_isokinetic_ecc_const_weight')!;
      const { isError, payload } = await invoke(reg, { lbs: 100 });
      expect(isError).toBeUndefined();
      expect(payload).toEqual({ ok: true });
      expect(primaryClient(state).setIsokineticEccConstWeight).toHaveBeenCalledWith(100);
    });

    it('rejects out-of-range lbs (300) with INVALID_INPUT', async () => {
      const reg = placeholders.get('device.set_isokinetic_ecc_const_weight')!;
      const { isError, payload } = await invoke(reg, { lbs: 300 });
      expect(isError).toBe(true);
      expect(payload.code).toBe('INVALID_INPUT');
      expect(primaryClient(state).setIsokineticEccConstWeight).not.toHaveBeenCalled();
    });

    it('maps a NotConnectedError thrown by the SDK to its code', async () => {
      const client = primaryClient(state);
      client.setIsokineticEccConstWeight.mockRejectedValueOnce(
        new FakeVoltraSDKError('not connected', 'NOT_CONNECTED'),
      );
      const reg = placeholders.get('device.set_isokinetic_ecc_const_weight')!;
      const { isError, payload } = await invoke(reg, { lbs: 50 });
      expect(isError).toBe(true);
      expect(payload.code).toBe('NOT_CONNECTED');
    });
  });

  describe('device.set_isokinetic_ecc_overload_weight', () => {
    it('forwards lbs to client.setIsokineticEccOverloadWeight and returns ok:true', async () => {
      const reg = placeholders.get('device.set_isokinetic_ecc_overload_weight')!;
      const { isError, payload } = await invoke(reg, { lbs: 75 });
      expect(isError).toBeUndefined();
      expect(payload).toEqual({ ok: true });
      expect(primaryClient(state).setIsokineticEccOverloadWeight).toHaveBeenCalledWith(75);
    });

    it('rejects out-of-range lbs (-1) with INVALID_INPUT', async () => {
      const reg = placeholders.get('device.set_isokinetic_ecc_overload_weight')!;
      const { isError, payload } = await invoke(reg, { lbs: -1 });
      expect(isError).toBe(true);
      expect(payload.code).toBe('INVALID_INPUT');
      expect(primaryClient(state).setIsokineticEccOverloadWeight).not.toHaveBeenCalled();
    });

    it('surfaces SDK InvalidSettingError on rejection', async () => {
      const client = primaryClient(state);
      client.setIsokineticEccOverloadWeight.mockRejectedValueOnce(
        new FakeVoltraSDKError('overload weight invalid', 'INVALID_SETTING'),
      );
      const reg = placeholders.get('device.set_isokinetic_ecc_overload_weight')!;
      const { isError, payload } = await invoke(reg, { lbs: 50 });
      expect(isError).toBe(true);
      expect(payload.code).toBe('INVALID_SETTING');
    });
  });

  describe('device.configure_isokinetic (VMCP-02.16)', () => {
    it('writes only the required fields when optionals are omitted', async () => {
      const reg = placeholders.get('device.configure_isokinetic')!;
      const { isError, payload } = await invoke(reg, {
        targetSpeedMmPerSec: 800,
        eccMode: 'isokinetic',
      });
      expect(isError).toBeUndefined();
      expect(payload).toMatchObject({
        ok: true,
        mountLoadWarning: expect.stringContaining('UNKNOWN'),
      });
      const client = primaryClient(state);
      expect(client.setIsokineticTargetSpeed).toHaveBeenCalledWith(800);
      expect(client.setIsokineticEccMode).toHaveBeenCalledWith('isokinetic');
      expect(client.setIsokineticEccSpeedLimit).not.toHaveBeenCalled();
      expect(client.setIsokineticEccConstWeight).not.toHaveBeenCalled();
      expect(client.setIsokineticEccOverloadWeight).not.toHaveBeenCalled();
    });

    it('forwards every supplied field to the matching SDK setter', async () => {
      const reg = placeholders.get('device.configure_isokinetic')!;
      const { isError, payload } = await invoke(reg, {
        targetSpeedMmPerSec: 1200,
        eccMode: 'constant',
        eccSpeedLimitMmPerSec: 600,
        eccConstWeightLbs: 40,
        eccOverloadWeightLbs: 25,
      });
      expect(isError).toBeUndefined();
      expect(payload).toMatchObject({
        ok: true,
        mountLoadWarning: expect.stringContaining('UNKNOWN'),
      });
      const client = primaryClient(state);
      expect(client.setIsokineticTargetSpeed).toHaveBeenCalledWith(1200);
      expect(client.setIsokineticEccMode).toHaveBeenCalledWith('constant');
      expect(client.setIsokineticEccSpeedLimit).toHaveBeenCalledWith(600);
      expect(client.setIsokineticEccConstWeight).toHaveBeenCalledWith(40);
      expect(client.setIsokineticEccOverloadWeight).toHaveBeenCalledWith(25);
    });

    it('rejects out-of-range targetSpeedMmPerSec (3000) before any SDK write', async () => {
      const reg = placeholders.get('device.configure_isokinetic')!;
      const { isError, payload } = await invoke(reg, {
        targetSpeedMmPerSec: 3000,
        eccMode: 'isokinetic',
      });
      expect(isError).toBe(true);
      expect(payload.code).toBe('INVALID_INPUT');
      expect(primaryClient(state).setIsokineticTargetSpeed).not.toHaveBeenCalled();
    });

    it('maps an SDK error thrown mid-sequence to its code', async () => {
      const client = primaryClient(state);
      client.setIsokineticEccMode.mockRejectedValueOnce(
        new FakeVoltraSDKError('not connected', 'NOT_CONNECTED'),
      );
      const reg = placeholders.get('device.configure_isokinetic')!;
      const { isError, payload } = await invoke(reg, {
        targetSpeedMmPerSec: 800,
        eccMode: 'constant',
      });
      expect(isError).toBe(true);
      expect(payload.code).toBe('NOT_CONNECTED');
    });
  });

  describe('device.start_guided_load', () => {
    it('forwards targetWeightLbs to client.startGuidedLoad and returns ok with a read-back', async () => {
      const reg = placeholders.get('device.start_guided_load')!;
      const { isError, payload } = await invoke(reg, { targetWeightLbs: 50 });
      expect(isError).toBeUndefined();
      expect(payload.ok).toBe(true);
      expect(payload.read_back).toMatchObject({
        verdict: 'confirmed',
        source: 'device',
        observed_phase: 'countdown',
      });
      expect(primaryClient(state).startGuidedLoad).toHaveBeenCalledWith({
        targetWeightLbs: 50,
      });
    });

    // VMCP-02.88 mismatch path: the SDK drives the phase off `idle` the moment
    // the trigger lands, so a phase outside the active set afterwards means the
    // flow never started. That is not an `ok`.
    it('fails GUIDED_LOAD_NOT_ARMED when the trigger left the phase at idle', async () => {
      const client = primaryClient(state);
      client.startGuidedLoad.mockImplementationOnce(async () => undefined);
      const reg = placeholders.get('device.start_guided_load')!;
      const { isError, payload } = await invoke(reg, { targetWeightLbs: 50 });
      expect(isError).toBe(true);
      expect(payload.code).toBe('GUIDED_LOAD_NOT_ARMED');
      expect(payload.message).toContain('50 lb');
    });

    it('reports the honest unknown when the device never answers the poll', async () => {
      const client = primaryClient(state);
      client.startGuidedLoad.mockImplementationOnce(async () => {
        client.guidedLoadState.phase = 'armed';
      });
      const reg = placeholders.get('device.start_guided_load')!;
      vi.useFakeTimers();
      try {
        const call = invoke(reg, { targetWeightLbs: 50 });
        await vi.advanceTimersByTimeAsync(MODE_REVERT_WINDOW_MS);
        const { isError, payload } = await call;
        expect(isError).toBeUndefined();
        expect(payload.read_back).toMatchObject({
          verdict: 'unconfirmed',
          source: 'server',
          observed_phase: 'armed',
        });
      } finally {
        vi.useRealTimers();
      }
    });

    // VMCP-02.06 — auto-unload precedes the direct-load trigger by default.
    // An established (non-Idle) requested mode takes the unload branch, unlike
    // the Idle/undefined cold-boot path which drives WeightTraining instead.
    it('auto-invokes client.unloadDevice before startGuidedLoad', async () => {
      const slot = state.slots.get('primary')!;
      slot.live = makeFakeLive({ trainingMode: 'Weight Training' });
      const reg = placeholders.get('device.start_guided_load')!;
      const client = primaryClient(state);
      const callOrder: string[] = [];
      client.unloadDevice.mockImplementationOnce(async () => {
        callOrder.push('unloadDevice');
      });
      client.startGuidedLoad.mockImplementationOnce(async () => {
        callOrder.push('startGuidedLoad');
        client.guidedLoadState.phase = 'countdown';
      });
      const { isError } = await invoke(reg, { targetWeightLbs: 50 });
      expect(isError).toBeUndefined();
      expect(callOrder).toEqual(['unloadDevice', 'startGuidedLoad']);
    });

    it('skips auto-unload when skipUnload:true is passed', async () => {
      const reg = placeholders.get('device.start_guided_load')!;
      const client = primaryClient(state);
      const { isError } = await invoke(reg, { targetWeightLbs: 50, skipUnload: true });
      expect(isError).toBeUndefined();
      expect(client.unloadDevice).not.toHaveBeenCalled();
      expect(client.startGuidedLoad).toHaveBeenCalled();
    });

    // VMCP-02.45 — from Idle the auto-unload (Workout.STOP) does not establish
    // a mode, so the trigger never engages. Drive WeightTraining first instead.
    it('from Idle: sets WeightTraining before startGuidedLoad and skips the unload', async () => {
      const slot = state.slots.get('primary')!;
      slot.live = makeFakeLive({ trainingMode: 'Idle' });
      const client = primaryClient(state);
      const callOrder: string[] = [];
      client.setMode.mockImplementationOnce(async () => {
        callOrder.push('setMode');
      });
      client.startGuidedLoad.mockImplementationOnce(async () => {
        callOrder.push('startGuidedLoad');
        client.guidedLoadState.phase = 'countdown';
      });
      const reg = placeholders.get('device.start_guided_load')!;
      const { isError } = await invoke(reg, { targetWeightLbs: 20 });
      expect(isError).toBeUndefined();
      // WeightTraining = 0x0001 in the SDK enum.
      expect(client.setMode).toHaveBeenCalledWith(0x0001);
      expect(client.unloadDevice).not.toHaveBeenCalled();
      expect(callOrder).toEqual(['setMode', 'startGuidedLoad']);
    });

    it('from Idle with skipUnload:true: still sets WeightTraining, no unload', async () => {
      const slot = state.slots.get('primary')!;
      slot.live = makeFakeLive({ trainingMode: 'Idle' });
      const client = primaryClient(state);
      const reg = placeholders.get('device.start_guided_load')!;
      const { isError } = await invoke(reg, { targetWeightLbs: 20, skipUnload: true });
      expect(isError).toBeUndefined();
      expect(client.setMode).toHaveBeenCalledWith(0x0001);
      expect(client.unloadDevice).not.toHaveBeenCalled();
    });

    it('when NOT in Idle: does not set mode, keeps the auto-unload', async () => {
      const slot = state.slots.get('primary')!;
      slot.live = makeFakeLive({ trainingMode: 'Weight Training' });
      const client = primaryClient(state);
      const reg = placeholders.get('device.start_guided_load')!;
      const { isError } = await invoke(reg, { targetWeightLbs: 50 });
      expect(isError).toBeUndefined();
      expect(client.setMode).not.toHaveBeenCalled();
      expect(client.unloadDevice).toHaveBeenCalledTimes(1);
    });

    // VMCP-02.45 cold-boot gap: on a fresh boot/wake the requested-mode echo
    // (the settings-update echo) has not fired yet, so `trainingMode` is undefined —
    // the exact scenario this preflight targets. An undefined requested mode
    // must be treated like Idle (drive WeightTraining, skip the unload), not
    // fall through to the unload branch and silently inactivity_timeout.
    it('when trainingMode is undefined (cold boot): sets WeightTraining, skips unload', async () => {
      const slot = state.slots.get('primary')!;
      slot.live = makeFakeLive(); // no trainingMode → undefined
      const client = primaryClient(state);
      const callOrder: string[] = [];
      client.setMode.mockImplementationOnce(async () => {
        callOrder.push('setMode');
      });
      client.startGuidedLoad.mockImplementationOnce(async () => {
        callOrder.push('startGuidedLoad');
        client.guidedLoadState.phase = 'countdown';
      });
      const reg = placeholders.get('device.start_guided_load')!;
      const { isError } = await invoke(reg, { targetWeightLbs: 20 });
      expect(isError).toBeUndefined();
      expect(client.setMode).toHaveBeenCalledWith(0x0001);
      expect(client.unloadDevice).not.toHaveBeenCalled();
      expect(callOrder).toEqual(['setMode', 'startGuidedLoad']);
    });

    it('from Idle: a failed setMode surfaces as a structured error, no trigger', async () => {
      const slot = state.slots.get('primary')!;
      slot.live = makeFakeLive({ trainingMode: 'Idle' });
      const client = primaryClient(state);
      client.setMode.mockRejectedValueOnce(
        new FakeVoltraSDKError('mode write failed', 'COMMAND_FAILED'),
      );
      const reg = placeholders.get('device.start_guided_load')!;
      const { isError, payload } = await invoke(reg, { targetWeightLbs: 20 });
      expect(isError).toBe(true);
      expect(payload.code).toBe('COMMAND_FAILED');
      expect(client.startGuidedLoad).not.toHaveBeenCalled();
    });

    // ── VMCP-02.90: the Weight Training gate ───────────────────────────
    //
    // Guided load enters from Weight Training and NOT from Damper (2/2 runs on
    // hardware, VMCP-02.61): the phase holds at `armed` for the SDK's 18s poll
    // window, times out, and the bridge closes the junk set it auto-created.
    // The gate refuses before any of that is written.
    describe('VMCP-02.90 — the Weight Training gate', () => {
      it('Damper + default: refuses with GUIDED_LOAD_MODE_MISMATCH, nothing written', async () => {
        const slot = state.slots.get('primary')!;
        slot.live = makeFakeLive({ trainingMode: 'Damper' });
        const client = primaryClient(state);
        const reg = placeholders.get('device.start_guided_load')!;
        const { isError, payload } = await invoke(reg, { targetWeightLbs: 50 });
        expect(isError).toBe(true);
        expect(payload.code).toBe('GUIDED_LOAD_MODE_MISMATCH');
        expect(payload.message).toContain('Damper');
        expect(client.setMode).not.toHaveBeenCalled();
        expect(client.unloadDevice).not.toHaveBeenCalled();
        expect(client.startGuidedLoad).not.toHaveBeenCalled();
      });

      // Only Weight Training is confirmed to work, so an untested mode is
      // refused rather than assumed to behave like one of the two known ones.
      it('refuses from Isokinetic too — the allowlist is one mode wide', async () => {
        const slot = state.slots.get('primary')!;
        slot.live = makeFakeLive({ trainingMode: 'Isokinetic' });
        const reg = placeholders.get('device.start_guided_load')!;
        const { isError, payload } = await invoke(reg, { targetWeightLbs: 50 });
        expect(isError).toBe(true);
        expect(payload.code).toBe('GUIDED_LOAD_MODE_MISMATCH');
        expect(primaryClient(state).startGuidedLoad).not.toHaveBeenCalled();
      });

      // The memory rule: Damper → WeightTraining → guided load FROM AN
      // UNLOADED STATE. The mode write alone does not slacken the cable, so
      // the pre-trigger unload must still run on the auto-switch path.
      it('Damper + autoSwitchMode: switches, unloads, then triggers', async () => {
        const slot = state.slots.get('primary')!;
        slot.live = makeFakeLive({ trainingMode: 'Damper' });
        const client = primaryClient(state);
        const callOrder: string[] = [];
        client.setMode.mockImplementationOnce(async (mode) => {
          callOrder.push('setMode');
          slot.modeRevertGuard.onSettingsUpdate(mode);
        });
        client.unloadDevice.mockImplementationOnce(async () => {
          callOrder.push('unloadDevice');
        });
        client.startGuidedLoad.mockImplementationOnce(async () => {
          callOrder.push('startGuidedLoad');
          client.guidedLoadState.phase = 'countdown';
        });
        const reg = placeholders.get('device.start_guided_load')!;
        const { isError } = await invoke(reg, { targetWeightLbs: 50, autoSwitchMode: true });
        expect(isError).toBeUndefined();
        expect(client.setMode).toHaveBeenCalledWith(FakeTrainingMode.WeightTraining);
        expect(callOrder).toEqual(['setMode', 'unloadDevice', 'startGuidedLoad']);
      });

      it('autoSwitchMode + skipUnload: still switches, and skips only the unload', async () => {
        const slot = state.slots.get('primary')!;
        slot.live = makeFakeLive({ trainingMode: 'Damper' });
        const client = primaryClient(state);
        client.setMode.mockImplementationOnce(async (mode) => {
          slot.modeRevertGuard.onSettingsUpdate(mode);
        });
        const reg = placeholders.get('device.start_guided_load')!;
        const { isError } = await invoke(reg, {
          targetWeightLbs: 50,
          autoSwitchMode: true,
          skipUnload: true,
        });
        expect(isError).toBeUndefined();
        expect(client.setMode).toHaveBeenCalledWith(FakeTrainingMode.WeightTraining);
        expect(client.unloadDevice).not.toHaveBeenCalled();
        expect(client.startGuidedLoad).toHaveBeenCalled();
      });

      // Fails closed: triggering against a mode the device never confirmed is
      // the same race VW-162 found on the cascade.
      it('autoSwitchMode with no echo: MODE_ECHO_TIMEOUT and no trigger', async () => {
        const slot = state.slots.get('primary')!;
        slot.live = makeFakeLive({ trainingMode: 'Damper' });
        const client = primaryClient(state);
        const reg = placeholders.get('device.start_guided_load')!;
        vi.useFakeTimers();
        try {
          const call = invoke(reg, { targetWeightLbs: 50, autoSwitchMode: true });
          await vi.advanceTimersByTimeAsync(MODE_REVERT_WINDOW_MS + MODE_ECHO_POLL_MS);
          const { isError, payload } = await call;
          expect(isError).toBe(true);
          expect(payload.code).toBe('MODE_ECHO_TIMEOUT');
        } finally {
          vi.useRealTimers();
        }
        expect(client.setMode).toHaveBeenCalledWith(FakeTrainingMode.WeightTraining);
        expect(client.unloadDevice).not.toHaveBeenCalled();
        expect(client.startGuidedLoad).not.toHaveBeenCalled();
      });
    });

    it('forwards optional pollIntervalMs and pollDurationMs when supplied', async () => {
      const reg = placeholders.get('device.start_guided_load')!;
      const { isError } = await invoke(reg, {
        targetWeightLbs: 75,
        pollIntervalMs: 250,
        pollDurationMs: 30000,
      });
      expect(isError).toBeUndefined();
      expect(primaryClient(state).startGuidedLoad).toHaveBeenCalledWith({
        targetWeightLbs: 75,
        pollIntervalMs: 250,
        pollDurationMs: 30000,
      });
    });

    it('rejects out-of-range targetWeightLbs (4) with INVALID_INPUT', async () => {
      const reg = placeholders.get('device.start_guided_load')!;
      const { isError, payload } = await invoke(reg, { targetWeightLbs: 4 });
      expect(isError).toBe(true);
      expect(payload.code).toBe('INVALID_INPUT');
      expect(primaryClient(state).startGuidedLoad).not.toHaveBeenCalled();
    });

    it('rejects out-of-range targetWeightLbs (201) with INVALID_INPUT', async () => {
      const reg = placeholders.get('device.start_guided_load')!;
      const { isError, payload } = await invoke(reg, { targetWeightLbs: 201 });
      expect(isError).toBe(true);
      expect(payload.code).toBe('INVALID_INPUT');
      expect(primaryClient(state).startGuidedLoad).not.toHaveBeenCalled();
    });

    it('surfaces SDK InvalidSettingError on rejection', async () => {
      const client = primaryClient(state);
      client.startGuidedLoad.mockRejectedValueOnce(
        new FakeVoltraSDKError('weight unsupported', 'INVALID_SETTING'),
      );
      const reg = placeholders.get('device.start_guided_load')!;
      const { isError, payload } = await invoke(reg, { targetWeightLbs: 50 });
      expect(isError).toBe(true);
      expect(payload.code).toBe('INVALID_SETTING');
    });

    // ── VMCP-02.15: inactivity-timeout default + override ────────────
    it('VMCP-02.15: stashes default 30s pendingGuidedLoadInactivityMs on the slot', async () => {
      const reg = placeholders.get('device.start_guided_load')!;
      const { isError } = await invoke(reg, { targetWeightLbs: 50 });
      expect(isError).toBeUndefined();
      const slot = state.slots.get('primary')!;
      expect(slot.pendingGuidedLoadInactivityMs).toBe(30_000);
    });

    it('VMCP-02.15: caller can override the inactivity timeout via inactivityTimeoutSeconds', async () => {
      const reg = placeholders.get('device.start_guided_load')!;
      const { isError } = await invoke(reg, {
        targetWeightLbs: 50,
        inactivityTimeoutSeconds: 10,
      });
      expect(isError).toBeUndefined();
      const slot = state.slots.get('primary')!;
      expect(slot.pendingGuidedLoadInactivityMs).toBe(10_000);
    });

    it('VMCP-02.15: rejects out-of-range inactivityTimeoutSeconds (0) with INVALID_INPUT', async () => {
      const reg = placeholders.get('device.start_guided_load')!;
      const { isError, payload } = await invoke(reg, {
        targetWeightLbs: 50,
        inactivityTimeoutSeconds: 0,
      });
      expect(isError).toBe(true);
      expect(payload.code).toBe('INVALID_INPUT');
      expect(primaryClient(state).startGuidedLoad).not.toHaveBeenCalled();
    });

    it('VMCP-02.03: stashes pendingGuidedLoadTargetLbs on the slot for the bridge', async () => {
      const reg = placeholders.get('device.start_guided_load')!;
      const { isError } = await invoke(reg, { targetWeightLbs: 95 });
      expect(isError).toBeUndefined();
      const slot = state.slots.get('primary')!;
      expect(slot.pendingGuidedLoadTargetLbs).toBe(95);
    });

    it('VMCP-02.13: stashes exerciseName / exerciseId on the slot for the bridge', async () => {
      const reg = placeholders.get('device.start_guided_load')!;
      const { isError } = await invoke(reg, {
        targetWeightLbs: 50,
        exerciseName: 'Barbell Squat',
        exerciseId: 'ex-squat-001',
      });
      expect(isError).toBeUndefined();
      const slot = state.slots.get('primary')!;
      expect(slot.pendingGuidedLoadExerciseName).toBe('Barbell Squat');
      expect(slot.pendingGuidedLoadExerciseId).toBe('ex-squat-001');
    });

    it('VW-168a: stashes isWarmup / watch for the set the bridge is about to mint', async () => {
      const reg = placeholders.get('device.start_guided_load')!;
      const { isError } = await invoke(reg, {
        targetWeightLbs: 50,
        isWarmup: true,
        watch: { notifyOn: [{ type: 'rep_count_reached', value: 8 }], inactivityTimeoutMs: 60000 },
      });
      expect(isError).toBeUndefined();
      const slot = state.slots.get('primary')!;
      expect(slot.pendingGuidedLoadIsWarmup).toBe(true);
      expect(slot.pendingGuidedLoadWatch?.notifyOn).toEqual([
        { type: 'rep_count_reached', value: 8 },
      ]);
      expect(slot.pendingGuidedLoadWatch?.inactivityTimeoutMs).toBe(60000);
    });

    it('VW-168a: clears a stale set-intent stash when called without the params', async () => {
      const slot = state.slots.get('primary')!;
      slot.pendingGuidedLoadIsWarmup = true;
      slot.pendingGuidedLoadWatch = { notifyOn: [] };
      const reg = placeholders.get('device.start_guided_load')!;
      const { isError } = await invoke(reg, { targetWeightLbs: 50 });
      expect(isError).toBeUndefined();
      expect(slot.pendingGuidedLoadIsWarmup).toBeUndefined();
      expect(slot.pendingGuidedLoadWatch).toBeUndefined();
    });

    it('VMCP-02.13: clears any stale exercise stash when called without the params', async () => {
      const slot = state.slots.get('primary')!;
      slot.pendingGuidedLoadExerciseName = 'Stale Exercise';
      slot.pendingGuidedLoadExerciseId = 'stale-id';
      const reg = placeholders.get('device.start_guided_load')!;
      const { isError } = await invoke(reg, { targetWeightLbs: 50 });
      expect(isError).toBeUndefined();
      expect(slot.pendingGuidedLoadExerciseName).toBeUndefined();
      expect(slot.pendingGuidedLoadExerciseId).toBeUndefined();
    });
  });

  describe('AC-14: BLE access only via @voltras/node-sdk', () => {
    it('contains zero references to noble or webbluetooth across src/tools/', () => {
      // Walk src/tools/ relative to this test file.
      const here = dirname(fileURLToPath(import.meta.url));
      const toolsDir = resolve(here, '..');
      const offending: string[] = [];
      const banned = /\b(noble|webbluetooth)\b/;
      for (const file of walkTs(toolsDir)) {
        const text = readFileSync(file, 'utf8');
        if (banned.test(text)) {
          offending.push(file);
        }
      }
      expect(offending).toEqual([]);
    });
  });

  // VMCP-01.65: `lease-guard.ts` checks the lease at call entry, which is no
  // help once the handler is already awaiting the device. These cover the
  // re-check on the two multi-step device tools.
  describe('the lease fence', () => {
    /** Hold one setter open so a steal can land while the handler awaits it. */
    function gate(mock: Mock): { issued: Promise<void>; release: () => void } {
      let releaseAll = (): void => {};
      const held = new Promise<void>((resolve) => {
        releaseAll = resolve;
      });
      let markIssued = (): void => {};
      const issued = new Promise<void>((resolve) => {
        markIssued = resolve;
      });
      mock.mockImplementation(async () => {
        markIssued();
        await held;
      });
      return { issued, release: () => releaseAll() };
    }

    it('device.start_guided_load: a steal during the pre-trigger unload never triggers', async () => {
      const slot = state.slots.get('primary')!;
      slot.live = makeFakeLive({ trainingMode: 'Weight Training' });
      const client = primaryClient(state);
      const unload = gate(client.unloadDevice);
      const call = invoke(placeholders.get('device.start_guided_load')!, { targetWeightLbs: 50 });
      await unload.issued;

      state.lease.steal();
      unload.release();
      const { isError, payload } = await call;

      expect(isError).toBe(true);
      expect(payload.code).toBe('LEASE_LOST');
      expect(client.startGuidedLoad).not.toHaveBeenCalled();
      expect(state.channels.events[0]?.meta.tool).toBe('device.start_guided_load');
    });

    it('device.configure_isokinetic: a steal mid-sequence stops the later writes', async () => {
      const client = primaryClient(state);
      const speed = gate(client.setIsokineticTargetSpeed);
      const call = invoke(placeholders.get('device.configure_isokinetic')!, {
        targetSpeedMmPerSec: 300,
        eccMode: 'isokinetic',
        eccConstWeightLbs: 40,
      });
      await speed.issued;

      state.lease.steal();
      speed.release();
      const { isError, payload } = await call;

      expect(isError).toBe(true);
      expect(payload.code).toBe('LEASE_LOST');
      expect(client.setIsokineticEccMode).not.toHaveBeenCalled();
      expect(client.setIsokineticEccConstWeight).not.toHaveBeenCalled();
    });

    // VW-232: the two teardown tools awaited device writes with no fence, so a
    // steal mid-await came back as a read-back failure naming the DEVICE. That
    // reads as a device fault and invites a retry against a device another
    // session now owns. The lease moving is the honest reason.
    it('device.unload: a steal during the teardown fails LEASE_LOST, not UNLOAD_UNCONFIRMED', async () => {
      const client = primaryClient(state);
      // A live flow whose exit does not clear the phase: without the fence this
      // is the exact UNLOAD_UNCONFIRMED path the reviewer found.
      client.guidedLoadState.phase = 'active';
      client.exitGuidedLoad.mockImplementation(async () => undefined);
      const unload = gate(client.unloadDevice);
      const call = invoke(placeholders.get('device.unload')!, {});
      await unload.issued;

      state.lease.steal();
      unload.release();
      const { isError, payload } = await call;

      expect(isError).toBe(true);
      expect(payload.code).toBe('LEASE_LOST');
      expect(payload.read_back).toBeUndefined();
      expect(state.channels.events[0]?.meta.tool).toBe('device.unload');
    });

    it('device.exit_guided_load: a steal during the exit fails LEASE_LOST, not EXIT_UNCONFIRMED', async () => {
      const client = primaryClient(state);
      client.guidedLoadState.phase = 'active';
      const exit = gate(client.exitGuidedLoad);
      const call = invoke(placeholders.get('device.exit_guided_load')!, {});
      await exit.issued;

      state.lease.steal();
      exit.release();
      const { isError, payload } = await call;

      expect(isError).toBe(true);
      expect(payload.code).toBe('LEASE_LOST');
      expect(payload.read_back).toBeUndefined();
      expect(state.channels.events[0]?.meta.tool).toBe('device.exit_guided_load');
    });

    // The other half of VW-232. Both teardown tools are lease-EXEMPT so any
    // client can stop the machine; fencing a non-holder would fail an
    // emergency unload the moment the lease moved under it, which is what the
    // exemption exists to prevent.
    it('device.unload: a non-holder is not fenced when the lease moves', async () => {
      const client = primaryClient(state);
      const strangerPlaceholders = buildPlaceholderMap(makeFakeServer(), [...DEVICE_TOOL_NAMES]);
      registerDeviceTools(
        makeFakeServer() as unknown as Parameters<typeof registerDeviceTools>[0],
        state as unknown as Parameters<typeof registerDeviceTools>[1],
        strangerPlaceholders as unknown as Parameters<typeof registerDeviceTools>[2],
        'some-other-client',
      );
      const unload = gate(client.unloadDevice);
      const call = invoke(strangerPlaceholders.get('device.unload')!, {});
      await unload.issued;

      state.lease.steal();
      unload.release();
      const { isError, payload } = await call;

      expect(isError).toBeUndefined();
      expect(payload.read_back).toMatchObject({ verdict: 'confirmed' });
    });

    // VW-200: `startGuidedLoad` resolves once the trigger is written and the
    // SDK's status poll is armed — the poll then runs for the whole window,
    // long after the handler returned. These model that poll as a repeating
    // write and assert nothing lands after the lease goes.
    describe('the guided-load status poll', () => {
      const POLL_MS = 500;

      /** Every device write this client made, in order. */
      let writes: string[];

      /**
       * Stand in for the SDK's guided-load flow: the trigger arms a status
       * poll that keeps writing until `exitGuidedLoad` stops it. Phase
       * transitions fan out to `onGuidedLoadState` the way the SDK's do.
       */
      function armPoll(client: FakeClient): void {
        let poll: ReturnType<typeof setInterval> | null = null;
        const emit = (phase: string): void => {
          client.guidedLoadState.phase = phase as FakeClient['guidedLoadState']['phase'];
          for (const listener of [...client.guidedLoadListeners]) listener({ phase });
        };
        client.unloadDevice.mockImplementation(async () => {
          writes.push('unloadDevice');
        });
        client.startGuidedLoad.mockImplementation(async () => {
          writes.push('startGuidedLoad');
          // `armed` is the SDK's own synchronous transition; `countdown` is
          // the device answering its first status read. The second emit is
          // what the VMCP-02.88 read-back can actually confirm — without it
          // these tests would sit in the read-back window instead of
          // exercising the fence.
          emit('armed');
          emit('countdown');
          poll = setInterval(() => writes.push('poll'), POLL_MS);
        });
        client.exitGuidedLoad.mockImplementation(async () => {
          writes.push('exitGuidedLoad');
          if (poll !== null) clearInterval(poll);
          poll = null;
          emit('exited');
        });
      }

      beforeEach(() => {
        writes = [];
        vi.useFakeTimers();
        state.slots.get('primary')!.live = makeFakeLive({ trainingMode: 'Weight Training' });
        armPoll(primaryClient(state));
      });

      afterEach(() => {
        vi.useRealTimers();
      });

      it('stops the poll and writes nothing more once the lease is stolen', async () => {
        const { isError } = await invoke(placeholders.get('device.start_guided_load')!, {
          targetWeightLbs: 50,
        });
        expect(isError).toBeUndefined();
        await vi.advanceTimersByTimeAsync(POLL_MS * 2);

        const atSteal = writes.length;
        state.lease.steal();
        await vi.advanceTimersByTimeAsync(POLL_MS * 20);

        // The exit IS the stop, and it is the last thing written.
        expect(writes.slice(atSteal)).toEqual(['exitGuidedLoad']);
        expect(primaryClient(state).exitGuidedLoad).toHaveBeenCalledTimes(1);
      });

      // VMCP-02.88: the read-back holds the handler open for up to the
      // mode-echo window, which is a new place a steal can land. It must come
      // back LEASE_LOST, never a guided-load verdict for a device someone else
      // now owns.
      it('a steal during the read-back fails LEASE_LOST, not a verdict', async () => {
        const client = primaryClient(state);
        // A silent device: armed and nothing more, so the read-back waits.
        client.startGuidedLoad.mockImplementation(async () => {
          writes.push('startGuidedLoad');
          client.guidedLoadState.phase = 'armed';
        });
        const call = invoke(placeholders.get('device.start_guided_load')!, {
          targetWeightLbs: 50,
        });
        await vi.advanceTimersByTimeAsync(MODE_ECHO_POLL_MS);
        state.lease.steal();
        await vi.advanceTimersByTimeAsync(MODE_REVERT_WINDOW_MS);

        const { isError, payload } = await call;
        expect(isError).toBe(true);
        expect(payload.code).toBe('LEASE_LOST');
        expect(payload.read_back).toBeUndefined();
      });

      it('publishes lease_lost for the started flow it had to abandon', async () => {
        await invoke(placeholders.get('device.start_guided_load')!, { targetWeightLbs: 50 });
        state.lease.steal();
        await vi.advanceTimersByTimeAsync(0);

        const lost = state.channels.events.filter((e) => e.meta.event_type === 'lease_lost');
        expect(lost).toHaveLength(1);
        expect(lost[0].meta.tool).toBe('device.start_guided_load');
        expect(lost[0].slot).toBe('primary');
      });

      it('a steal while the trigger is in flight fails LEASE_LOST and stops the poll', async () => {
        const client = primaryClient(state);
        // Hold the trigger open with the poll already running: the SDK arms
        // the poll before `startGuidedLoad` resolves, which is the window the
        // handler used to return LEASE_LOST from with the poll left running.
        let releaseTrigger = (): void => {};
        const triggerHeld = new Promise<void>((resolve) => {
          releaseTrigger = resolve;
        });
        let poll: ReturnType<typeof setInterval> | null = null;
        client.startGuidedLoad.mockImplementation(async () => {
          writes.push('startGuidedLoad');
          client.guidedLoadState.phase = 'armed';
          poll = setInterval(() => writes.push('poll'), POLL_MS);
          await triggerHeld;
        });
        client.exitGuidedLoad.mockImplementation(async () => {
          writes.push('exitGuidedLoad');
          if (poll !== null) clearInterval(poll);
          poll = null;
          client.guidedLoadState.phase = 'exited';
        });

        const call = invoke(placeholders.get('device.start_guided_load')!, {
          targetWeightLbs: 50,
        });
        await vi.advanceTimersByTimeAsync(POLL_MS);
        state.lease.steal();
        releaseTrigger();
        const { isError, payload } = await call;
        const atFailure = writes.length;
        await vi.advanceTimersByTimeAsync(POLL_MS * 20);

        expect(isError).toBe(true);
        expect(payload.code).toBe('LEASE_LOST');
        expect(writes[atFailure - 1]).toBe('exitGuidedLoad');
        expect(writes.slice(atFailure)).toEqual([]);
      });

      // VW-1188: the exit is what stops a late engage, so a failed one must outlive the log line.
      it('a steal whose exit fails leaves the slot reading unknown', async () => {
        const client = primaryClient(state);
        client.motorState = 'unloaded';
        await invoke(placeholders.get('device.start_guided_load')!, { targetWeightLbs: 50 });
        client.exitGuidedLoad.mockRejectedValue(new Error('exit failed'));

        state.lease.steal();
        await vi.advanceTimersByTimeAsync(0);

        expect(readSlotLoadState(state.slots.get('primary') as never)).toBe('unknown');
      });

      it('a steal during the trigger stays LEASE_LOST when the exit fails, and says it may engage', async () => {
        const client = primaryClient(state);
        client.startGuidedLoad.mockImplementation(async () => {
          client.guidedLoadState.phase = 'armed';
          state.lease.steal();
        });
        client.exitGuidedLoad.mockRejectedValue(new Error('exit failed'));

        const { payload } = await invoke(placeholders.get('device.start_guided_load')!, {
          targetWeightLbs: 50,
        });

        expect(payload.code).toBe('LEASE_LOST');
        expect(payload.message).toContain('may still engage');
        expect(readSlotLoadState(state.slots.get('primary') as never)).toBe('unknown');
      });

      it('leaves the poll running while the holder keeps the lease', async () => {
        await invoke(placeholders.get('device.start_guided_load')!, { targetWeightLbs: 50 });
        // A notification with an unchanged generation — the holder refreshing
        // its own claim — must not abort the flow.
        state.lease.touch();
        await vi.advanceTimersByTimeAsync(POLL_MS * 3);

        expect(primaryClient(state).exitGuidedLoad).not.toHaveBeenCalled();
        expect(writes.filter((w) => w === 'poll').length).toBe(3);
        expect(state.channels.events).toHaveLength(0);
      });

      it('detaches on the terminal phase, so a later steal stops nothing', async () => {
        const client = primaryClient(state);
        await invoke(placeholders.get('device.start_guided_load')!, { targetWeightLbs: 50 });
        await client.exitGuidedLoad();
        client.exitGuidedLoad.mockClear();

        state.lease.steal();
        await vi.advanceTimersByTimeAsync(POLL_MS * 4);

        expect(client.exitGuidedLoad).not.toHaveBeenCalled();
        expect(state.channels.events).toHaveLength(0);
      });
    });

    it('leaves a READ tool alone — device.get_state still answers after a steal', async () => {
      state.lease.steal();

      const { isError, payload } = await invoke(placeholders.get('device.get_state')!, {});

      expect(isError).toBeUndefined();
      expect(payload.connected).toBe(false);
      expect(state.channels.events).toHaveLength(0);
    });
  });
});

function walkTs(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === '__tests__') continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...walkTs(full));
    } else if (entry.endsWith('.ts')) {
      out.push(full);
    }
  }
  return out;
}
