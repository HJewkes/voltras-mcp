// VW-1012: a link drop during a set, then a reconnect. The SDK resets its
// client-side recording flag and motor state on every drop, so after the
// reconnect it reads idle and its between-sets stop sends nothing, while the
// unit may still hold the load. `set.end` and `device.get_state` must say the
// load is unknown and how to release it, never stay silent.
//
// The fake client below mirrors the SDK behaviour this depends on: the drop
// resets `isRecording` and `motorState` BEFORE the disconnect is reported, and
// `endSet` writes nothing unless the client's own recording flag is set.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

type ConnState = 'disconnected' | 'connected';
type MotorState = 'unknown' | 'pending' | 'engaged' | 'unloaded';

/** What the unit answers when a connect asks for its motor state; `unknown` is no answer. */
let connectReport: MotorState = 'unloaded';

let connectFails = false;

class FakeVoltraSDKError extends Error {
  readonly code: string;
  constructor(message: string, code: string) {
    super(message);
    this.name = 'VoltraSDKError';
    this.code = code;
  }
}

class FakeVoltraClient {
  isConnected = false;
  connectionState: ConnState = 'disconnected';
  connectedDeviceId: string | null = null;
  private lastDeviceId: string | null = null;
  settings: Record<string, unknown> | undefined = undefined;
  hasConfirmedState = true;
  isRowingActive = false;
  isRecording = false;
  motorState: MotorState = 'unknown';
  guidedLoadState = { phase: 'idle', countdownRemainingMs: null, fitnessModeRaw: null };
  readonly motorWrites: string[] = [];
  private connListeners = new Set<(s: ConnState) => void>();
  private frameListeners = new Set<(frame: unknown) => void>();

  onConnectionStateChange(listener: (s: ConnState) => void): () => void {
    this.connListeners.add(listener);
    return () => this.connListeners.delete(listener);
  }
  onPerRep = noopListener;
  onInProgress = noopListener;
  onSummary = noopListener;
  onSetSummary = noopListener;
  private settingsListeners = new Set<(settings: object) => void>();
  onSettingsUpdate(listener: (settings: object) => void): () => void {
    this.settingsListeners.add(listener);
    return () => this.settingsListeners.delete(listener);
  }
  /** As in the SDK: the listeners hear of it before the client's own motor state follows. */
  reportMotor(motorState: 'engaged' | 'released'): void {
    for (const listener of this.settingsListeners) listener({ motorState });
    this.motorState = motorState === 'released' ? 'unloaded' : 'engaged';
  }
  onFrame(listener: (frame: unknown) => void): () => void {
    this.frameListeners.add(listener);
    return () => this.frameListeners.delete(listener);
  }
  onStateDump = noopListener;
  private guidedListeners = new Set<(state: unknown) => void>();
  onGuidedLoadState(listener: (state: unknown) => void): () => void {
    this.guidedListeners.add(listener);
    return () => this.guidedListeners.delete(listener);
  }
  setWeight = resolved;
  setMode = resolved;
  setChains = resolved;
  setEccentric = resolved;
  /** The link drops while the trigger write is on the wire; the write then fails, or never ends. */
  triggerDrop: 'write fails' | 'write hangs' | undefined;
  async startGuidedLoad(): Promise<void> {
    if (this.triggerDrop === undefined) return this.setGuidedPhase('armed');
    this.dropLink();
    if (this.triggerDrop === 'write hangs') await new Promise<never>(() => undefined);
    throw new Error('write failed');
  }
  exitFails = false;
  /** While set, the stop and unload writes wait on it, and so stay in flight. */
  held: Promise<void> | undefined;
  /** Hold the next motor writes; the returned function lets them end. */
  hold(): () => void {
    const { promise, resolve } = Promise.withResolvers<void>();
    this.held = promise;
    return resolve;
  }
  exitHeld: Promise<void> | undefined;
  holdExit(): () => void {
    const { promise, resolve } = Promise.withResolvers<void>();
    this.exitHeld = promise;
    return resolve;
  }
  /** As in the SDK: a client with no link rejects before it writes. */
  async exitGuidedLoad(): Promise<void> {
    if (!this.isConnected) throw new Error('not connected');
    this.motorWrites.push('exit');
    await this.exitHeld;
    if (this.exitFails || !this.isConnected) throw new Error('exit failed');
    this.setGuidedPhase('exited');
  }
  /** The SDK's phase, which a drop leaves as it was; a fresh client starts at `idle`. */
  setGuidedPhase(phase: string): void {
    this.guidedLoadState = { phase, countdownRemainingMs: null, fitnessModeRaw: null };
    for (const listener of this.guidedListeners) listener(this.guidedLoadState);
  }
  getAdapter(): null {
    return null;
  }
  dispose(): void {}

  async connect(device: { id: string }): Promise<void> {
    this.connectedDeviceId = device.id;
    this.motorState = connectReport;
    this.setConn('connected');
  }
  async disconnect(): Promise<void> {
    this.dropLink();
  }
  readonly recordingState = 'ready';
  async startRecording(): Promise<void> {
    this.motorWrites.push('start');
    this.isRecording = true;
    this.motorState = 'engaged';
  }
  /** As in the SDK: a no-op unless this client's own recording flag is set. */
  async endSet(): Promise<void> {
    if (!this.isRecording) return;
    this.motorWrites.push('stop');
    await this.held;
    this.isRecording = false;
    this.motorState = 'unloaded';
  }
  /** As in the SDK: always writes, and confirms on the device's report. */
  async unloadDevice(): Promise<void> {
    this.motorWrites.push('unload');
    await this.held;
    this.isRecording = false;
    this.motorState = 'unloaded';
  }

