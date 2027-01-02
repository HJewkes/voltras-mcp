// Integration test: which units `set.start` arms from the setup card (VW-1054),
// the coupling each finished set keeps (VW-1097), and the rig it keeps (VW-1107).
//
// Same in-process harness as `bilateral-mock-flow.test.ts`: two fake units
// bound to the `left` and `right` slots, a real SQLite store, and a recording
// channel publisher. Each fake unit counts its start and unload writes, so a
// test can see which units were armed and which were released. All ids,
// names and numbers are synthetic.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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
  connectionState: 'disconnected' | 'connecting' | 'authenticating' | 'connected' = 'disconnected';
  connectedDeviceId: string | null = null;
  settings: Record<string, unknown> | undefined = undefined;

  onPerRep(_cb: (event: unknown) => void): () => void {
    return () => undefined;
  }
  onInProgress(_cb: (event: unknown) => void): () => void {
    return () => undefined;
  }
  onSummary(_cb: (event: unknown) => void): () => void {
    return () => undefined;
  }
  onSetSummary(_cb: (event: unknown) => void): () => void {
    return () => undefined;
  }
  onSettingsUpdate(_cb: (s: unknown) => void): () => void {
    return () => undefined;
  }
  onConnectionStateChange(_cb: (s: unknown) => void): () => void {
    return () => undefined;
  }
  onFrame(_cb: (frame: unknown) => void): () => void {
    return () => undefined;
  }
  loadWrites = 0;
  setWeight(_lbs: number): Promise<void> {
    this.loadWrites += 1;
    return Promise.resolve();
  }
  setMode(_mode: number): Promise<void> {
    return Promise.resolve();
  }
  setChains(_lbs: number): Promise<void> {
    this.loadWrites += 1;
    return Promise.resolve();
  }
  setEccentric(_pct: number): Promise<void> {
    this.loadWrites += 1;
    return Promise.resolve();
  }
  starts = 0;
  unloads = 0;
  failStart = false;
  motorState = 'unknown';
  isRecording = false;
  isRowingActive = false;
  guidedLoadState = { phase: 'idle', countdownRemainingMs: null };
  readonly recordingState = 'ready';
  startRecording(): Promise<void> {
    if (this.failStart) return Promise.reject(new Error('start write failed'));
    this.starts += 1;
    this.motorState = 'loaded';
    return Promise.resolve();
  }
  unloadDevice(): Promise<void> {
    this.unloads += 1;
    this.motorState = 'unloaded';
    return Promise.resolve();
  }
  exitGuidedLoad(): Promise<void> {
    return Promise.resolve();
  }
  endSet(): Promise<void> {
    return Promise.resolve();
  }
  async connect(device: { id: string }): Promise<void> {
    this.isConnected = true;
    this.connectionState = 'connected';
    this.connectedDeviceId = device.id;
  }
  async disconnect(): Promise<void> {
    this.isConnected = false;
    this.connectionState = 'disconnected';
    this.connectedDeviceId = null;
  }
  // Slot-routing fix (2026-05-08): defensive teardown calls these on the
  // slot's client. Real `VoltraClient` exposes them; the fake needs to
  // satisfy the structural surface so tool-layer paths don't TypeError.
  getAdapter(): null {
    return null;
  }
  dispose(): void {
    // No-op fake — real `VoltraClient.dispose()` clears listeners + sets a
    // disposed flag. Tests in this file don't exercise post-dispose use.
  }
}

class FakeVoltraManager {
  // Two devices so `device.scan` + two `device.connect(slot=...)` calls
  // succeed against distinct deviceIds — the bilateral lift's left/right
  // arms run on physically separate Voltras.
  readonly devices = [
    { id: 'mock-voltra-LEFT', name: 'VTR-Left', rssi: -50 },
    { id: 'mock-voltra-RIGHT', name: 'VTR-Right', rssi: -52 },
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
    const c = new FakeVoltraClient();
    await c.connect(device);
    this.clients.set(device.id, c);
    return c;
  }
  async disconnect(deviceId: string): Promise<void> {
    await this.clients.get(deviceId)?.disconnect();
    this.clients.delete(deviceId);
  }
  isConnected(deviceId: string): boolean {
    return this.clients.has(deviceId);
  }
  getClient(deviceId: string): FakeVoltraClient | undefined {
    return this.clients.get(deviceId);
  }
  dispose(): void {
    this.clients.clear();
  }
}

vi.mock('@voltras/node-sdk', () => ({
  VoltraSDKError: FakeVoltraSDKError,
  VoltraClient: FakeVoltraClient,
  VoltraManager: FakeVoltraManager,
  TrainingMode: {
    Idle: 0,
    WeightTraining: 1,
    ResistanceBand: 2,
    Rowing: 3,
    Damper: 4,
    CustomCurves: 6,
    Isokinetic: 7,
    Isometric: 8,
    0: 'Idle',
    1: 'WeightTraining',
    2: 'ResistanceBand',
    3: 'Rowing',
    4: 'Damper',
    6: 'CustomCurves',
    7: 'Isokinetic',
    8: 'Isometric',
  },
  TrainingModeNames: {
    0: 'Idle',
    1: 'WeightTraining',
    2: 'ResistanceBand',
    3: 'Rowing',
    4: 'Damper',
    6: 'CustomCurves',
    7: 'Isokinetic',
    8: 'Isometric',
  },
}));

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer, type RegisteredTool } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Rep } from '@voltras/workout-analytics';
import { z } from 'zod';

