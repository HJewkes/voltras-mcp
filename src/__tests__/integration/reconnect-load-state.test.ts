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
type MotorState = 'unknown' | 'engaged' | 'unloaded';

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
  settings: Record<string, unknown> | undefined = undefined;
  hasConfirmedState = true;
  isRowingActive = false;
  isRecording = false;
  motorState: MotorState = 'unknown';
  guidedLoadState = { phase: 'idle', countdownRemainingMs: null, fitnessModeRaw: null };
  readonly motorWrites: string[] = [];
  private connListeners = new Set<(s: ConnState) => void>();

  onConnectionStateChange(listener: (s: ConnState) => void): () => void {
    this.connListeners.add(listener);
    return () => this.connListeners.delete(listener);
  }
  onPerRep = noopListener;
  onInProgress = noopListener;
  onSummary = noopListener;
  onSetSummary = noopListener;
  onSettingsUpdate = noopListener;
  onFrame = noopListener;
  onStateDump = noopListener;
  onGuidedLoadState = noopListener;
  setWeight = resolved;
  setMode = resolved;
  setChains = resolved;
  setEccentric = resolved;
  exitGuidedLoad = resolved;
  getAdapter(): null {
    return null;
  }
  dispose(): void {}

  async connect(device: { id: string }): Promise<void> {
    this.connectedDeviceId = device.id;
    this.setConn('connected');
  }
  async disconnect(): Promise<void> {
    this.dropLink();
  }
  async startRecording(): Promise<void> {
    this.motorWrites.push('start');
    this.isRecording = true;
    this.motorState = 'engaged';
  }
  /** As in the SDK: a no-op unless this client's own recording flag is set. */
  async endSet(): Promise<void> {
    if (!this.isRecording) return;
    this.motorWrites.push('stop');
    this.isRecording = false;
    this.motorState = 'unloaded';
  }
  /** As in the SDK: always writes, and confirms on the device's report. */
  async unloadDevice(): Promise<void> {
    this.motorWrites.push('unload');
    this.isRecording = false;
    this.motorState = 'unloaded';
  }

  /** The SDK's cleanup on an unexpected drop, then its disconnect report. */
  dropLink(): void {
    this.isRecording = false;
    this.motorState = 'unknown';
    this.setConn('disconnected');
  }
  /** The SDK's own auto-reconnect: the same client object comes back. */
  relink(): void {
    this.setConn('connected');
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
  readonly devices = [{ id: 'mock-voltra-001', name: 'VTR-Mock', rssi: -50 }];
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
    const c = new FakeVoltraClient();
    await c.connect(device);
    this.clients.set(device.id, c);
    return c;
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
const { registerDeviceTools, isSafetyUnloadWarranted } =
  await import('../../tools/device-tools.js');
const { registerSessionTools } = await import('../../tools/session-tools.js');
const { registerSetTools } = await import('../../tools/set-tools.js');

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
  'bilateral.cascade',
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

  it('raises no warning for a reconnect with nothing loaded before the drop', async () => {
    device.dropLink();
    device.relink();

    const state = await call(h.mcp, 'device.get_state');

    expect(state.load_state).toBe('unloaded');
    expect(state).not.toHaveProperty('load_note');
    expect(isSafetyUnloadWarranted(h.state, 'primary').warranted).toBe(false);
  });
});