  /** The SDK's cleanup on an unexpected drop, then its disconnect report. */
  dropLink(): void {
    this.isRecording = false;
    this.motorState = 'unknown';
    this.lastDeviceId = this.connectedDeviceId;
    this.connectedDeviceId = null;
    this.setConn('disconnected');
  }
  /** The SDK's own auto-reconnect: the same client object, and any answer the unit gives. */
  relink(report: MotorState = 'unknown'): void {
    this.connectedDeviceId = this.lastDeviceId;
    this.motorState = report;
    this.setConn('connected');
  }
  fireFrame(frame: Record<string, number>): void {
    for (const listener of this.frameListeners) listener(frame);
  }
  private setConn(state: ConnState): void {
    this.isConnected = state === 'connected';
    this.connectionState = state;
    for (const listener of this.connListeners) listener(state);
  }
}

function noopListener(): () => void {
  return () => undefined;
}

function resolved(): Promise<void> {
  return Promise.resolve();
}

class FakeVoltraManager {
  readonly devices = [
    { id: 'mock-voltra-001', name: 'VTR-Mock', rssi: -50 },
    { id: 'mock-voltra-002', name: 'VTR-Mock-2', rssi: -55 },
    { id: 'mock-voltra-003', name: 'VTR-Mock-3', rssi: -60 },
  ];
  readonly clients = new Map<string, FakeVoltraClient>();
  static forMock(): FakeVoltraManager {
    return new FakeVoltraManager();
  }
  static forNode(): FakeVoltraManager {
    return new FakeVoltraManager();
  }
  scan(): Promise<typeof this.devices> {
    return Promise.resolve(this.devices);
  }
  async connect(device: { id: string }): Promise<FakeVoltraClient> {
    if (connectFails) throw new Error('connect failed');
    const c = new FakeVoltraClient();
    await c.connect(device);
    this.clients.set(device.id, c);
    return c;
  }
  getClient(deviceId: string): FakeVoltraClient | undefined {
    return this.clients.get(deviceId);
  }
  async disconnect(deviceId: string): Promise<void> {
    await this.clients.get(deviceId)?.disconnect();
    this.clients.delete(deviceId);
  }
  dispose(): void {
    this.clients.clear();
  }
}

vi.mock('@voltras/node-sdk', () => ({
  VoltraSDKError: FakeVoltraSDKError,
  VoltraClient: FakeVoltraClient,
  VoltraManager: FakeVoltraManager,
  TrainingMode: { Idle: 0, WeightTraining: 1, 0: 'Idle', 1: 'WeightTraining' },
  TrainingModeNames: { 0: 'Idle', 1: 'WeightTraining' },
}));

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer, type RegisteredTool } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

const { bootstrapState, getSlot, isDeviceEngaged, mayAnyUnitBeLoaded } =
  await import('../../state/server-state.js');
const { wireEventBridge } = await import('../../state/event-bridge.js');
const { errorResult } = await import('../../tools/helpers.js');
const { registerDeviceTools, isSafetyUnloadWarranted } =
  await import('../../tools/device-tools.js');
const { registerSessionTools } = await import('../../tools/session-tools.js');
const { registerSetTools } = await import('../../tools/set-tools.js');
const { makeVoiceSafety } = await import('../../tools/voice-safety.js');
const { surrenderDevice } = await import('../../tools/device-surrender.js');
const { requestReleaseWhenStill } = await import('../../state/motor-release.js');
const { bindUnit } = await import('../../state/device-load-marks.js');
const { callOffPair } = await import('../../tools/pair-call-off.js');
const { tryGuidedLoadExit } = await import('../../state/device-exit.js');
const { markGuidedLoadTimeout } = await import('../../state/load-state.js');

import { LOCAL_USER_ID } from '../../store/types.js';
import type { ServerState } from '../../state/server-state.js';
import type { ChannelPublisher } from '../../state/channel-publisher.js';
import type { ToolResult } from '../../tools/helpers.js';

// Session tools insist on a placeholder for every tool they install.
const TOOL_NAMES = [
  'device.scan',
  'device.connect',
  'device.disconnect',
  'device.set_weight',
  'device.set_mode',
  'device.set_chains',
  'device.set_eccentric',
  'device.get_state',
  'device.unload',
  'device.start_guided_load',
  'bilateral.cascade',
  'slot.swap',
  'session.start',
  'session.end',
  'session.checkin',
  'session.set_exercise',
  'session.set_lifter',
  'session.list',
  'session.get',
  'session.mark_kind',
  'session.review_list',
  'set.start',
  'set.end',
  'set.live_metrics',
  'set.update',
  'set.get',
] as const;

interface Harness {
  mcp: Client;
  state: ServerState;
  cleanup: () => Promise<void>;
}