const { bootstrapState } = await import('../../state/bootstrap-state.js');
const { getSlot } = await import('../../state/server-state.js');
const { wireEventBridge } = await import('../../state/event-bridge.js');
const { errorResult } = await import('../../tools/helpers.js');
const { registerDeviceTools } = await import('../../tools/device-tools.js');
const { registerSessionTools } = await import('../../tools/session-tools.js');
const { registerSetTools } = await import('../../tools/set-tools.js');
const { registerMockTools } = await import('../../tools/mock-tools.js');
const { registerDeviceResource } = await import('../../resources/device-resource.js');
const { registerSessionResource } = await import('../../resources/session-resource.js');
const { registerSetResource } = await import('../../resources/set-resource.js');
const { makeVoiceSafety } = await import('../../tools/voice-safety.js');
const { LOCAL_USER_ID } = await import('../../store/types.js');
const { recordRig } = await import('../../tools/rig-tools.js');
const { estimatedBarLoad } = await import('../../analytics/bar-load.js');

import type { ServerState } from '../../state/server-state.js';
import type { ChannelEvent, ChannelPublisher } from '../../state/channel-publisher.js';
import type { ToolResult } from '../../tools/helpers.js';
import type { StoredSet } from '../../store/types.js';

const CORE_TOOL_NAMES = [
  'device.scan',
  'device.connect',
  'device.disconnect',
  'device.set_weight',
  'device.set_mode',
  'device.set_chains',
  'device.set_eccentric',
  'device.get_state',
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
  'metrics.compute',
  'exercise.search',
  'exercise.get',
  'server.health',
  'debug.recent_frames',
  'debug.recent_events',
  'debug.push_test_channel',
  'device.unload',
  'bilateral.unload',
] as const;
const MOCK_TOOL_NAMES = ['mock.configure', 'mock.inject_error'] as const;

interface RecordedChannelEvent extends ChannelEvent {
  // Convenience alias: `meta.slot` is the load-bearing field for the
  // bilateral assertions, so test bodies read `event.slot` instead of
  // peeling it off `event.meta.slot` every time.
  slot: string | undefined;
}

interface Harness {
  client: Client;
  state: ServerState;
  events: RecordedChannelEvent[];
  cleanup: () => Promise<void>;
}

/**
 * Build an in-process VMCP harness wired through `InMemoryTransport`.
 * Mirrors the `full-mock-flow.test.ts` bootstrap order but installs a
 * recording channel publisher so the test can inspect every push event
 * — the bilateral assertions are entirely about which slot tag rides
 * along with each event.
 */
async function buildHarness(): Promise<Harness> {
  const dbDir = mkdtempSync(join(tmpdir(), 'vmcp-units-it-'));
  const dbPath = join(dbDir, 'integration.sqlite');

  const server = new McpServer(
    { name: 'voltras-mcp', version: '0.1.0' },
    { capabilities: { tools: {}, resources: { subscribe: true } } },
  );

  const startingResult = (): ToolResult =>
    errorResult({ code: 'STARTING', message: 'Server is initializing — try again in a moment.' });
  const placeholders = new Map<string, RegisteredTool>();
  for (const name of [...CORE_TOOL_NAMES, ...MOCK_TOOL_NAMES]) {
    placeholders.set(
      name,
      server.registerTool(name, { inputSchema: z.object({}).passthrough() }, () =>
        startingResult(),
      ),
    );
  }

  const stateBox: { value?: ServerState } = {};
  const lazyState = {
    liveForSlot: (slotId: string) => stateBox.value?.slots.get(slotId)?.live,
    slotIds: () => (stateBox.value ? [...stateBox.value.slots.keys()] : []),
    repSource: () => stateBox.value?.config.repSource ?? 'analytics',
  };
  registerDeviceResource(server, lazyState);
  registerSessionResource(server, lazyState);
  registerSetResource(server, lazyState);

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client(
    { name: 'voltras-mcp-units-it', version: '0.0.1' },
    { capabilities: {} },
  );
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);

  const state = await bootstrapState({ adapter: 'mock', dbPath, logLevel: 'error' });
  stateBox.value = state;

  // Recording channel publisher: every event published — directly or via
  // a slot-scoped wrapper — appends to `events` for inspection. Slot meta
  // tagging is handled by the production `slotScopedPublisher` shape;
  // `recordingPublisher` mirrors that, so events surface with
  // `meta.slot` already merged in regardless of which entry point published.
  const events: RecordedChannelEvent[] = [];
  const recordingPublisher: ChannelPublisher = {
    publish: (event) => {
      events.push({ ...event, slot: event.meta.slot });
    },
    forSlot: (slotId: string) => ({
      publish: (event) => {
        events.push({
          content: event.content,
          meta: { slot: slotId, ...event.meta },
          slot: slotId,
        });
      },
      forSlot: () => recordingPublisher,
    }),
  };
  state.channels = recordingPublisher;
  state.server = server;
  wireEventBridge(state);

  registerDeviceTools(server, state, placeholders);
  registerSessionTools(server, state, placeholders);
  registerSetTools(server, state, placeholders);
  registerMockTools(server, state, placeholders);

  const cleanup = async (): Promise<void> => {
    await client.close();
    await server.close();
    state.manager.dispose();
    await state.store.close();
    rmSync(dbDir, { recursive: true, force: true });
  };

  return { client, state, events, cleanup };
}

