// VW-1326: two units on one bar whose second side is first seen late, never, or only before a
// link drop. Every release path runs through the real server, its event bridge and a fake SDK.
//
// The fake client mirrors the SDK: a drop resets its recording flag and motor state, `endSet`
// writes nothing without that flag, and `unloadDevice` always writes.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

type ConnState = 'disconnected' | 'connected';
type MotorState = 'unknown' | 'pending' | 'engaged' | 'unloaded';

/** What the unit answers when a connect asks for its motor state; `unknown` is no answer. */
const connectReport: MotorState = 'unloaded';

const connectFails = false;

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

const { bootstrapState, getSlot } = await import('../../state/server-state.js');
const { wireEventBridge } = await import('../../state/event-bridge.js');
const { errorResult } = await import('../../tools/helpers.js');
const { registerDeviceTools } = await import('../../tools/device-tools.js');
const { registerSessionTools } = await import('../../tools/session-tools.js');
const { registerSetTools } = await import('../../tools/set-tools.js');
const { makeVoiceSafety } = await import('../../tools/voice-safety.js');
const { surrenderDevice } = await import('../../tools/device-surrender.js');
const { releaseLoad } = await import('../../control/release-load.js');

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

const SLOTS = ['left', 'right'] as const;
type Slot = (typeof SLOTS)[number];
const BENCH = 'vts-bench-press';
const T0 = Date.parse('2026-01-05T10:00:00.000Z');

let h: Harness;
let units: Record<Slot, FakeVoltraClient>;
let sequence = 0;

const RELEASES = ['stop', 'unload'];
const released = (slot: Slot): boolean =>
  units[slot].motorWrites.some((write) => RELEASES.includes(write));

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: T0 });
  h = await buildHarness();
  await call(h.mcp, 'device.scan', { timeoutMs: 1000 });
  for (const [i, slot] of SLOTS.entries()) {
    await call(h.mcp, 'device.connect', { deviceId: `mock-voltra-00${i + 1}`, slot });
    getSlot(h.state, slot).live.applySettings({ weightLbs: 20, trainingMode: 'WeightTraining' });
  }
  const clientOf = (slot: Slot) => getSlot(h.state, slot).client as unknown as FakeVoltraClient;
  units = { left: clientOf('left'), right: clientOf('right') };
});

afterEach(async () => {
  vi.useRealTimers();
  await h.cleanup();
});

async function openLift(exerciseId = BENCH): Promise<void> {
  for (const slot of SLOTS) await call(h.mcp, 'session.start', { slot, exerciseId });
}

/** One frame on a unit at the present fake time. */
function frame(slot: Slot, phase: number, position: number, velocity: number, force = 500): void {
  sequence += 1;
  units[slot].fireFrame({ sequence, timestamp: Date.now(), phase, position, velocity, force });
}

const advance = (ms: number): void => void vi.setSystemTime(Date.now() + ms);

/** Two full reps and the start of a third, on each named unit together. */
function lift(...slots: Slot[]): void {
  const step = (phase: number, position: number, velocity: number): void => {
    for (const slot of slots) frame(slot, phase, position, velocity);
    advance(100);
  };
  for (let rep = 0; rep < 2; rep += 1) {
    for (const position of [0, 250, 500]) step(1, position, 850);
    for (const position of [500, 250, 0]) step(3, position, 500);
  }
  step(1, 0, 850);
}

/** Both cables held still at one height for `ms`. */
function hold(ms: number, slots: readonly Slot[] = SLOTS, position = 300): void {
  for (let t = 0; t <= ms; t += 100) {
    for (const slot of slots) frame(slot, 1, position, 0);
    advance(100);
  }
}

function stallOnLeft(rightReports: boolean): void {
  for (let t = 0; t <= 8_000; t += 100) {
    frame('left', 1, 300, 0);
    if (rightReports) frame('right', 1, 300, 0, 0);
    advance(100);
  }
}

type Arrival = 'never' | 'dropped' | number;
const ARRIVALS: [string, Arrival][] = [
  ['together', 0],
  ['6 s late', 6_000],
  ['20 s late', 20_000],
  ['60 s late', 60_000],
  ['never reporting', 'never'],
  ['dropped and back', 'dropped'],
];