async function buildHarness(): Promise<Harness> {
  const dbDir = mkdtempSync(join(tmpdir(), 'vmcp-reconnect-load-'));
  const server = new McpServer(
    { name: 'voltras-mcp', version: '0.1.0' },
    { capabilities: { tools: {}, resources: { subscribe: true } } },
  );
  const starting = (): ToolResult => errorResult({ code: 'STARTING', message: 'starting' });
  const placeholders = new Map<string, RegisteredTool>();
  for (const name of TOOL_NAMES) {
    placeholders.set(
      name,
      server.registerTool(name, { inputSchema: z.object({}).passthrough() }, starting),
    );
  }
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const mcp = new Client({ name: 'vmcp-it', version: '0.0.1' }, { capabilities: {} });
  await Promise.all([mcp.connect(clientTransport), server.connect(serverTransport)]);

  const state = await bootstrapState({
    adapter: 'mock',
    dbPath: join(dbDir, 'it.sqlite'),
    logLevel: 'error',
    autoArm: 'on',
    slotBindingsPath: join(dbDir, 'slot-bindings.json'),
  });
  const channels: ChannelPublisher = { publish: () => undefined, forSlot: () => channels };
  state.channels = channels;
  state.server = server;
  wireEventBridge(state);
  registerDeviceTools(server, state, placeholders);
  registerSessionTools(server, state, placeholders);
  registerSetTools(server, state, placeholders);

  const cleanup = async (): Promise<void> => {
    await mcp.close();
    await server.close();
    state.manager.dispose();
    await state.store.close();
    rmSync(dbDir, { recursive: true, force: true });
  };
  return { mcp, state, cleanup };
}

async function call(
  mcp: Client,
  name: string,
  args: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const result = (await mcp.callTool({ name, arguments: args })) as {
    isError?: boolean;
    content: Array<{ text: string }>;
  };
  const payload = JSON.parse(result.content[0]?.text ?? '{}') as Record<string, unknown>;
  expect(result.isError, JSON.stringify(payload)).toBeUndefined();
  return payload;
}

describe('a reconnect during a set leaves the load unknown, never silent (VW-1012)', () => {
  let h: Harness;
  let device: FakeVoltraClient;

  beforeEach(async () => {
    h = await buildHarness();
    await call(h.mcp, 'device.scan', { timeoutMs: 1000 });
    await call(h.mcp, 'device.connect', { deviceId: 'mock-voltra-001' });
    device = getSlot(h.state).client as unknown as FakeVoltraClient;
    getSlot(h.state).live.applySettings({ weightLbs: 20, trainingMode: 'WeightTraining' });
    await call(h.mcp, 'session.start', { exerciseName: 'Bench Press' });
  });

  afterEach(async () => {
    await h.cleanup();
  });

  async function startSetThenDropAndRelink(): Promise<void> {
    await call(h.mcp, 'set.start');
    expect(device.isRecording).toBe(true);
    device.dropLink();
    device.relink();
    expect(device.isRecording).toBe(false);
  }

  it('set.end reports the load unknown and names device.unload, sending no release', async () => {
    await startSetThenDropAndRelink();

    const setEnd = await call(h.mcp, 'set.end');

    expect(setEnd.motor_stop).toBe('not_recording');
    expect(setEnd.motor_stop_note).toMatch(/device\.unload/);
    expect(setEnd.motor_stop_note).toMatch(/own controls/);
    expect(device.motorWrites).toEqual(['start']);
  });

  it('device.get_state reads load_state unknown with release guidance', async () => {
    await startSetThenDropAndRelink();
    await call(h.mcp, 'set.end');

    const state = await call(h.mcp, 'device.get_state');

    expect(state.load_state).toBe('unknown');
    expect(state.load_note).toMatch(/connection dropped.*device\.unload/s);
  });

  it('keeps the voice stop armed, and device.unload acts at once and settles it', async () => {
    await startSetThenDropAndRelink();
    await call(h.mcp, 'set.end');
    expect(isSafetyUnloadWarranted(h.state, 'primary')).toEqual({
      warranted: true,
      reason: 'load_unknown',
    });

    await call(h.mcp, 'device.unload');

    expect(device.motorWrites).toEqual(['start', 'unload']);
    expect((await call(h.mcp, 'device.get_state')).load_state).toBe('unloaded');
    expect(isSafetyUnloadWarranted(h.state, 'primary').warranted).toBe(false);
  });

  it('clears once the device reports a release on the new connection', async () => {
    await startSetThenDropAndRelink();
    device.motorState = 'unloaded';

    const setEnd = await call(h.mcp, 'set.end');
    const state = await call(h.mcp, 'device.get_state');

    expect(setEnd).not.toHaveProperty('motor_stop_note');
    expect(state.load_state).toBe('unloaded');
    expect(state).not.toHaveProperty('load_note');
  });

  it('reports still on when the new connection reports the motor engaged', async () => {
    await startSetThenDropAndRelink();
    device.motorState = 'engaged';

    const setEnd = await call(h.mcp, 'set.end');

    expect(setEnd.motor_stop_note).toMatch(/motor engaged.*device\.unload/s);
    expect((await call(h.mcp, 'device.get_state')).load_state).toBe('loaded');
  });

  it.each([
    ['loaded by hand', ['engaged'], 'unknown'],
    ['loaded and released by hand', ['engaged', 'released'], 'unloaded'],
  ] as const)('a unit %s, with no frame before the drop, reads so', async (_, reports, load) => {
    for (const report of reports) device.reportMotor(report);
    await Promise.resolve();
    device.dropLink();

    expect((await call(h.mcp, 'device.get_state')).load_state).toBe(load);
    expect(mayAnyUnitBeLoaded(h.state)).toBe(load !== 'unloaded');
  });

  it('raises no warning for a reconnect with nothing loaded before the drop', async () => {
    device.dropLink();
    device.relink('unloaded');

    const state = await call(h.mcp, 'device.get_state');

    expect(state.load_state).toBe('unloaded');
    expect(state).not.toHaveProperty('load_note');
    expect(isSafetyUnloadWarranted(h.state, 'primary').warranted).toBe(false);
  });
});