interface ToolCallEnvelope {
  isError?: boolean;
  payload: Record<string, unknown>;
}

async function call(
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
): Promise<ToolCallEnvelope> {
  const result = (await client.callTool({ name, arguments: args })) as {
    isError?: boolean;
    content: Array<{ type: string; text: string }>;
  };
  return {
    isError: result.isError,
    payload: JSON.parse(result.content[0]?.text ?? '{}') as Record<string, unknown>,
  };
}

/**
 * Build a structurally-valid `Rep` matching the upstream `Rep` shape from
 * `@voltras/workout-analytics`. Identical to full-mock-flow's helper —
 * duplicated here because TypeScript's import-from-test-file pattern would
 * fight vitest's per-file vi.mock hoisting.
 */
function syntheticRep(repNumber: number, peakBoost = 0): Rep {
  const emptyPhase = {
    samples: [],
    startTime: 0,
    endTime: 0,
    startPosition: 0,
    endPosition: 0,
    _totalVelocity: 0,
    _totalForce: 0,
    _totalLoad: 0,
    _movementSampleCount: 0,
    _totalHoldDuration: 0,
    peakVelocity: 0.5 + repNumber * 0.01 + peakBoost,
    peakForce: 100,
    peakLoad: 100,
  };
  return {
    repNumber,
    concentric: { ...emptyPhase },
    eccentric: { ...emptyPhase, peakVelocity: 0.3 + repNumber * 0.01 + peakBoost },
  };
}

const EXERCISE = 'cable-single-arm-row';

type Card = {
  units?: 1 | 2;
  unitSlot?: 'left' | 'right';
  coupling?: 'rigid' | 'independent';
  rigId?: string;
};

/** Bind both units, open a session for the exercise on each, and file a confirmed card. */
async function rigWithCard(
  h: Harness,
  card: Card | undefined,
  exerciseId: string = EXERCISE,
): Promise<void> {
  for (const [deviceId, slot] of [
    ['mock-voltra-LEFT', 'left'],
    ['mock-voltra-RIGHT', 'right'],
  ] as const) {
    expect((await call(h.client, 'device.connect', { deviceId, slot })).isError).toBeUndefined();
    getSlot(h.state, slot).live.applySettings({
      connected: true,
      weightLbs: 20,
      trainingMode: 'WeightTraining',
    });
    const session = await call(h.client, 'session.start', { exerciseId, slot });
    expect(session.isError).toBeUndefined();
  }
  if (card === undefined) return;
  await fileCard(h, card, exerciseId);
}

/** File a confirmed card under a fixed synthetic setup id. */
async function fileCard(h: Harness, card: Card, exerciseId: string = EXERCISE): Promise<void> {
  await h.state.store.putExerciseSetup({
    id: 'synthetic-setup-1',
    userId: LOCAL_USER_ID,
    exerciseId,
    label: 'synthetic bench',
    detectedAt: '2026-01-05T10:00:00.000Z',
    confirmedAt: '2026-01-05T10:05:00.000Z',
    card: { anchor: 'low', ...card },
  });
}

function unit(h: Harness, slot: string): FakeVoltraClient {
  return getSlot(h.state, slot).client as unknown as FakeVoltraClient;
}

function divergences(h: Harness): RecordedChannelEvent[] {
  return h.events.filter((e) => e.meta.event_type === 'bilateral_divergence');
}

/** Ten reps on the held side, none on the other, then close both in turn. */
async function closeLopsided(h: Harness): Promise<void> {
  for (let i = 1; i <= 10; i += 1) getSlot(h.state, 'right').live.appendRep(syntheticRep(i));
  expect((await call(h.client, 'set.end', { slot: 'right' })).isError).toBeUndefined();
  expect((await call(h.client, 'set.end', { slot: 'left' })).isError).toBeUndefined();
}