/** The left unit starts a set; the right one loads the same bar but is seen only as `arrival` says. */
async function startBar(arrival: Arrival): Promise<void> {
  await openLift();
  await call(h.mcp, 'set.start', { slot: 'left' });
  lift('left');
  if (arrival === 'never') {
    units.right.reportMotor('engaged');
    return;
  }
  if (typeof arrival === 'number') advance(Math.max(0, arrival - 1_300));
  await call(h.mcp, 'set.start', { slot: 'right' });
  lift('left', 'right');
  if (arrival !== 'dropped') return;
  units.right.dropLink();
  advance(8_000);
  units.right.relink('engaged');
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

describe('a release on one bar reaches both units', () => {
  describe.each(ARRIVALS)('with the second side %s', (_, arrival) => {
    const PATHS: [string, () => Promise<unknown>][] = [
      ['the release button', () => releaseLoad(h.state)],
      ['the spoken stop', () => spokenStop()],
      ['leaving', () => surrenderDevice(h.state)],
      ['device.unload on one side', () => call(h.mcp, 'device.unload', { slot: 'left' })],
      // The other side shows no force, so only the left one can see that the lifter is stuck.
      ['the stall release, seen on one side', async () => stallOnLeft(arrival !== 'never')],
    ];

    it.each(PATHS)('%s', async (_name, release) => {
      await startBar(arrival);

      await release();
      await settle();

      expect({ left: released('left'), right: released('right') }).toEqual({
        left: true,
        right: true,
      });
    });

    it('the end of the set, first on one side and then on the other', async () => {
      await startBar(arrival);

      const reporting = arrival === 'never' ? (['left'] as const) : SLOTS;
      for (const slot of reporting) {
        await call(h.mcp, 'set.end', { slot });
        hold(3_000, reporting);
        await settle();
        expect(released('right'), `after the set on ${slot} ended`).toBe(released('left'));
      }

      expect(released('left')).toBe(true);
    });
  });
});

async function spokenStop(): Promise<void> {
  const voice = makeVoiceSafety(h.state);
  await Promise.all(
    voice
      .connectedSlots()
      .filter((slot) => voice.evaluate(slot).warranted)
      .map((slot) => voice.unload(slot)),
  );
}

describe('a second side that starts or comes back after the release went out', () => {
  const unloads = (slot: Slot): number =>
    units[slot].motorWrites.filter((write) => write === 'unload').length;
  const refusal = async (slot: Slot): Promise<unknown> => {
    const result = await h.mcp.callTool({ name: 'set.start', arguments: { slot } });
    return JSON.parse((result.content as Array<{ text: string }>)[0]!.text).code;
  };

  async function releaseLeftInItsSet(): Promise<void> {
    await openLift();
    await call(h.mcp, 'set.start', { slot: 'left' });
    lift('left');
    await call(h.mcp, 'device.unload', { slot: 'left' });
  }

  it('is not loaded by set.start while the released set is open', async () => {
    await releaseLeftInItsSet();

    expect(await refusal('right')).toBe('START_CALLED_OFF');

    expect(units.right.motorWrites).not.toContain('start');
  });

  it('starts again once the released set has ended', async () => {
    await releaseLeftInItsSet();
    await call(h.mcp, 'set.end', { slot: 'left' });

    for (const slot of SLOTS) await call(h.mcp, 'set.start', { slot });

    expect(units.right.motorWrites.at(-1)).toBe('start');
  });

  it('is released when its set opens by itself on a loaded unit', async () => {
    await releaseLeftInItsSet();
    units.right.reportMotor('engaged');
    const before = unloads('right');

    lift('right');
    await settle();

    expect(getSlot(h.state, 'right').live.set?.autoCreatedBy).toBe('idle_rep');
    expect(unloads('right')).toBe(before + 1);
  });

  it('is left alone when both sides were loaded again', async () => {
    await releaseLeftInItsSet();
    for (const slot of SLOTS) units[slot].reportMotor('engaged');
    const before = unloads('right');

    lift('right');
    await settle();

    expect(unloads('right')).toBe(before);
  });

  it('is called off when its start was on its way', async () => {
    await openLift();
    await call(h.mcp, 'set.start', { slot: 'left' });
    const { promise, resolve } = Promise.withResolvers<void>();
    const start = units.right.startRecording.bind(units.right);
    units.right.startRecording = () => promise.then(start);
    const starting = refusal('right');
    await vi.waitFor(() => expect(getSlot(h.state, 'right').setStartInFlight).toBe(true));
    await settle();

    await call(h.mcp, 'device.unload', { slot: 'left' });
    resolve();

    expect(await starting).toBe('START_CALLED_OFF');
    await settle();
    expect(units.right.motorWrites.at(-1)).toBe('unload');
  });

  describe('when its link was down for the release', () => {
    beforeEach(async () => {
      await startBar(6_000);
      units.right.dropLink();
      const answer = await call(h.mcp, 'device.unload', { slot: 'left' });
      expect(answer.warning).toMatch(/right \(offline\).*may be loaded/s);
      expect(unloads('right')).toBe(0);
    });

    it('is released as soon as it is back, once', async () => {
      units.right.relink('engaged');
      hold(500);
      await settle();
      expect(unloads('right')).toBe(1);
    });

    it('is not written to when it comes back unloaded', async () => {
      units.right.relink('unloaded');
      getSlot(h.state, 'right').loadUncertainty = undefined as never;
      hold(500);
      await settle();
      expect(unloads('right')).toBe(0);
    });

    it('is not written to once a new set was started on purpose', async () => {
      await call(h.mcp, 'set.end', { slot: 'left' });
      await call(h.mcp, 'set.start', { slot: 'left' });
      units.right.relink('engaged');
      await settle();
      expect(unloads('right')).toBe(0);
    });
  });
});

describe('the end of a set', () => {
  it('waits for a second side whose set opened after the first one ended', async () => {
    await openLift();
    await call(h.mcp, 'set.start', { slot: 'left' });
    lift('left');
    await call(h.mcp, 'set.end', { slot: 'left' });
    await call(h.mcp, 'set.start', { slot: 'right' });

    hold(3_000);
    await settle();
    expect(released('left')).toBe(false);

    await call(h.mcp, 'set.end', { slot: 'right' });
    await settle();
    expect(SLOTS.map(released)).toEqual([true, true]);
  });

  it('waits while a unit that has shown no rep is moving', async () => {
    await startBar('never');
    hold(3_000, ['left']);
    frame('right', 1, 100, 850);

    await call(h.mcp, 'set.end', { slot: 'left' });
    await settle();

    expect(SLOTS.map(released)).toEqual([false, false]);
  });

  it('says that both units were released', async () => {
    await startBar('never');
    hold(3_000, ['left']);

    const answer = await call(h.mcp, 'set.end', { slot: 'left' });

    expect(answer).toMatchObject({
      motor_stop: 'confirmed',
      motor_stop_note: 'Released both units.',
    });
    expect(h.state.barRelease?.sides).toEqual([
      { slot: 'left', verdict: 'confirmed' },
      { slot: 'right', verdict: 'confirmed' },
    ]);
  });

  it('says which unit may be loaded when it does not confirm', async () => {
    await startBar('never');
    hold(3_000, ['left']);
    units.right.unloadDevice = () => Promise.resolve();

    const answer = await call(h.mcp, 'set.end', { slot: 'left' });

    expect(answer.motor_stop_note).toMatch(/right may be loaded/);
  });
});

describe('a setup card', () => {
  const PRESS = 'cable-chest-press';

  async function press(card: object | undefined): Promise<void> {
    if (card !== undefined) {
      await h.state.store.putExerciseSetup({
        id: 'setup-1',
        userId: 'local',
        exerciseId: PRESS,
        confirmedAt: new Date(T0).toISOString(),
        card: { anchor: 'low', ...card },
      } as never);
    }
    await openLift(PRESS);
    await call(h.mcp, 'set.start', { slot: 'left' });
    advance(20_000);
    await call(h.mcp, 'set.start', { slot: 'right' });
    await settle();
    await call(h.mcp, 'device.unload', { slot: 'left' });
  }

  it.each([
    ['says each unit has its own handle', { units: 2, coupling: 'independent' }, false],
    ['says the lift uses one unit', { units: 1, unitSlot: 'left' }, false],
    ['says the units share a bar', { units: 2, coupling: 'rigid' }, true],
    ['says nothing', {}, true],
    ['does not exist', undefined, true],
  ])('that %s', async (_, card, reachesRight) => {
    await press(card);
    expect(released('right')).toBe(reachesRight);
  });
});