// VW-1026: a new server process holds no mark and no set, so the unit's own
// report is the only evidence of what the cable is doing.
describe('a fresh server reads the load from what the unit reports (VW-1026)', () => {
  let h: Harness;
  let device: FakeVoltraClient;

  beforeEach(async () => {
    h = await buildHarness();
  });

  afterEach(async () => {
    connectReport = 'unloaded';
    await h.cleanup();
  });

  async function connectReporting(report: MotorState): Promise<Record<string, unknown>> {
    connectReport = report;
    await call(h.mcp, 'device.scan', { timeoutMs: 1000 });
    await call(h.mcp, 'device.connect', { deviceId: 'mock-voltra-001' });
    device = getSlot(h.state).client as unknown as FakeVoltraClient;
    return call(h.mcp, 'device.get_state');
  }

  /** Two complete working reps and the frame that closes the second. */
  function feedTwoReps(): void {
    let sequence = 0;
    const frame = (phase: number, position: number, velocity: number): void => {
      sequence += 1;
      device.fireFrame({
        sequence,
        timestamp: 1000 + sequence * 100,
        phase,
        position,
        velocity,
        force: 50,
      });
    };
    for (let rep = 0; rep < 2; rep += 1) {
      for (const position of [0, 250, 500]) frame(1, position, 850);
      for (const position of [500, 250, 0]) frame(3, position, 500);
    }
    frame(1, 0, 850);
  }

  it('a unit already engaged reads loaded, and the spoken stop acts on it', async () => {
    const state = await connectReporting('engaged');

    expect(state.load_state).toBe('loaded');
    expect(state.active_set).toBeNull();
    expect(isDeviceEngaged(h.state)).toBe(true);
    const voice = makeVoiceSafety(h.state);
    expect(voice.evaluate('primary')).toMatchObject({ warranted: true, reason: 'loaded' });
    await voice.unload('primary');
    expect(device.motorWrites).toEqual(['unload']);
  });

  it('a released unit reads unloaded with no note, no stop and no lease pin', async () => {
    const state = await connectReporting('unloaded');

    expect(state.load_state).toBe('unloaded');
    expect(state).not.toHaveProperty('load_note');
    expect(isSafetyUnloadWarranted(h.state, 'primary').warranted).toBe(false);
    expect(isDeviceEngaged(h.state)).toBe(false);
  });

  it('a silent unit reads unknown and says how to check, claiming no drop', async () => {
    const state = await connectReporting('unknown');

    expect(state.load_state).toBe('unknown');
    expect(state.load_note).toMatch(/unit's own screen.*device\.unload/s);
    expect(state.load_note).not.toMatch(/dropped|reconnect/i);
    expect(isSafetyUnloadWarranted(h.state, 'primary')).toEqual({
      warranted: true,
      reason: 'load_unknown',
    });
  });

  it('a late released report ends the unknown on the next read', async () => {
    expect((await connectReporting('unknown')).load_state).toBe('unknown');
    device.motorState = 'unloaded';

    const state = await call(h.mcp, 'device.get_state');

    expect(state.load_state).toBe('unloaded');
    expect(state).not.toHaveProperty('load_note');
  });

  it('a motor still pending after set.start reads unknown, never unloaded', async () => {
    await connectReporting('unloaded');
    getSlot(h.state).live.applySettings({ weightLbs: 20, trainingMode: 'WeightTraining' });
    await call(h.mcp, 'session.start', { exerciseName: 'Bench Press' });
    await call(h.mcp, 'set.start');
    device.motorState = 'pending';

    expect((await call(h.mcp, 'device.get_state')).load_state).toBe('unknown');
  });

  it.each<[MotorState, RegExp]>([
    ['engaged', /motor engaged.*sent no release.*device\.unload/s],
    ['unknown', /sent no release.*unit's own screen.*device\.unload/s],
  ])('set.end on a set auto-armed on a unit reading %s says it sent none', async (motor, note) => {
    await connectReporting(motor);
    getSlot(h.state).live.applySettings({ weightLbs: 20, trainingMode: 'WeightTraining' });
    await call(h.mcp, 'session.start', { exerciseName: 'Bench Press' });
    feedTwoReps();
    expect(getSlot(h.state).live.set?.autoCreatedBy).toBe('idle_rep');

    const setEnd = await call(h.mcp, 'set.end');

    expect(setEnd.motor_stop).toBe('not_recording');
    expect(setEnd.motor_stop_note).toMatch(note);
    expect(device.motorWrites).toEqual([]);
  });
});

// VW-1193: the unit runs its guided load without the link, so a drop before it
// engaged ends nothing, and the client a reconnect brings has never heard of it.
describe('a link drop while a guided load waits to engage (VW-1193)', () => {
  let h: Harness;

  beforeEach(async () => {
    h = await buildHarness();
    await call(h.mcp, 'device.scan', { timeoutMs: 1000 });
    await call(h.mcp, 'device.connect', { deviceId: 'mock-voltra-001' });
  });

  afterEach(async () => {
    await h.cleanup();
  });

  const unit = (): FakeVoltraClient => getSlot(h.state).client as unknown as FakeVoltraClient;
  const readState = (): Promise<Record<string, unknown>> => call(h.mcp, 'device.get_state');

  async function dropAndReconnect(phase: string): Promise<void> {
    unit().setGuidedPhase(phase);
    unit().dropLink();
    await call(h.mcp, 'device.connect', { deviceId: 'mock-voltra-001' });
    expect(unit().guidedLoadState.phase).toBe('idle');
  }

  it.each([
    ['armed', /connection dropped.*may still engage/s],
    ['countdown', /connection dropped.*may still engage/s],
    ['engaging', /connection dropped.*may still engage/s],
    ['timeout', /timed out and has not been ended.*may still engage/s],
  ])(
    'dropped at %s, reads unknown until an unload has ended the guided load',
    async (phase, note) => {
      await dropAndReconnect(phase);

      const before = await readState();
      expect(before.load_state).toBe('unknown');
      expect(before.load_note).toMatch(note);

      unit().exitFails = true;
      await call(h.mcp, 'device.unload');
      expect(unit().motorWrites).toEqual(['unload', 'exit']);
      expect((await readState()).load_state).toBe('unknown');

      unit().exitFails = false;
      await call(h.mcp, 'device.unload');
      expect((await readState()).load_state).toBe('unloaded');
    },
  );

  // VW-1205: the client reads `armed` only once the trigger write has ended, but the unit may have it.
  it.each(['write fails', 'write hangs'] as const)(
    'dropped during the trigger, where the %s, reads unknown until an unload has sent the exit',
    async (how) => {
      getSlot(h.state).live.applySettings({ weightLbs: 20, trainingMode: 'WeightTraining' });
      const dropped = unit();
      dropped.triggerDrop = how;
      const start = h.mcp.callTool({
        name: 'device.start_guided_load',
        arguments: { targetWeightLbs: 20 },
      });
      await vi.waitFor(() => expect(dropped.isConnected).toBe(false));
      if (how === 'write fails') expect((await start).isError).toBe(true);
      else void start.catch(() => undefined);

      await call(h.mcp, 'device.connect', { deviceId: 'mock-voltra-001' });

      expect((await readState()).load_state).toBe('unknown');
      await call(h.mcp, 'device.unload');
      expect(unit().motorWrites).toEqual(['unload', 'exit']);
      expect((await readState()).load_state).toBe('unloaded');
    },
  );

  it('raises no doubt when the guided load had been ended before the drop', async () => {
    unit().setGuidedPhase('countdown');
    await call(h.mcp, 'device.unload');
    await dropAndReconnect('exited');

    expect((await readState()).load_note ?? '').not.toContain('may still engage');
  });
});

// VW-1200: the doubt belongs to the unit, so it follows the device id across
// slots that are removed, given up or swapped.
describe('a unit in doubt keeps it wherever it reconnects (VW-1200)', () => {
  const UNIT_1 = 'mock-voltra-001';
  const UNIT_2 = 'mock-voltra-002';
  const UNIT_3 = 'mock-voltra-003';
  let h: Harness;

  beforeEach(async () => {
    h = await buildHarness();
    await call(h.mcp, 'device.scan', { timeoutMs: 1000 });
  });

  afterEach(async () => {
    connectFails = false;
    await h.cleanup();
  });

  const unit = (slot: string): FakeVoltraClient =>
    getSlot(h.state, slot).client as unknown as FakeVoltraClient;
  const connect = (slot: string, deviceId: string): Promise<unknown> =>
    call(h.mcp, 'device.connect', { slot, deviceId });
  const loadOf = async (slot: string): Promise<unknown> =>
    (await call(h.mcp, 'device.get_state', { slot })).load_state;

  /**
   * The unit is connected on `slot` and its link drops with its guided load not ended: after a
   * timeout, which leaves no open set to pin the load reading by itself.
   */
  async function dropNotEnded(slot: string): Promise<void> {
    await connect(slot, UNIT_1);
    unit(slot).setGuidedPhase('timeout');
    unit(slot).dropLink();
  }

  it('through device.disconnect on a slot that is removed, until an unload has sent the exit', async () => {
    await connect('left', UNIT_1);
    unit('left').setGuidedPhase('countdown');
    await call(h.mcp, 'device.disconnect', { slot: 'left' });
    expect(h.state.slots.has('left')).toBe(false);

    await connect('right', UNIT_1);

    expect(await loadOf('right')).toBe('unknown');
    await call(h.mcp, 'device.unload', { slot: 'right' });
    expect(unit('right').motorWrites).toEqual(['unload', 'exit']);
    expect(await loadOf('right')).toBe('unloaded');
  });

  it('is not given to another unit on the same slot, and waits for its own', async () => {
    await dropNotEnded('left');
    await connect('left', UNIT_2);
    expect(await loadOf('left')).toBe('unloaded');

    await connect('right', UNIT_1);
    expect(await loadOf('right')).toBe('unknown');
  });

  it('moves from an offline slot to the one the unit connects on, and settles there', async () => {
    await dropNotEnded('primary');

    await connect('left', UNIT_1);

    expect(await loadOf('left')).toBe('unknown');
    expect(mayAnyUnitBeLoaded(h.state)).toBe(true);
    await call(h.mcp, 'device.unload', { slot: 'left' });
    expect(unit('left').motorWrites).toEqual(['unload', 'exit']);
    expect(mayAnyUnitBeLoaded(h.state)).toBe(false);

    await connect('primary', UNIT_2);
    expect(await loadOf('primary')).toBe('unloaded');
  });

  it('stays on the offline slot when the connect fails', async () => {
    await dropNotEnded('primary');
    connectFails = true;

    const result = await h.mcp.callTool({
      name: 'device.connect',
      arguments: { slot: 'left', deviceId: UNIT_1 },
    });

    expect(result.isError).toBe(true);
    expect(await loadOf('primary')).toBe('unknown');
    expect(mayAnyUnitBeLoaded(h.state)).toBe(true);
  });

  it('reads unknown on both slots when both are connected to the unit', async () => {
    await dropNotEnded('primary');
    await connect('left', UNIT_1);

    await connect('primary', UNIT_1);

    expect(await loadOf('left')).toBe('unknown');
    expect(await loadOf('primary')).toBe('unknown');
  });

  describe('through slot.swap', () => {
    beforeEach(async () => {
      await connect('left', UNIT_1);
      await connect('right', UNIT_2);
      // Each unit has its own handle, so a release of one says nothing about the other (VW-1326).
      await call(h.mcp, 'session.start', { slot: 'left', exerciseId: 'cable-chest-press' });
      h.state.liftJoins = new Map([['cable-chest-press', { join: 'apart' }]]);
      await h.state.store.putExerciseSetup({
        id: 'setup-1',
        userId: LOCAL_USER_ID,
        exerciseId: 'cable-chest-press',
        confirmedAt: '2026-01-05T10:00:00.000Z',
        card: { anchor: 'mid', units: 2, coupling: 'independent' },
      });
    });

    it('moves with its unit, and the other unit does not take it', async () => {
      unit('left').setGuidedPhase('countdown');
      unit('left').exitFails = true;
      await call(h.mcp, 'device.unload', { slot: 'left' }).catch(() => undefined);
      expect(getSlot(h.state, 'left').loadUncertainty?.flowMayRun).toBe(true);

      await call(h.mcp, 'slot.swap');

      expect(await loadOf('right')).toBe('unknown');
      expect(await loadOf('left')).toBe('unloaded');
    });

    it.each(['countdown', 'timeout'])(
      'a drop after a swap at %s leaves the exit owed by the unit, not the slot',
      async (phase) => {
        unit('left').setGuidedPhase(phase);
        await call(h.mcp, 'slot.swap');
        unit('right').dropLink();

        await connect('right', UNIT_1);

        expect(await loadOf('right')).toBe('unknown');
        expect(getSlot(h.state, 'left').loadUncertainty).toBeUndefined();
        await call(h.mcp, 'device.unload', { slot: 'right' });
        expect(unit('right').motorWrites).toEqual(['unload', 'exit']);
        expect(await loadOf('right')).toBe('unloaded');
      },
    );

    it('moves a pending release and renames its partner', async () => {
      const [left, right] = [getSlot(h.state, 'left'), getSlot(h.state, 'right')];
      const pending = { status: 'pending' as const, requestedAt: 0 };
      left.motorRelease = {
        ...pending,
        setId: 'set-1',
        partner: { slotId: 'right', setId: 'set-2' },
      };
      left.cableRest = { stillSince: 1 };

      await call(h.mcp, 'slot.swap');

      expect(left.motorRelease).toBeUndefined();
      expect(right.motorRelease).toMatchObject({ setId: 'set-1', partner: { slotId: 'left' } });
      expect(left.cableRest).toBeUndefined();
      expect(right.cableRest).toEqual({ stillSince: 1 });
    });

    it('is refused while a between-sets release is being sent, and settles only its own unit', async () => {
      const [left, right] = [getSlot(h.state, 'left'), getSlot(h.state, 'right')];
      markGuidedLoadTimeout(right);
      unit('left').isRecording = true;
      const letEnd = unit('left').hold();
      left.cableRest = { stillSince: Date.now() - 60_000, lastFrameAt: Date.now() };
      const release = requestReleaseWhenStill(h.state, left, {
        setId: 'set-1',
        startedAt: new Date().toISOString(),
      });
      expect(left.motorRelease?.status).toBe('sending');

      expect(await swapRefusal()).toBe('RELEASE_PENDING');
      letEnd();
      await expect(release).resolves.toBe('confirmed');

      expect(left.motorRelease).toBeUndefined();
      expect(await loadOf('right')).toBe('unknown');
      await call(h.mcp, 'slot.swap');
      expect(await loadOf('left')).toBe('unknown');
    });

    it('is refused while an unload is in flight, so the exit reaches its own unit', async () => {
      const [leftUnit, rightUnit] = [unit('left'), unit('right')];
      markGuidedLoadTimeout(getSlot(h.state, 'right'));
      leftUnit.setGuidedPhase('active');
      const joinOfLift = () => h.state.liftJoins?.get('cable-chest-press')?.join;
      await vi.waitFor(() => expect(joinOfLift()).toBeUndefined());
      await vi.waitFor(() => expect(joinOfLift()).toBe('apart'));
      const letEnd = leftUnit.hold();
      const unload = call(h.mcp, 'device.unload', { slot: 'left' });
      await vi.waitFor(() => expect(leftUnit.motorWrites).toEqual(['unload']));

      expect(await swapRefusal()).toBe('RELEASE_PENDING');
      letEnd();
      await unload;

      expect(leftUnit.motorWrites).toEqual(['unload', 'exit']);
      expect(rightUnit.motorWrites).toEqual([]);
      expect(await loadOf('right')).toBe('unknown');
    });

    async function swapRefusal(): Promise<unknown> {
      const result = await h.mcp.callTool({ name: 'slot.swap', arguments: {} });
      return JSON.parse((result.content as Array<{ text: string }>)[0]!.text).code;
    }
  });

  // A disconnect is never refused, so a write can outlive its slot or its connection.
  describe('when the unit leaves while an unload is in flight', () => {
    it('a surrender still reports every slot, and what the removed one may do', async () => {
      await connect('left', UNIT_1);
      await connect('right', UNIT_2);
      unit('left').setGuidedPhase('countdown');
      const letEnd = unit('left').hold();
      const surrender = surrenderDevice(h.state);
      await vi.waitFor(() => expect(unit('left').motorWrites).toEqual(['unload']));

      await call(h.mcp, 'device.disconnect', { slot: 'left' });
      letEnd();

      const { slots, anyUnloadFailed } = await surrender;
      expect(anyUnloadFailed).toBe(true);
      expect(slots.find((slot) => slot.slotId === 'right')?.unloaded).toBe(true);
      const left = slots.find((slot) => slot.slotId === 'left');
      expect(left?.unloaded).toBe(false);
      expect(left?.error).toMatch(/may still engage.*hands off/s);
    });

    it('an exit that fails after the slot is gone still marks the unit where it is now', async () => {
      await connect('left', UNIT_1);
      unit('left').setGuidedPhase('active');
      const letEnd = unit('left').hold();
      const unload = h.mcp.callTool({ name: 'device.unload', arguments: { slot: 'left' } });
      await vi.waitFor(() => expect(unit('left').motorWrites).toEqual(['unload']));
      await call(h.mcp, 'device.disconnect', { slot: 'left' });
      await connect('right', UNIT_1);

      letEnd();
      await unload;

      expect(getSlot(h.state, 'right').loadUncertainty?.flowMayRun).toBe(true);
      expect(await loadOf('right')).toBe('unknown');
    });

    it('sends no exit to another unit connected on the slot, and does not settle its mark', async () => {
      await connect('left', UNIT_1);
      const old = unit('left');
      old.setGuidedPhase('countdown');
      const letEnd = old.hold();
      const unload = h.mcp.callTool({ name: 'device.unload', arguments: { slot: 'left' } });
      await vi.waitFor(() => expect(old.motorWrites).toEqual(['unload']));
      old.dropLink();
      await connect('left', UNIT_2);
      markGuidedLoadTimeout(getSlot(h.state, 'left'));

      letEnd();
      await unload;

      expect(unit('left').motorWrites).toEqual([]);
      expect(await loadOf('left')).toBe('unknown');
    });

    /** Start an unload of an engaged guided load, and hold its unload or its exit write. */
    async function heldTeardown(
      slot: string,
      during: 'unload' | 'exit',
    ): Promise<() => Promise<void>> {
      const old = unit(slot);
      old.setGuidedPhase('active');
      const letEnd = during === 'unload' ? old.hold() : old.holdExit();
      const teardown = h.mcp.callTool({ name: 'device.unload', arguments: { slot } });
      await vi.waitFor(() => expect(old.motorWrites).toContain(during));
      return async () => {
        letEnd();
        await teardown;
      };
    }

    /** Connected on `slot`, the unit is in doubt until an unload has sent the exit. */
    async function expectExitStillOwed(slot: string): Promise<void> {
      expect(await loadOf(slot)).toBe('unknown');
      await call(h.mcp, 'device.unload', { slot });
      expect(unit(slot).motorWrites).toEqual(['unload', 'exit']);
      expect(await loadOf(slot)).toBe('unloaded');
    }

    const WRITES = ['unload', 'exit'] as const;
    const IN_FLIGHT = ['primary', 'left'].flatMap((slot) => WRITES.map((w) => [slot, w] as const));

    it.each(IN_FLIGHT)(
      'disconnecting %s during the %s keeps the exit owed',
      async (slot, during) => {
        await connect(slot, UNIT_1);
        const end = await heldTeardown(slot, during);
        await call(h.mcp, 'device.disconnect', { slot });
        await end();

        await connect(slot, UNIT_1);

        await expectExitStillOwed(slot);
      },
    );

    it.each(IN_FLIGHT)(
      'the same unit back on %s before the old %s ends still owes the exit',
      async (slot, during) => {
        await connect(slot, UNIT_1);
        const end = await heldTeardown(slot, during);
        await call(h.mcp, 'device.disconnect', { slot });
        await connect(slot, UNIT_1);
        await end();

        await expectExitStillOwed(slot);
      },
    );

    it.each(IN_FLIGHT)(
      'another unit on %s during the %s takes no doubt, and the first keeps its own',
      async (slot, during) => {
        await connect(slot, UNIT_1);
        const end = await heldTeardown(slot, during);
        unit(slot).dropLink();
        await connect(slot, UNIT_2);
        await end();

        expect(unit(slot).motorWrites).toEqual([]);
        expect(await loadOf(slot)).toBe('unloaded');
        await connect('right', UNIT_1);
        await expectExitStillOwed('right');
      },
    );

    // An unload past its deadline records the exit it owes at the drop (VW-1198). A bare exit
    // has no such record, so only its own failure can raise the doubt.
    describe('during a bare exit', () => {
      async function exitCutOffByDisconnect(): Promise<() => Promise<boolean>> {
        await connect('left', UNIT_1);
        const letEnd = unit('left').holdExit();
        const exit = tryGuidedLoadExit(h.state, bindUnit(getSlot(h.state, 'left')));
        await call(h.mcp, 'device.disconnect', { slot: 'left' });
        return async () => {
          letEnd();
          return exit;
        };
      }

      it('a unit on another slot by then takes the doubt there', async () => {
        const end = await exitCutOffByDisconnect();
        await connect('right', UNIT_1);
        expect(getSlot(h.state, 'right').loadUncertainty?.flowMayRun).toBeUndefined();

        expect(await end()).toBe(false);

        expect(getSlot(h.state, 'right').loadUncertainty?.flowMayRun).toBe(true);
      });

      it('a unit on no slot by then has the doubt when it returns', async () => {
        const end = await exitCutOffByDisconnect();

        expect(await end()).toBe(false);

        await connect('right', UNIT_1);
        expect(getSlot(h.state, 'right').loadUncertainty?.flowMayRun).toBe(true);
      });
    });

    it('a between-sets release that never ends does not outlive a reconnect on primary', async () => {
      await connect('primary', UNIT_1);
      await connect('right', UNIT_2);
      const slot = getSlot(h.state, 'primary');
      unit('primary').isRecording = true;
      unit('primary').hold();
      slot.cableRest = { stillSince: Date.now() - 60_000, lastFrameAt: Date.now() };
      void requestReleaseWhenStill(h.state, slot, {
        setId: 'set-1',
        startedAt: new Date().toISOString(),
      });
      expect(slot.releaseInFlight).toBeDefined();

      await call(h.mcp, 'device.disconnect', { slot: 'primary' });
      await connect('primary', UNIT_1);

      expect(slot.releaseInFlight).toBeUndefined();
      await call(h.mcp, 'slot.swap');
    });

    describe('in a paired call-off', () => {
      async function heldCallOff(during: 'unload' | 'exit') {
        await connect('left', UNIT_1);
        await connect('right', UNIT_2);
        unit('left').setGuidedPhase('active');
        unit('right').setGuidedPhase('active');
        const letEnd = during === 'unload' ? unit('left').hold() : unit('left').holdExit();
        const old = unit('left');
        const sides = callOffPair(
          h.state,
          ['left', 'right'].map((slotId) => bindUnit(getSlot(h.state, slotId))),
        );
        await vi.waitFor(() => expect(old.motorWrites).toContain(during));
        return async () => {
          letEnd();
          return sides;
        };
      }

      it.each(WRITES)(
        'a side removed during its %s is reported, and still owes the exit',
        async (during) => {
          const end = await heldCallOff(during);
          await call(h.mcp, 'device.disconnect', { slot: 'left' });

          const sides = await end();

          expect(sides[0]).toMatchObject({
            slot: 'left',
            flow_end: 'failed',
            load_state: 'unknown',
          });
          expect(sides[1]).toMatchObject({ slot: 'right', release: 'confirmed', flow_end: 'sent' });
          await connect('left', UNIT_1);
          await expectExitStillOwed('left');
        },
      );

      it.each(WRITES)(
        'another unit on the slot during the %s gets no exit and no doubt',
        async (during) => {
          const end = await heldCallOff(during);
          unit('left').dropLink();
          await connect('left', UNIT_3);

          const sides = await end();

          expect(sides[0]).toMatchObject({
            slot: 'left',
            flow_end: 'failed',
            load_state: 'unknown',
          });
          expect(unit('left').motorWrites).toEqual([]);
          expect(await loadOf('left')).toBe('unloaded');
          await call(h.mcp, 'device.disconnect', { slot: 'left' });
          await connect('left', UNIT_1);
          await expectExitStillOwed('left');
        },
      );

      it("slot.swap is refused until both of a side's writes have ended", async () => {
        const end = await heldCallOff('exit');
        const refused = await h.mcp.callTool({ name: 'slot.swap', arguments: {} });
        expect(refused.isError).toBe(true);
        await end();
        await call(h.mcp, 'slot.swap');
      });
    });
  });
});