describe('set.start arms the units the setup card names (VW-1054)', () => {
  let h: Harness;

  beforeEach(async () => {
    h = await buildHarness();
  });

  afterEach(async () => {
    await h.cleanup();
  });

  it('arms only the card slot for a one-unit exercise and raises no divergence', async () => {
    await rigWithCard(h, { units: 1, unitSlot: 'right' });

    const started = await call(h.client, 'set.start', {});
    for (let i = 1; i <= 10; i += 1) getSlot(h.state, 'right').live.appendRep(syntheticRep(i));
    await call(h.client, 'set.end', { slot: 'right' });

    expect(started.isError).toBeUndefined();
    expect(started.payload.units).toEqual({ armed: ['right'], stated: 1, why: 'setup_card' });
    expect(unit(h, 'right').starts).toBe(1);
    expect(unit(h, 'left').starts).toBe(0);
    expect(getSlot(h.state, 'left').live.snapshotSet()).toBeUndefined();
    expect(divergences(h)).toHaveLength(0);
  });

  it('raises no divergence on a one-unit exercise even when both units were armed by hand', async () => {
    await rigWithCard(h, { units: 1, unitSlot: 'right' });
    await call(h.client, 'set.start', { slot: 'right' });
    await call(h.client, 'set.start', { slot: 'left' });

    await closeLopsided(h);

    expect(divergences(h)).toHaveLength(0);
  });

  it('still raises the divergence when no card states a count', async () => {
    await rigWithCard(h, {});
    await call(h.client, 'set.start', { slot: 'right' });
    await call(h.client, 'set.start', { slot: 'left' });

    await closeLopsided(h);

    expect(divergences(h)).toHaveLength(1);
  });

  it('arms both units for a two-unit card', async () => {
    await rigWithCard(h, { units: 2 });

    const started = await call(h.client, 'set.start', {});

    expect(started.isError).toBeUndefined();
    expect(started.payload.units).toEqual({
      armed: ['left', 'right'],
      stated: 2,
      why: 'setup_card',
    });
    expect((started.payload.sets as { slot: string }[]).map((s) => s.slot)).toEqual([
      'left',
      'right',
    ]);
    expect(unit(h, 'left').starts).toBe(1);
    expect(unit(h, 'right').starts).toBe(1);
  });

  it('lets an explicit slot win over the card, and says what the card says', async () => {
    await rigWithCard(h, { units: 1, unitSlot: 'right' });

    const started = await call(h.client, 'set.start', { slot: 'left' });

    expect(started.isError).toBeUndefined();
    expect(unit(h, 'left').starts).toBe(1);
    expect(unit(h, 'right').starts).toBe(0);
    const units = started.payload.units as { why: string; stated: number; note: string };
    expect(units.why).toBe('explicit_slot');
    expect(units.stated).toBe(1);
    expect(units.note).toContain('only the right unit');
  });

  it('lets an explicit two-unit request win over a one-unit card', async () => {
    await rigWithCard(h, { units: 1, unitSlot: 'right' });

    const started = await call(h.client, 'set.start', { units: 2 });

    expect(started.isError).toBeUndefined();
    expect((started.payload.units as { why: string }).why).toBe('caller_two_units');
    expect(unit(h, 'left').starts).toBe(1);
    expect(unit(h, 'right').starts).toBe(1);
  });

  it('behaves as before when the card states no count, and says the count is not stated', async () => {
    await rigWithCard(h, {});

    const noSlot = await call(h.client, 'set.start', {});
    const named = await call(h.client, 'set.start', { slot: 'right' });

    expect(noSlot.isError).toBe(true);
    expect(noSlot.payload.code).toBe('NO_ACTIVE_SESSION');
    expect(noSlot.payload.message).toContain('one unit or two');
    expect(unit(h, 'left').starts + unit(h, 'right').starts).toBe(1);
    expect(named.payload.units).toEqual({
      armed: ['right'],
      stated: 'not_stated',
      why: 'explicit_slot',
    });
  });

  it('refuses a two-unit card with one unit connected, arming nothing', async () => {
    await rigWithCard(h, { units: 2 });
    await call(h.client, 'device.disconnect', { slot: 'left' });

    const started = await call(h.client, 'set.start', {});

    expect(started.isError).toBe(true);
    expect(started.payload.code).toBe('UNITS_NOT_CONNECTED');
    expect(unit(h, 'right').starts).toBe(0);
  });

  it('unloads both units when one side of a two-unit start fails', async () => {
    await rigWithCard(h, { units: 2 });
    unit(h, 'left').failStart = true;

    const started = await call(h.client, 'set.start', {});

    expect(started.isError).toBeUndefined();
    expect(started.payload.warning).toContain('every unit was unloaded');
    expect(unit(h, 'right').starts).toBe(1);
    expect(unit(h, 'left').unloads).toBe(1);
    expect(unit(h, 'right').unloads).toBe(1);
  });

  it('does not say the cable is released when an unload after a half start fails', async () => {
    await rigWithCard(h, { units: 2 });
    unit(h, 'left').failStart = true;
    getSlot(h.state, 'right').client.unloadDevice = () => Promise.reject(new Error('write failed'));

    const { payload } = await call(h.client, 'set.start', {});

    expect(payload.warning).not.toContain('cable is released');
    expect(payload.warning).toContain('Not confirmed released: right (failed)');
    expect(payload.warning).toContain('The set on right is still open');
  });

  it('still answers when the side that started leaves its slot during the unload', async () => {
    await rigWithCard(h, { units: 2 });
    unit(h, 'left').failStart = true;
    getSlot(h.state, 'right').client.unloadDevice = () => {
      h.state.slots.delete('right');
      return Promise.reject(new Error('the link dropped'));
    };

    const { isError, payload } = await call(h.client, 'set.start', {});

    expect(isError).toBeUndefined();
    expect(payload.warning).toContain('Not confirmed released: right (failed)');
  });

  it('lets bilateral.unload and the voice stop reach both units under a one-unit card', async () => {
    await rigWithCard(h, { units: 1, unitSlot: 'right' });
    await call(h.client, 'set.start', {});

    const unload = await call(h.client, 'bilateral.unload', {});
    const voiceSlots = makeVoiceSafety(h.state).connectedSlots();

    expect(unload.isError).toBeUndefined();
    expect(unit(h, 'left').unloads).toBe(1);
    expect(unit(h, 'right').unloads).toBe(1);
    expect(voiceSlots).toEqual(['left', 'right']);
  });
});

const BAR_LIFT = 'vts-squat';

/**
 * Eight reps on each unit, then close both in turn. Each close re-infers setups and retires
 * any row the clustering did not derive, this test's hand-filed card included, so the card
 * (when given) is filed again before each close, as a card on an inferred setup would stand.
 */
async function closeBoth(h: Harness, card?: Card, exerciseId?: string): Promise<void> {
  for (const slot of ['left', 'right']) {
    for (let i = 1; i <= 8; i += 1) getSlot(h.state, slot).live.appendRep(syntheticRep(i));
  }
  for (const slot of ['left', 'right']) {
    if (card !== undefined) await fileCard(h, card, exerciseId);
    expect((await call(h.client, 'set.end', { slot })).isError).toBeUndefined();
  }
}

/** The coupling each unit's stored set kept, left then right. */
async function storedCouplings(h: Harness): Promise<(string | undefined)[]> {
  const out: (string | undefined)[] = [];
  for (const slot of ['left', 'right']) {
    const sessionId = getSlot(h.state, slot).live.session!.sessionId;
    const sets = await h.state.store.getSetsForSession(sessionId);
    expect(sets).toHaveLength(1);
    out.push(sets[0]!.coupling);
  }
  return out;
}

describe('a finished set keeps how its two units were joined (VW-1097)', () => {
  let h: Harness;

  beforeEach(async () => {
    h = await buildHarness();
  });

  afterEach(async () => {
    await h.cleanup();
  });

  it('arms both units of a catalog bar lift with no card, and stores both sets as rigid', async () => {
    await rigWithCard(h, undefined, BAR_LIFT);

    const started = await call(h.client, 'set.start', {});
    await closeBoth(h);

    expect(started.payload.units).toEqual({
      armed: ['left', 'right'],
      stated: 'not_stated',
      why: 'catalog_bar_lift',
    });
    expect(await storedCouplings(h)).toEqual(['rigid', 'rigid']);
  });

  it('stores independent when the card says the units are on their own handles', async () => {
    const card: Card = { units: 2, coupling: 'independent' };
    await rigWithCard(h, card, BAR_LIFT);

    await call(h.client, 'set.start', {});
    await closeBoth(h, card, BAR_LIFT);

    expect(await storedCouplings(h)).toEqual(['independent', 'independent']);
  });

  it('stores no coupling on a lift outside the catalog when no card states one', async () => {
    await rigWithCard(h, { units: 2 });

    await call(h.client, 'set.start', {});
    await closeBoth(h);

    expect(await storedCouplings(h)).toEqual([undefined, undefined]);
  });

  it("keeps a finished set's coupling when the card changes afterwards", async () => {
    const card: Card = { units: 2, coupling: 'rigid' };
    await rigWithCard(h, card);
    await call(h.client, 'set.start', {});
    await closeBoth(h, card);

    await fileCard(h, { units: 2, coupling: 'independent' });

    expect(await storedCouplings(h)).toEqual(['rigid', 'rigid']);
  });

  it('lets bilateral.unload, the voice stop and the stall release ignore an independent card', async () => {
    await rigWithCard(h, { units: 2, coupling: 'independent' }, BAR_LIFT);
    const started = await call(h.client, 'set.start', {});

    const unload = await call(h.client, 'bilateral.unload', {});
    const voiceSlots = makeVoiceSafety(h.state).connectedSlots();

    expect(started.payload.stall_release).toMatch(/^armed from rep 2/);
    expect(unload.isError).toBeUndefined();
    expect(unit(h, 'left').unloads).toBe(1);
    expect(unit(h, 'right').unloads).toBe(1);
    expect(voiceSlots).toEqual(['left', 'right']);
  });

  it('adds no stall release for a rigid card on a lift outside the catalog', async () => {
    await rigWithCard(h, { units: 2, coupling: 'rigid' });

    const started = await call(h.client, 'set.start', {});

    expect(started.payload.stall_release).toMatch(/^off: /);
  });

  it('notes, without refusing, that a rigid card on a lift outside the catalog has no stall release (VW-1106)', async () => {
    await rigWithCard(h, { units: 2, coupling: 'rigid' });

    const started = await call(h.client, 'set.start', {});

    expect(started.isError).toBeUndefined();
    expect(unit(h, 'left').starts).toBe(1);
    expect(unit(h, 'right').starts).toBe(1);
    expect(started.payload.stall_release_note).toMatch(/stall release does not cover this set/);
    expect(started.payload.stall_release_note).toMatch(/relabel the exercise/);
  });

  it('adds the note on one unit armed by hand under a rigid card (VW-1106)', async () => {
    await rigWithCard(h, { units: 2, coupling: 'rigid' });

    const started = await call(h.client, 'set.start', { slot: 'left' });

    expect(started.payload.stall_release_note).toMatch(/stall release does not cover this set/);
  });

  it('adds no note for a rigid card on a catalog bar lift (VW-1106)', async () => {
    await rigWithCard(h, { units: 2, coupling: 'rigid' }, BAR_LIFT);

    const started = await call(h.client, 'set.start', {});

    expect(started.isError).toBeUndefined();
    expect(started.payload).not.toHaveProperty('stall_release_note');
  });

  it('adds no note when the card puts the units on their own handles (VW-1106)', async () => {
    await rigWithCard(h, { units: 2, coupling: 'independent' });

    const started = await call(h.client, 'set.start', {});

    expect(started.isError).toBeUndefined();
    expect(started.payload).not.toHaveProperty('stall_release_note');
  });
});

// ── One count per bar (VW-1102) ─────────────────────────────────────────────

const BAR_T0_MS = Date.parse('2026-01-05T10:10:00.000Z');
const BAR_REP_GAP_MS = 3000;
const FULL_TRAVEL_M = 0.6;

/** A rep whose lift ends at rep `n`'s moment and travels `travelM`. Synthetic. */
function barRep(n: number, travelM = FULL_TRAVEL_M): Rep {
  const base = syntheticRep(n);
  const endTime = BAR_T0_MS + n * BAR_REP_GAP_MS;
  return {
    ...base,
    concentric: {
      ...base.concentric,
      startTime: endTime - 1000,
      endTime,
      startPosition: 0,
      endPosition: travelM,
    },
  };
}

interface UnitFeed {
  /** Rep numbers the unit itself reported; undefined for a unit that reported none. */
  device?: number[];
  /** Rep numbers the cable really made, all full travel. */
  cable: number[];
}

/** Feed one unit's open set with its own rep events and the cable's reps. */
function feedUnit(h: Harness, slot: string, feed: UnitFeed, offsetMs: number): void {
  const live = getSlot(h.state, slot).live;
  for (const n of feed.cable) live.appendRep(barRep(n));
  (feed.device ?? []).forEach((n, i) => {
    live.appendFirmwareRep({
      ts: BAR_T0_MS + n * BAR_REP_GAP_MS + offsetMs,
      repNumber: i + 1,
      setCounter: 1,
      frameCounter: i,
      targetWeightTenths: 200,
    });
  });
}

const range = (n: number): number[] => Array.from({ length: n }, (_, i) => i + 1);

/** Start a bar set on both units, feed them, and close left then right. Returns the second close. */
async function barSet(
  h: Harness,
  left: UnitFeed,
  right: UnitFeed,
): Promise<Record<string, unknown>> {
  await call(h.client, 'set.start', {});
  feedUnit(h, 'left', left, 0);
  feedUnit(h, 'right', right, 120);
  expect((await call(h.client, 'set.end', { slot: 'left' })).isError).toBeUndefined();
  const second = await call(h.client, 'set.end', { slot: 'right' });
  expect(second.isError).toBeUndefined();
  return second.payload;
}

function eventsOf(h: Harness, type: string): RecordedChannelEvent[] {
  return h.events.filter((e) => e.meta.event_type === type);
}

interface BarCountPayload {
  count: number;
  basis: string;
  units_disagree: boolean;
  units: { count: number | null }[];
  note?: string;
}

describe('one count per bar when two units share it (VW-1102)', () => {
  let h: Harness;

  beforeEach(async () => {
    h = await buildHarness();
    h.state.slotBindings.bind('mock-voltra-LEFT', 'left');
    h.state.slotBindings.bind('mock-voltra-RIGHT', 'right');
    await rigWithCard(h, undefined, BAR_LIFT);
  });

  afterEach(async () => {
    await h.cleanup();
  });

  it('counts 8 and raises nothing when both units count 8', async () => {
    const result = await barSet(
      h,
      { device: range(8), cable: range(8) },
      {
        device: range(8),
        cable: range(8),
      },
    );

    const bar = result.bar_count as BarCountPayload;
    expect(bar).toMatchObject({ count: 8, basis: 'units_agree', units_disagree: false });
    expect(bar.note).toBeUndefined();
    expect(eventsOf(h, 'bar_units_disagree')).toHaveLength(0);
    expect(eventsOf(h, 'bilateral_divergence')).toHaveLength(0);
  });

  it('counts 9 when one unit missed a rep both cables made, and keeps both raw counts', async () => {
    const missedFifth = range(9).filter((n) => n !== 5);

    const result = await barSet(
      h,
      { device: range(9), cable: range(9) },
      {
        device: missedFifth,
        cable: range(9),
      },
    );

    const bar = result.bar_count as BarCountPayload;
    expect(bar).toMatchObject({ count: 9, basis: 'extra_rep_on_both_cables' });
    expect(bar.units.map((u) => u.count)).toEqual([9, 8]);
    expect(result.device_reps).toBe(8);
    const [event] = eventsOf(h, 'bar_units_disagree');
    expect(event?.meta.bar_rep_count).toBe('9');
    expect(event?.meta.bar_unit_counts).toBe('9/8');
  });

  it('counts 8 when the ninth rep shows on one cable only, and names the note plainly', async () => {
    const result = await barSet(
      h,
      { device: range(8), cable: range(8) },
      {
        device: range(9),
        cable: range(9),
      },
    );

    const bar = result.bar_count as BarCountPayload;
    expect(bar).toMatchObject({ count: 8, basis: 'lower_unit', units_disagree: true });
    expect(bar.note).toBe('units 8/9, counted 8 (left unit 8, right unit 9)');
    expect(bar.note).not.toMatch(/imbalance|weak|stronger|leading/);
    expect(eventsOf(h, 'bar_units_disagree')).toHaveLength(1);
    expect(eventsOf(h, 'bilateral_divergence')).toHaveLength(0);
  });

  it("takes the one unit's count when the other unit reported none, and flags it", async () => {
    const result = await barSet(h, { device: range(8), cable: range(10) }, { cable: range(10) });

    const bar = result.bar_count as BarCountPayload;
    expect(bar).toMatchObject({ count: 8, basis: 'one_unit_count', units_disagree: true });
    expect(bar.units.map((u) => u.count)).toEqual([8, null]);
  });

  it('falls back to the lower server count when neither unit reported', async () => {
    const result = await barSet(h, { cable: range(10) }, { cable: range(11) });

    expect(result.bar_count).toMatchObject({ count: 10, basis: 'server_count' });
  });

  it('reads the same bar count and the note back from either set, on set.get', async () => {
    await barSet(h, { device: range(8), cable: range(8) }, { device: range(9), cable: range(9) });
    const leftSession = getSlot(h.state, 'left').live.session!.sessionId;
    const [leftSet] = await h.state.store.getSetsForSession(leftSession);

    await call(h.client, 'set.update', { setId: leftSet!.id, note: 'rack bumped on the last rep' });
    const read = await call(h.client, 'set.get', { setId: leftSet!.id });

    expect((read.payload.bar_count as BarCountPayload).count).toBe(8);
    expect(read.payload.notes).toEqual([
      expect.objectContaining({ set_id: leftSet!.id, text: 'rack bumped on the last rep' }),
    ]);
    expect(leftSet!.firmwareRepCount).toBe(8);
  });

  it('keeps the closing set_ended count as the unit own, with the bar count beside it', async () => {
    await barSet(h, { device: range(8), cable: range(8) }, { device: range(9), cable: range(9) });

    const ended = eventsOf(h, 'set_ended');
    const last = ended[ended.length - 1];
    expect(last?.meta.rep_count).toBe('9');
    expect(last?.meta.bar_rep_count).toBe('8');
    expect(JSON.parse(last?.content ?? '{}').summary).toContain('units 8/9, counted 8');
  });

  it('still closes and saves the set when the other unit cannot be read', async () => {
    const getSet = vi
      .spyOn(h.state.store, 'getSet')
      .mockRejectedValue(new Error('synthetic read failure'));

    const result = await barSet(
      h,
      { device: range(8), cable: range(8) },
      {
        device: range(9),
        cable: range(9),
      },
    );

    getSet.mockRestore();
    expect(result.ok).toBe(true);
    expect(eventsOf(h, 'set_ended')).toHaveLength(2);
  });
});

describe('an independent pair keeps its per-unit behaviour (VW-1102)', () => {
  let h: Harness;

  beforeEach(async () => {
    h = await buildHarness();
  });

  afterEach(async () => {
    await h.cleanup();
  });

  it('raises bilateral_divergence and no bar count when two handles count differently', async () => {
    const card: Card = { units: 2, coupling: 'independent' };
    await rigWithCard(h, card, BAR_LIFT);
    await call(h.client, 'set.start', {});
    feedUnit(h, 'left', { device: range(8), cable: range(8) }, 0);
    feedUnit(h, 'right', { device: range(9), cable: range(9) }, 120);
    await fileCard(h, card, BAR_LIFT);
    await call(h.client, 'set.end', { slot: 'left' });
    await fileCard(h, card, BAR_LIFT);
    const second = await call(h.client, 'set.end', { slot: 'right' });

    expect(second.payload.bar_count).toBeUndefined();
    expect(eventsOf(h, 'bilateral_divergence')).toHaveLength(1);
    expect(eventsOf(h, 'bar_units_disagree')).toHaveLength(0);
  });
});

// ── The rig each set keeps (VW-1107) ────────────────────────────────────────

/** Each unit's stored set, left then right. */
async function storedSets(h: Harness): Promise<StoredSet[]> {
  const out: StoredSet[] = [];
  for (const slot of ['left', 'right']) {
    const sessionId = getSlot(h.state, slot).live.session!.sessionId;
    const sets = await h.state.store.getSetsForSession(sessionId);
    expect(sets).toHaveLength(1);
    out.push(sets[0]!);
  }
  return out;
}

async function barLoadsOf(h: Harness): Promise<unknown[]> {
  const out: unknown[] = [];
  for (const set of await storedSets(h)) {
    const rig = set.rigId === undefined ? undefined : await h.state.store.getRig(set.rigId);
    out.push(estimatedBarLoad(set, rig));
  }
  return out;
}

describe('a finished set keeps the rig its card names (VW-1107)', () => {
  let h: Harness;

  beforeEach(async () => {
    h = await buildHarness();
  });

  afterEach(async () => {
    await h.cleanup();
  });

  it("stores the rig on both units' sets, and reads the bar weight as unknown until weighed", async () => {
    const { rig } = await recordRig(h.state, { name: 'synthetic bar' });
    const card: Card = { units: 2, rigId: rig.id };
    await rigWithCard(h, card, BAR_LIFT);

    await call(h.client, 'set.start', {});
    await closeBoth(h, card, BAR_LIFT);

    expect((await storedSets(h)).map((set) => set.rigId)).toEqual([rig.id, rig.id]);
    expect(await barLoadsOf(h)).toEqual([
      { kind: 'unknown', reason: 'rig_not_weighed' },
      { kind: 'unknown', reason: 'rig_not_weighed' },
    ]);
  });

  it('restates a past set when its rig is weighed, and not when a new rig is named', async () => {
    const { rig } = await recordRig(h.state, { name: 'synthetic bar' });
    const card: Card = { units: 2, rigId: rig.id };
    await rigWithCard(h, card, BAR_LIFT);
    await call(h.client, 'set.start', {});
    await closeBoth(h, card, BAR_LIFT);

    await recordRig(h.state, { rigId: rig.id, movingMassLbs: 10, method: 'stated' });
    const weighed = await barLoadsOf(h);
    const next = await recordRig(h.state, {
      name: 'synthetic new bar',
      movingMassLbs: 30,
      method: 'stated',
    });
    await fileCard(h, { units: 2, rigId: next.rig.id }, BAR_LIFT);

    expect(weighed).toEqual([
      expect.objectContaining({ barLbs: 50, measured: false }),
      expect.objectContaining({ barLbs: 50, measured: false }),
    ]);
    expect(await barLoadsOf(h)).toEqual(weighed);
    expect((await storedSets(h)).map((set) => set.rigId)).toEqual([rig.id, rig.id]);
  });

  it('stores no rig when no card names one', async () => {
    await rigWithCard(h, { units: 2 }, BAR_LIFT);

    await call(h.client, 'set.start', {});
    await closeBoth(h, { units: 2 }, BAR_LIFT);

    expect((await storedSets(h)).map((set) => set.rigId)).toEqual([undefined, undefined]);
    expect(await barLoadsOf(h)).toEqual([
      { kind: 'unknown', reason: 'no_rig' },
      { kind: 'unknown', reason: 'no_rig' },
    ]);
  });

  it('writes no load to either unit when a rig is recorded, weighed or re-weighed', async () => {
    await rigWithCard(h, { units: 2, coupling: 'rigid' }, BAR_LIFT);
    const before = [unit(h, 'left').loadWrites, unit(h, 'right').loadWrites];

    const { rig } = await recordRig(h.state, { name: 'synthetic bar', exerciseIds: [BAR_LIFT] });
    await recordRig(h.state, {
      rigId: rig.id,
      movingMassLbs: 12,
      uncertaintyLbs: 1,
      method: 'bar_lift_test',
    });
    await recordRig(h.state, { rigId: rig.id, movingMassLbs: -40, method: 'stated' });

    expect([unit(h, 'left').loadWrites, unit(h, 'right').loadWrites]).toEqual(before);
    expect([unit(h, 'left').starts, unit(h, 'right').starts]).toEqual([0, 0]);
  });
});

describe('set.end and set.get say the load on the bar (VW-1112)', () => {
  let h: Harness;

  beforeEach(async () => {
    h = await buildHarness();
  });

  afterEach(async () => {
    await h.cleanup();
  });

  /** One bar set at 20 lb a unit on a rig recorded with `weight`; the two set.end results. */
  async function barSetOn(weight: Parameters<typeof recordRig>[1]): Promise<ToolCallEnvelope[]> {
    const { rig } = await recordRig(h.state, { name: 'synthetic bar', ...weight });
    const card: Card = { units: 2, rigId: rig.id };
    await rigWithCard(h, card, BAR_LIFT);
    await call(h.client, 'set.start', {});
    for (const slot of ['left', 'right']) {
      for (let i = 1; i <= 8; i += 1) getSlot(h.state, slot).live.appendRep(syntheticRep(i));
    }
    const ends: ToolCallEnvelope[] = [];
    for (const slot of ['left', 'right']) {
      await fileCard(h, card, BAR_LIFT);
      ends.push(await call(h.client, 'set.end', { slot }));
    }
    return ends;
  }

  it('gives the estimate on a weighed bar, with the cables and the rig beside it', async () => {
    const ends = await barSetOn({ movingMassLbs: 14, uncertaintyLbs: 1, method: 'bar_lift_test' });

    for (const end of ends) {
      expect(end.payload.bar_load).toEqual({
        text: '≈ 54 lb on the bar',
        bar_lbs: 54,
        measured: true,
        method: 'bar_lift_test',
        cable_lbs: 40,
        rig_mass_lbs: 14,
      });
    }
  });

  it('marks a stated weight as stated', async () => {
    const [end] = await barSetOn({ movingMassLbs: 14, method: 'stated' });

    expect(end!.payload.bar_load).toMatchObject({
      text: '≈ 54 lb on the bar (stated)',
      measured: false,
    });
  });

  it('says the bar weight is not measured, and carries no number, for an unweighed rig', async () => {
    const [end] = await barSetOn({});
    const setId = (await storedSets(h))[0]!.id;
    const got = await call(h.client, 'set.get', { setId });

    for (const view of [end!.payload.bar_load, got.payload.bar_load]) {
      expect(view).toEqual({ text: 'bar weight not measured', unknown_reason: 'rig_not_weighed' });
    }
  });

  it('adds no bar load to a set that is not on a shared bar', async () => {
    await rigWithCard(h, { units: 2, coupling: 'independent' }, BAR_LIFT);
    await call(h.client, 'set.start', {});
    for (let i = 1; i <= 8; i += 1) getSlot(h.state, 'left').live.appendRep(syntheticRep(i));
    await fileCard(h, { units: 2, coupling: 'independent' }, BAR_LIFT);

    const end = await call(h.client, 'set.end', { slot: 'left' });

    expect(end.payload).not.toHaveProperty('bar_load');
  });
});
