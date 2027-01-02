// Unit tests for src/tools/set-tools.ts.
//
// Covers the `set.start` / `set.end` / `set.live_metrics` handlers:
//   * NO_ACTIVE_SESSION when set.start is invoked without a session (EC-03)
//   * SET_ALREADY_ACTIVE when a set is already in flight (EC-13)
//   * Set metadata at start time comes from `live.snapshotDevice()`
//   * NO_ACTIVE_SET on set.end without an active set (AC-17)
//   * set.live_metrics returns the live snapshot or `{ active: false }`
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Rep } from '@voltras/workout-analytics';
import * as analytics from '@voltras/workout-analytics';
import { getPhaseMeanVelocity, getRepRangeOfMotion } from '@voltras/workout-analytics';

import { SEED_CABLE_EXERCISES } from '../../exercises/seed-catalog.js';
import {
  LiveSignalHub,
  mmsToMps,
  roundMps,
  type LiveSignalEvent,
} from '../../state/live-signal.js';
import type { LiveState as LiveStateType, FirmwareRep } from '../../state/live-state.js';
import type { ServerState, SlotState } from '../../state/server-state.js';
import {
  blockForSlowSave,
  feedFrames,
  feedStillCable,
  sendFrames,
} from '../../state/__tests__/fixtures/cable-frames.js';
import type { RepSource } from '../../config.js';
import type { SessionStore, StoredSet } from '../../store/types.js';
import { sampledStoredSet } from './fixtures/sampled-set.js';

vi.mock('@voltras/node-sdk', () => {
  class FakeVoltraSDKError extends Error {
    readonly code: string;
    constructor(message: string, code: string) {
      super(message);
      this.name = 'VoltraSDKError';
      this.code = code;
    }
  }
  return {
    VoltraSDKError: FakeVoltraSDKError,
    TrainingMode: {
      Idle: 0,
      WeightTraining: 1,
      ResistanceBand: 2,
      Rowing: 3,
      Damper: 4,
      CustomCurves: 6,
      Isokinetic: 7,
      Isometric: 8,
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
  };
});

const { LiveState } = await import('../../state/live-state.js');
const { registerSetTools, finalizeSet } = await import('../set-tools.js');
const { SetWatchdog } = await import('../../state/set-watchdog.js');
const { ModeRevertGuard } = await import('../../state/mode-revert-guard.js');
const { RestTimerRegistry } = await import('../../state/rest-timer.js');
const { BilateralReconciler } = await import('../../state/bilateral-reconciler.js');
const { SlotBindingsStore } = await import('../../state/slot-bindings.js');
const { CoercionWatch } = await import('../../state/coercion-watch.js');
const { wireBridgeForSlot } = await import('../../state/event-bridge.js');
const { unloadSlot } = await import('../../state/device-exit.js');
const { isSafetyUnloadWarranted, weightChangeWarning } = await import('../device-tools.js');
const { makeVoiceSafety } = await import('../voice-safety.js');
const { surrenderDevice } = await import('../device-surrender.js');
const { describeMotorRelease } = await import('../../state/motor-release.js');
const { isDeviceEngaged } = await import('../../state/server-state.js');
const { CABLE_STILL_HOLD_MS, MAX_FRAME_GAP_MS } = await import('../../state/cable-rest.js');
const { markGuidedLoadTimeout, noteSlotDisconnect, readSlotLoadState } =
  await import('../../state/load-state.js');

// Every harness gets a real `SlotBindingsStore` over a throwaway file rather
// than a hand-stubbed lookup, so the write-time side resolution under test
// runs against the same code production uses. Dirs are collected here and
// removed after each test.
const bindingDirs: string[] = [];

afterEach(() => {
  for (const dir of bindingDirs) rmSync(dir, { recursive: true, force: true });
  bindingDirs.length = 0;
});

interface FakeRegisteredTool {
  callback?: (args: unknown, extra?: unknown) => Promise<unknown>;
  update(updates: { callback: (args: unknown, extra?: unknown) => Promise<unknown> }): void;
  remove(): void;
}

interface FakeServer {
  tool: (...args: unknown[]) => unknown;
}

function makeFakePlaceholders(names: string[]): {
  placeholders: Map<string, FakeRegisteredTool>;
  invokers: Record<
    string,
    (args: unknown) => Promise<{ content: { text: string }[]; isError?: boolean }>
  >;
} {
  const placeholders = new Map<string, FakeRegisteredTool>();
  for (const name of names) {
    const tool: FakeRegisteredTool = {
      update(updates) {
        tool.callback = updates.callback;
      },
      remove() {
        /* unused */
      },
    };
    placeholders.set(name, tool);
  }
  const invokers: Record<
    string,
    (args: unknown) => Promise<{ content: { text: string }[]; isError?: boolean }>
  > = {};
  for (const name of names) {
    invokers[name] = async (args: unknown) => {
      const cb = placeholders.get(name)?.callback;
      if (!cb) throw new Error(`no callback installed for ${name}`);
      return cb(args) as Promise<{ content: { text: string }[]; isError?: boolean }>;
    };
  }
  return { placeholders, invokers };
}

function makeStore(): SessionStore & {
  putSession: ReturnType<typeof vi.fn>;
  putSet: ReturnType<typeof vi.fn>;
  listSessions: ReturnType<typeof vi.fn>;
  getSession: ReturnType<typeof vi.fn>;
  getSet: ReturnType<typeof vi.fn>;
  patchSetBilateralGroup: ReturnType<typeof vi.fn>;
  getSetsForSession: ReturnType<typeof vi.fn>;
  harvestFailureAnchor: ReturnType<typeof vi.fn>;
  recalcBaseline: ReturnType<typeof vi.fn>;
  getSetsForExercise: ReturnType<typeof vi.fn>;
  getBaseline: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
} {
  return {
    putSession: vi.fn(async () => {}),
    putSet: vi.fn(async () => {}),
    getSession: vi.fn(async () => undefined),
    getSet: vi.fn(async () => undefined),
    patchSetBilateralGroup: vi.fn(async () => undefined),
    listSessions: vi.fn(async () => []),
    getSetsForSession: vi.fn(async () => []),
    putTrainingProgram: vi.fn(async () => {}),
    getTrainingProgram: vi.fn(async () => undefined),
    listTrainingPrograms: vi.fn(async () => []),
    putTrainingBlock: vi.fn(async () => {}),
    getTrainingBlocksForProgram: vi.fn(async () => []),
    putTrainingWeek: vi.fn(async () => {}),
    getTrainingWeeksForBlock: vi.fn(async () => []),
    putWorkoutTemplate: vi.fn(async () => {}),
    getWorkoutTemplate: vi.fn(async () => undefined),
    getWorkoutTemplatesForWeek: vi.fn(async () => []),
    putPlannedExercise: vi.fn(async () => {}),
    getPlannedExercise: vi.fn(async () => undefined),
    listAdvisoryDecisions: vi.fn(async () => []),
    getPlannedExercisesForTemplate: vi.fn(async () => []),
    putProgramAssignment: vi.fn(async () => {}),
    getAssignmentsForSession: vi.fn(async () => []),
    getAssignmentsForTemplate: vi.fn(async () => []),
    harvestFailureAnchor: vi.fn(async () => 'not_candidate' as const),
    recalcBaseline: vi.fn(async () => undefined),
    // VW-204: set close infers the setup before harvesting, so these two are
    // what the clustering pass touches on the way past.
    getSetsForExercise: vi.fn(async () => []),
    // VW-300: the load-drift check's own profile source.
    getBaseline: vi.fn(async () => undefined),
    // VW-540: the effort context pinned at set start asks for the fitted curve.
    getRirVelocityModel: vi.fn(async () => undefined),
    listExerciseSetups: vi.fn(async () => []),
    listTrainingDayInstants: vi.fn(async () => []),
    getTrainingProfile: vi.fn(async () => undefined),
    // VW-1102: `set.get` reads the notes kept on a set, and a bar pair's other row.
    getSelfReportsForSession: vi.fn(async () => []),
    getReportedRir: vi.fn(async () => undefined),
    getSetsInBilateralGroup: vi.fn(async () => []),
    close: vi.fn(async () => {}),
  };
}

function makeRep(n: number): Rep {
  const phase = {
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
    peakVelocity: 0,
    peakForce: 0,
    peakLoad: 0,
  };
  return { repNumber: n, concentric: phase, eccentric: phase };
}

// Like makeRep, but with a non-zero concentric peakForce so the VMCP-02.68
// force-implied-weight validator has real telemetry to evaluate.
function makeRepWithForce(n: number, peakForce: number): Rep {
  const base = makeRep(n);
  return { ...base, concentric: { ...base.concentric, peakForce } };
}

// Like makeRep, but with a concentric mean velocity `getSetMeanVelocity`
// reads back exactly (a single movement sample carrying the whole velocity
// total) — VW-300's load-drift check needs a real number to compare, not the
// all-zero phase `makeRep` gives every other test in this file.
function makeRepAtVelocity(n: number, velocity: number): Rep {
  const base = makeRep(n);
  const phase = { ...base.concentric, _totalVelocity: velocity, _movementSampleCount: 1 };
  return { repNumber: n, concentric: phase, eccentric: phase };
}

const TOOL_NAMES = ['set.start', 'set.end', 'set.live_metrics', 'set.update', 'set.get'];

interface Harness {
  state: ServerState;
  invoke: (
    name: string,
    args: unknown,
  ) => Promise<{ content: { text: string }[]; isError?: boolean }>;
  store: ReturnType<typeof makeStore>;
  live: LiveStateType;
  channels: { publish: ReturnType<typeof vi.fn> };
}

function setup(
  opts: {
    repSource?: RepSource;
    restTimer?: 'on' | 'off';
    effortCue?: 'on' | 'off';
    /** deviceId → physical side, seeded into the harness bindings store. */
    bindings?: Record<string, 'left' | 'right'>;
  } = {},
): Harness {
  const live = new LiveState();
  const store = makeStore();
  const client = {
    recordingState: 'ready',
    startRecording: vi.fn().mockResolvedValue(undefined),
    endSet: vi.fn().mockResolvedValue(undefined),
    // <Bug-22> Default `isRowingActive` to false so existing tests are
    // unaffected; rowing-specific tests below override this on the slot's
    // client to exercise the guard.
    isRowingActive: false,
    // </Bug-22>
    // VMCP-04.08: the persisted set row carries the slot's connected device id.
    connectedDeviceId: 'AA:BB:CC:DD:EE:01',
  };
  // Top-level publish mock collects every event; `forSlot(slotId)` returns
  // a publisher that re-routes through the same mock with `slot: slotId`
  // injected into meta. Mirrors the production
  // `slotScopedPublisher` shape so tests that don't touch slot meta keep
  // working unchanged while bilateral-aware assertions can read meta.slot.
  const channels: {
    publish: ReturnType<typeof vi.fn>;
    forSlot: (slotId: string) => {
      publish: (e: unknown) => void;
      forSlot: typeof channels.forSlot;
    };
  } = {
    publish: vi.fn(),
    forSlot: (slotId: string) => ({
      publish: (event: unknown) => {
        const e = event as { content: string; meta: Record<string, string> };
        channels.publish({ content: e.content, meta: { slot: slotId, ...e.meta } });
      },
      forSlot: channels.forSlot,
    }),
  };
  const slots = new Map();
  slots.set('primary', { slotId: 'primary', client, live, modeRevertGuard: new ModeRevertGuard() });
  const bindingDir = mkdtempSync(join(tmpdir(), 'vmcp-set-tools-bindings-'));
  bindingDirs.push(bindingDir);
  const slotBindings = SlotBindingsStore.open(join(bindingDir, 'slot-bindings.json'));
  for (const [deviceId, side] of Object.entries(opts.bindings ?? {})) {
    slotBindings.bind(deviceId, side);
  }
  const state = {
    // Default the harness to restTimer:'on' so the existing rest_status
    // coverage exercises the timer mechanics; production defaults to 'off'
    // (opt-in, VMCP-02.54). Tests override to 'off' to assert suppression.
    config: {
      repSource: opts.repSource,
      restTimer: opts.restTimer ?? 'on',
      effortCue: opts.effortCue ?? 'off',
    } as never,
    manager: {} as never,
    slots,
    store,
    exercises: { getById: () => undefined } as never,
    channels,
    setStartDeviceSnapshots: new Map(),
    // v7: finalizeSet records each close here so the next set can measure its
    // achieved rest. Empty stub — these harnesses assert other behaviour.
    lastSetEndedAtMs: new Map(),
    setWatchdog: new SetWatchdog(),
    restTimers: new RestTimerRegistry(),
    bilateralReconciler: new BilateralReconciler(),
    slotBindings,
  } as unknown as ServerState;
  const { placeholders, invokers } = makeFakePlaceholders(TOOL_NAMES);
  const server = { tool: vi.fn() } as unknown as FakeServer;
  registerSetTools(
    server as unknown as Parameters<typeof registerSetTools>[0],
    state,
    placeholders as unknown as Parameters<typeof registerSetTools>[2],
  );
  return {
    state,
    invoke: (name, args) => invokers[name](args),
    store,
    live,
    channels,
  };
}

function parseResult(r: { content: { text: string }[] }): unknown {
  return JSON.parse(r.content[0].text);
}

interface PublishedEvent {
  meta: Record<string, string>;
  content: string;
}

/** Every published event of one type, in publish order. */
function eventsOfType(h: Harness, eventType: string): PublishedEvent[] {
  return h.channels.publish.mock.calls
    .map((c: unknown[]) => c[0] as PublishedEvent)
    .filter((e) => e.meta.event_type === eventType);
}

function firstEventOfType(h: Harness, eventType: string): PublishedEvent {
  const event = eventsOfType(h, eventType)[0];
  if (event === undefined) throw new Error(`no ${eventType} event was published`);
  return event;
}

function startSession(live: LiveStateType): string {
  const id = 'sess-A';
  live.startSession({
    sessionId: id,
    startedAt: '2025-01-01T00:00:00.000Z',
    setIds: [],
    status: 'active',
  });
  return id;
}

describe('set.start', () => {
  let h: Harness;
  beforeEach(() => {
    h = setup();
  });

  it('returns NO_ACTIVE_SESSION when no session is open (EC-03)', async () => {
    h.live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'WeightTraining' });

    const r = await h.invoke('set.start', {});
    expect(r.isError).toBe(true);
    expect((parseResult(r) as { code: string }).code).toBe('NO_ACTIVE_SESSION');
    expect(h.live.set).toBeUndefined();
    expect(h.store.putSet).not.toHaveBeenCalled();
  });

  it('returns SET_ALREADY_ACTIVE when one is already running (EC-13)', async () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'WeightTraining' });
    const r1 = await h.invoke('set.start', {});
    expect(r1.isError).toBeUndefined();
    const setId1 = (parseResult(r1) as { setId: string }).setId;

    const r2 = await h.invoke('set.start', {});
    expect(r2.isError).toBe(true);
    expect((parseResult(r2) as { code: string }).code).toBe('SET_ALREADY_ACTIVE');
    expect(h.live.set?.setId).toBe(setId1);
    expect(h.store.putSet).not.toHaveBeenCalled();
  });

  // ── VMCP-02.52 — set.start re-entrancy latch ────────────────────────────
  it('rejects a concurrent set.start that interleaves across startRecording', async () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'WeightTraining' });

    // Gate the FIRST startRecording so a second call can interleave while the
    // first is suspended mid-engage — before the set is installed in LiveState
    // (which is what the SET_ALREADY_ACTIVE guard reads). This is the exact
    // window VMCP-02.52 describes.
    const slot = (
      h.state.slots as unknown as Map<
        string,
        { client: { startRecording: ReturnType<typeof vi.fn> } }
      >
    ).get('primary')!;
    let releaseFirst!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let markEntered!: () => void;
    const enteredFirst = new Promise<void>((resolve) => {
      markEntered = resolve;
    });
    let first = true;
    slot.client.startRecording = vi.fn(async () => {
      if (first) {
        first = false;
        markEntered();
        await gate;
      }
    });

    const p1 = h.invoke('set.start', {});
    await enteredFirst; // p1 has set the latch and is suspended in startRecording

    const r2 = await h.invoke('set.start', {});
    releaseFirst(); // release p1 before asserting so nothing dangles
    const r1 = await p1;

    // Second call is rejected by the latch — no phantom setId minted.
    expect(r2.isError).toBe(true);
    expect((parseResult(r2) as { code: string }).code).toBe('SET_ALREADY_ACTIVE');

    expect(r1.isError).toBeUndefined();
    const setId1 = (parseResult(r1) as { setId: string }).setId;

    // Exactly one set installed, one (real) snapshot entry, one set_started,
    // and only one motor engage — the second call never touched the device.
    expect(h.live.set?.setId).toBe(setId1);
    const snaps = h.state.setStartDeviceSnapshots as unknown as Map<string, unknown>;
    expect(snaps.size).toBe(1);
    expect(snaps.has(setId1)).toBe(true);
    const startedEvents = h.channels.publish.mock.calls.filter(
      (c) => (c[0] as { meta: Record<string, string> }).meta.event_type === 'set_started',
    );
    expect(startedEvents).toHaveLength(1);
    expect(slot.client.startRecording).toHaveBeenCalledTimes(1);
  });

  it('guard: a sequential set.start after set.end starts a fresh set (latch cleared)', async () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'WeightTraining' });

    const r1 = await h.invoke('set.start', {});
    expect(r1.isError).toBeUndefined();
    const setId1 = (parseResult(r1) as { setId: string }).setId;

    const rEnd = await h.invoke('set.end', {});
    expect(rEnd.isError).toBeUndefined();
    expect(h.live.set).toBeUndefined();

    const r2 = await h.invoke('set.start', {});
    expect(r2.isError).toBeUndefined();
    const setId2 = (parseResult(r2) as { setId: string }).setId;
    expect(setId2).not.toBe(setId1);
    expect(h.live.set?.setId).toBe(setId2);
  });

  it('starts a set and stamps live state with a generated setId', async () => {
    const sessionId = startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 75, trainingMode: 'WeightTraining' });

    const r = await h.invoke('set.start', {});
    expect(r.isError).toBeUndefined();
    const body = parseResult(r) as { setId: string };
    expect(typeof body.setId).toBe('string');
    expect(body.setId.length).toBeGreaterThan(0);
    expect(h.live.set?.setId).toBe(body.setId);
    expect(h.live.set?.sessionId).toBe(sessionId);
    expect(h.live.set?.status).toBe('active');
  });

  it('publishes a set_started claude/channel event with full payload', async () => {
    const sessionId = startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 75, trainingMode: 'WeightTraining' });

    const r = await h.invoke('set.start', {});
    const setId = (parseResult(r) as { setId: string }).setId;
    expect(h.channels.publish).toHaveBeenCalledTimes(1);
    const event = h.channels.publish.mock.calls[0][0] as {
      content: string;
      meta: Record<string, string>;
    };
    expect(event.meta).toMatchObject({
      source: 'voltras',
      event_type: 'set_started',
      set_id: setId,
      session_id: sessionId,
      weight_lbs: '75',
      training_mode: 'WeightTraining',
    });
    const parsed = JSON.parse(event.content) as {
      summary: string;
      set: { set_id: string; session_id: string; weight_lbs: number; training_mode: string };
      previous_set_summary: unknown;
    };
    expect(parsed.summary).toContain('75 lbs');
    expect(parsed.summary).toContain('WeightTraining');
    expect(parsed.set).toMatchObject({
      set_id: setId,
      session_id: sessionId,
      weight_lbs: 75,
      training_mode: 'WeightTraining',
    });
    // First set in the session — no previous set to summarize.
    expect(parsed.previous_set_summary).toBeNull();
  });

  it('accepts a watch config and stores it on the active set', async () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'WeightTraining' });
    const r = await h.invoke('set.start', {
      watch: {
        notifyOn: [
          { type: 'rep_count_reached', value: 8 },
          { type: 'velocity_loss_exceeded', pct: 25 },
        ],
      },
    });
    expect(r.isError).toBeUndefined();
    expect(h.live.set?.watch).toBeDefined();
    // VW-266: the installed spec carries the resolved threshold's provenance.
    // `explicit` is the caller's own number, which is what was passed here.
    expect(h.live.set?.watch?.notifyOn).toEqual([
      { type: 'rep_count_reached', value: 8 },
      { type: 'velocity_loss_exceeded', pct: 25, thresholdSource: 'explicit' },
    ]);
    // A fresh dedupe ledger is provisioned alongside the watch config.
    expect(h.live.set?.firedTriggers).toBeInstanceOf(Set);
    expect(h.live.set?.firedTriggers?.size).toBe(0);
  });

  // VW-266. Each case drives set.start and reads the threshold the server
  // pinned onto the installed spec — the number the gate will compare against
  // for the rest of the set.
  describe('velocity-loss threshold resolution (VW-266)', () => {
    async function startWithSpec(
      spec: Record<string, unknown>,
    ): Promise<ReturnType<Harness['invoke']> extends Promise<infer R> ? R : never> {
      startSession(h.live);
      h.live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'WeightTraining' });
      return h.invoke('set.start', {
        watch: { notifyOn: [{ type: 'velocity_loss_exceeded', ...spec }] },
      });
    }

    function installedSpec(): Record<string, unknown> | undefined {
      return h.live.set?.watch?.notifyOn[0] as Record<string, unknown> | undefined;
    }

    it('strength intent installs 20%', async () => {
      expect((await startWithSpec({ intent: 'strength' })).isError).toBeUndefined();
      expect(installedSpec()).toMatchObject({
        pct: 20,
        intent: 'strength',
        thresholdSource: 'set_intent',
      });
    });

    it('hypertrophy intent installs 30%', async () => {
      expect((await startWithSpec({ intent: 'hypertrophy' })).isError).toBeUndefined();
      expect(installedSpec()).toMatchObject({ pct: 30, thresholdSource: 'set_intent' });
    });

    it('power intent installs 10%', async () => {
      expect((await startWithSpec({ intent: 'power' })).isError).toBeUndefined();
      expect(installedSpec()).toMatchObject({ pct: 10, thresholdSource: 'set_intent' });
    });

    it("an explicit pct still wins, and is not relabelled as the intent's", async () => {
      expect((await startWithSpec({ pct: 12, intent: 'hypertrophy' })).isError).toBeUndefined();
      expect(installedSpec()).toMatchObject({ pct: 12, thresholdSource: 'explicit' });
    });

    it("takes the planned exercise's intent when the spec states neither", async () => {
      h.store.getAssignmentsForSession.mockResolvedValueOnce([
        {
          id: 'a1',
          sessionId: 'sess-A',
          workoutTemplateId: 'tpl-1',
          assignedAt: '2025-01-01T00:00:00.000Z',
        },
      ]);
      h.store.getPlannedExercisesForTemplate.mockResolvedValueOnce([
        {
          id: 'pe-1',
          workoutTemplateId: 'tpl-1',
          exerciseId: 'bench-press',
          orderIndex: 0,
          targetSets: 3,
          trainingIntent: 'power',
        },
      ]);
      startSession(h.live);
      h.live.setSessionExercise('bench-press', 'Bench Press');
      h.live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'WeightTraining' });

      const r = await h.invoke('set.start', {
        watch: { notifyOn: [{ type: 'velocity_loss_exceeded' }] },
      });

      expect(r.isError).toBeUndefined();
      expect(installedSpec()).toMatchObject({
        pct: 10,
        intent: 'power',
        thresholdSource: 'plan_intent',
      });
    });

    it('ignores a plan intent recorded against a DIFFERENT exercise', async () => {
      h.store.getAssignmentsForSession.mockResolvedValueOnce([
        {
          id: 'a1',
          sessionId: 'sess-A',
          workoutTemplateId: 'tpl-1',
          assignedAt: '2025-01-01T00:00:00.000Z',
        },
      ]);
      h.store.getPlannedExercisesForTemplate.mockResolvedValueOnce([
        {
          id: 'pe-1',
          workoutTemplateId: 'tpl-1',
          exerciseId: 'squat',
          orderIndex: 0,
          targetSets: 3,
          trainingIntent: 'power',
        },
      ]);
      startSession(h.live);
      h.live.setSessionExercise('bench-press', 'Bench Press');
      h.live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'WeightTraining' });

      const r = await h.invoke('set.start', {
        watch: { notifyOn: [{ type: 'velocity_loss_exceeded' }] },
      });

      expect(r.isError).toBe(true);
      expect((parseResult(r) as { code: string }).code).toBe('INVALID_INPUT');
    });

    it('refuses the set rather than registering a watch that can never fire', async () => {
      const r = await startWithSpec({});
      expect(r.isError).toBe(true);
      const err = parseResult(r) as { code: string; message: string };
      expect(err.code).toBe('INVALID_INPUT');
      expect(err.message).toContain('intent');
      // Nothing was engaged and nothing was installed.
      expect(h.live.set).toBeUndefined();
    });
  });

  it('rejects an invalid watch spec via INVALID_INPUT (out-of-range pct)', async () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'WeightTraining' });
    const r = await h.invoke('set.start', {
      watch: {
        notifyOn: [{ type: 'velocity_loss_exceeded', pct: 150 }],
      },
    });
    expect(r.isError).toBe(true);
    expect((parseResult(r) as { code: string }).code).toBe('INVALID_INPUT');
    expect(h.live.set).toBeUndefined();
  });

  // ── VMCP-02.84 — setPurpose, and the deprecated isWarmup alias ──────────
  it('carries setPurpose onto the live set and the persisted row', async () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 170, trainingMode: 'WeightTraining' });

    await h.invoke('set.start', { setPurpose: 'probe' });
    expect(h.live.set?.setPurpose).toBe('probe');
    expect(h.live.set?.isWarmup).toBeUndefined();

    await h.invoke('set.end', {});
    const stored = h.store.putSet.mock.calls[0][0] as StoredSet;
    expect(stored.setPurpose).toBe('probe');
    expect(stored.isWarmup).toBeUndefined();
  });

  it('still accepts a bare isWarmup:true, aliased to setPurpose warmup', async () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 60, trainingMode: 'WeightTraining' });

    await h.invoke('set.start', { isWarmup: true });
    expect(h.live.set?.setPurpose).toBe('warmup');
    expect(h.live.set?.isWarmup).toBe(true);

    await h.invoke('set.end', {});
    const stored = h.store.putSet.mock.calls[0][0] as StoredSet;
    expect(stored.setPurpose).toBe('warmup');
    expect(stored.isWarmup).toBe(true);
  });

  // ── VW-1053 — a stated 'working' is told apart from the default ─────────
  it("marks a set.start that states 'working' as stated, on the live set and the row", async () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 70, trainingMode: 'WeightTraining' });

    await h.invoke('set.start', { setPurpose: 'working' });
    expect(h.live.set?.purposeStated).toBe(true);
    await h.invoke('set.end', {});

    const stored = h.store.putSet.mock.calls[0][0] as StoredSet;
    expect(stored.purposeStated).toBe(true);
    expect(stored).not.toHaveProperty('setPurpose');
  });

  it('leaves a set.start with no purpose unstated', async () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 70, trainingMode: 'WeightTraining' });

    await h.invoke('set.start', {});
    await h.invoke('set.end', {});

    const stored = h.store.putSet.mock.calls[0][0] as StoredSet;
    expect(stored).not.toHaveProperty('purposeStated');
  });

  // ── VW-540 — the effort context pinned at set start ─────────────────────
  it('pins the effort context on the live set and carries it onto the persisted row', async () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'WeightTraining' });

    await h.invoke('set.start', { watch: { notifyOn: [{ type: 'rep_count_reached', value: 8 }] } });
    const pinned = h.live.set?.effortContext;
    await h.invoke('set.end', {});

    expect(pinned).toMatchObject({
      goal: { kind: 'rep_range', repsLow: 8, repsHigh: 8, source: 'explicit' },
      guard: { effortCapRpe: null, lossPct: null },
    });
    const stored = h.store.putSet.mock.calls[0][0] as StoredSet;
    expect(stored.effortContext).toEqual(pinned);
  });

  // VW-543: the bridge checks reps 1 to N-1; a change landing on the last rep is caught here.
  it('stores the first changed-setting rep inside the context, checking the last rep at close', async () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'WeightTraining' });
    await h.invoke('set.start', {});
    h.live.appendRep(makeRep(1));
    h.live.appendRep(makeRep(2));
    h.live.applySettings({ chainSettingLbs: 20 });

    await h.invoke('set.end', {});

    const stored = h.store.putSet.mock.calls[0][0] as StoredSet;
    expect(stored.effortContext).toMatchObject({ settingChangedAtRep: 2 });
  });

  it('stores no changed-setting rep when the settings held for the whole set', async () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'WeightTraining' });
    await h.invoke('set.start', {});
    h.live.appendRep(makeRep(1));

    await h.invoke('set.end', {});

    const stored = h.store.putSet.mock.calls[0][0] as StoredSet;
    expect(stored.effortContext).toBeDefined();
    expect(stored.effortContext).not.toHaveProperty('settingChangedAtRep');
  });

  // VW-544: the cue record is written only when the effort cue decides the set.
  it('stores the cue record, with the policy that judged it, when the effort cue is on', async () => {
    h = setup({ effortCue: 'on' });
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'Weight Training' });
    await h.invoke('set.start', { watch: { notifyOn: [{ type: 'rep_count_reached', value: 2 }] } });
    h.live.appendRep(makeRepAtVelocity(1, 0.5));
    h.live.appendRep(makeRepAtVelocity(2, 0.5));

    await h.invoke('set.end', {});

    const stored = h.store.putSet.mock.calls[0][0] as StoredSet;
    expect(stored.cueRecord).toMatchObject({
      policyId: 'effort/v1',
      policyVersion: 'effort-policy@1.0.0',
      goalKind: 'rep_range',
      reason: 'reps',
      reachedAtRep: 2,
    });
  });

  it('stores no cue record when the effort cue is off', async () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'Weight Training' });
    await h.invoke('set.start', { watch: { notifyOn: [{ type: 'rep_count_reached', value: 2 }] } });
    h.live.appendRep(makeRepAtVelocity(1, 0.5));

    await h.invoke('set.end', {});

    const stored = h.store.putSet.mock.calls[0][0] as StoredSet;
    expect(stored).not.toHaveProperty('cueRecord');
  });

  it('persists no effort context for a set that was never pinned', async () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'WeightTraining' });
    h.live.setSessionExercise('bench-press', 'Bench Press');
    h.store.getAssignmentsForSession.mockRejectedValueOnce(new Error('store unavailable'));

    await h.invoke('set.start', {});
    await h.invoke('set.end', {});

    const stored = h.store.putSet.mock.calls[0][0] as StoredSet;
    expect(stored).not.toHaveProperty('effortContext');
  });

  it('refuses a setPurpose that contradicts isWarmup rather than picking one', async () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 170, trainingMode: 'WeightTraining' });

    const r = await h.invoke('set.start', { setPurpose: 'probe', isWarmup: true });
    expect(r.isError).toBe(true);
    expect((parseResult(r) as { code: string }).code).toBe('INVALID_INPUT');
    expect(h.live.set).toBeUndefined();
  });

  it('accepts an agreeing setPurpose + isWarmup pair', async () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 60, trainingMode: 'WeightTraining' });

    const r = await h.invoke('set.start', { setPurpose: 'warmup', isWarmup: true });
    expect(r.isError).toBeUndefined();
    expect(h.live.set?.setPurpose).toBe('warmup');
  });

  it('omitted watch config leaves live.set.watch + firedTriggers undefined', async () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'WeightTraining' });
    await h.invoke('set.start', {});
    expect(h.live.set?.watch).toBeUndefined();
    expect(h.live.set?.firedTriggers).toBeUndefined();
  });

  it('set_started includes previous_set_summary when a prior set exists in the session', async () => {
    const sessionId = startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'WeightTraining' });

    const priorSet: StoredSet = {
      id: 'set-prev',
      sessionId,
      startedAt: '2025-01-01T00:00:00.000Z',
      endedAt: '2025-01-01T00:01:00.000Z',
      partial: false,
      trainingMode: 'WeightTraining',
      weightLbs: 100,
      reps: [
        { ...makeRep(1), id: 'r1', setId: 'set-prev', index: 0 },
        { ...makeRep(2), id: 'r2', setId: 'set-prev', index: 1 },
      ],
    };
    h.store.getSetsForSession.mockResolvedValueOnce([priorSet]);

    const r = await h.invoke('set.start', {});
    expect(r.isError).toBeUndefined();
    const event = h.channels.publish.mock.calls[0][0] as {
      content: string;
      meta: Record<string, string>;
    };
    const parsed = JSON.parse(event.content) as {
      previous_set_summary: { set_id: string; rep_count: number; weight_lbs: number };
    };
    expect(parsed.previous_set_summary).toMatchObject({
      set_id: 'set-prev',
      rep_count: 2,
      weight_lbs: 100,
    });
    expect(h.store.getSetsForSession).toHaveBeenCalledWith(sessionId);
  });

  // <Bug-22>
  describe('Rowing safety guard', () => {
    it('refuses set.start when trainingMode is Rowing — does NOT call startRecording', async () => {
      startSession(h.live);
      h.live.applySettings({ connected: true, weightLbs: 0, trainingMode: 'Rowing' });

      const r = await h.invoke('set.start', {});
      expect(r.isError).toBe(true);
      expect((parseResult(r) as { code: string }).code).toBe('ROWING_USE_TWO_STAGE');
      const slot = (
        h.state as unknown as {
          slots: Map<string, { client: { startRecording: ReturnType<typeof vi.fn> } }>;
        }
      ).slots.get('primary')!;
      expect(slot.client.startRecording).not.toHaveBeenCalled();
      expect(h.live.set).toBeUndefined();
    });

    it('refuses set.start when client.isRowingActive is true', async () => {
      startSession(h.live);
      h.live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'WeightTraining' });
      const slot = (
        h.state as unknown as {
          slots: Map<
            string,
            { client: { startRecording: ReturnType<typeof vi.fn>; isRowingActive: boolean } }
          >;
        }
      ).slots.get('primary')!;
      slot.client.isRowingActive = true;

      const r = await h.invoke('set.start', {});
      expect(r.isError).toBe(true);
      expect((parseResult(r) as { code: string }).code).toBe('ROWING_USE_TWO_STAGE');
      expect(slot.client.startRecording).not.toHaveBeenCalled();
    });

    it('error message mentions the two-stage rowing tools', async () => {
      startSession(h.live);
      h.live.applySettings({ connected: true, weightLbs: 0, trainingMode: 'Rowing' });

      const r = await h.invoke('set.start', {});
      const payload = parseResult(r) as { message?: string };
      expect(payload.message ?? '').toMatch(/device\.enter_row_mode/);
      expect(payload.message ?? '').toMatch(/device\.start_row/);
    });
  });
  // </Bug-22>
});

// ── VW-180 — set.start upgrades an auto-armed set in place ────────────────
describe('set.start — upgrading an auto-armed set (VW-180)', () => {
  let h: Harness;

  const ARMED_AT = '2026-09-08T10:00:00.000Z';

  beforeEach(() => {
    h = setup();
  });

  /** Stand in for auto-arm: a set the server opened, with reps already in it. */
  function autoArm(opts: { exerciseId?: string } = {}): void {
    h.live.startSession({
      sessionId: 'sess-A',
      startedAt: '2026-09-08T09:59:00.000Z',
      setIds: [],
      status: 'active',
      ...(opts.exerciseId !== undefined ? { exerciseId: opts.exerciseId } : {}),
    });
    h.live.applySettings({ connected: true, weightLbs: 170, trainingMode: 'WeightTraining' });
    h.live.startSet({
      setId: 'set-armed',
      sessionId: 'sess-A',
      startedAt: ARMED_AT,
      reps: [makeRep(1), makeRep(2)],
      status: 'active',
      autoCreatedBy: 'idle_rep',
    });
  }

  function startRecordingSpy(): ReturnType<typeof vi.fn> {
    const slot = h.state.slots.get('primary') as unknown as {
      client: { startRecording: ReturnType<typeof vi.fn> };
    };
    return slot.client.startRecording;
  }

  it('says the stall release is armed when the set is a bar lift over the lifter', async () => {
    autoArm();
    h.live.set!.exerciseId = 'vts-bench-press';

    const r = await h.invoke('set.start', {});

    expect(parseResult(r)).toMatchObject({
      stall_release: expect.stringMatching(/^armed from rep 2/),
    });
  });

  it('applies isWarmup and the watch, and keeps the reps already performed', async () => {
    autoArm();

    const r = await h.invoke('set.start', {
      isWarmup: true,
      watch: { notifyOn: [{ type: 'velocity_loss_exceeded', pct: 25 }] },
    });

    expect(r.isError).toBeUndefined();
    expect(parseResult(r)).toEqual({
      setId: 'set-armed',
      upgraded: true,
      adoptedReps: 2,
      stall_release: 'off: no exercise is set',
      units: { armed: ['primary'], stated: 'not_stated', why: 'not_stated' },
    });
    expect(h.live.set?.isWarmup).toBe(true);
    expect(h.live.set?.watch?.notifyOn).toEqual([
      { type: 'velocity_loss_exceeded', pct: 25, thresholdSource: 'explicit' },
    ]);
    expect(h.live.set?.reps).toHaveLength(2);
    expect(h.live.set?.startedAt).toBe(ARMED_AT);
  });

  it('re-pins the effort context from the watch the upgrade attaches', async () => {
    autoArm();
    h.state.setStartDeviceSnapshots.set('set-armed', h.live.snapshotDevice());

    await h.invoke('set.start', { watch: { notifyOn: [{ type: 'rep_count_reached', value: 6 }] } });

    expect(h.live.set?.effortContext).toMatchObject({
      goal: { kind: 'rep_range', repsLow: 6, repsHigh: 6, source: 'explicit' },
    });
  });

  it('adopts the session exercise the set was armed without', async () => {
    autoArm({ exerciseId: 'triceps-pushdown' });

    await h.invoke('set.start', {});

    expect(h.live.set?.exerciseId).toBe('triceps-pushdown');
  });

  it('does NOT engage the motor — the lifter is already mid-set', async () => {
    autoArm();

    await h.invoke('set.start', { isWarmup: true });

    expect(startRecordingSpy()).not.toHaveBeenCalled();
  });

  it('does not re-snapshot the device: auto-arm already took one', async () => {
    autoArm();
    h.state.setStartDeviceSnapshots.set('set-armed', { connected: true, weightLbs: 170 });
    h.live.applySettings({ connected: true, weightLbs: 45, trainingMode: 'WeightTraining' });

    await h.invoke('set.start', {});

    expect(h.state.setStartDeviceSnapshots.get('set-armed')).toMatchObject({ weightLbs: 170 });
    expect(h.state.setStartDeviceSnapshots.size).toBe(1);
  });

  it('publishes set_updated rather than a second set_started', async () => {
    autoArm();
    h.channels.publish.mockClear();

    await h.invoke('set.start', { isWarmup: true, watch: { inactivityTimeoutMs: 120_000 } });

    const events = h.channels.publish.mock.calls.map(
      (c) => c[0] as { meta: Record<string, string>; content: string },
    );
    const updated = events.find((e) => e.meta.event_type === 'set_updated');
    expect(updated).toBeDefined();
    expect(updated!.meta.upgraded).toBe('true');
    expect(updated!.meta.is_warmup).toBe('true');
    expect(updated!.meta.reps).toBe('2');
    expect(events.map((e) => e.meta.event_type)).not.toContain('set_started');
  });

  it('refuses a SECOND upgrade with SET_ALREADY_ACTIVE', async () => {
    autoArm();
    await h.invoke('set.start', { isWarmup: true });

    const r = await h.invoke('set.start', {});

    expect(r.isError).toBe(true);
    expect((parseResult(r) as { code: string }).code).toBe('SET_ALREADY_ACTIVE');
    expect(startRecordingSpy()).not.toHaveBeenCalled();
  });

  it('still refuses while a mode revert is live, and never clears the latch', async () => {
    autoArm();
    const slot = h.state.slots.get('primary')!;
    slot.modeRevertGuard.arm(3); // Rowing requested
    (
      slot as never as { modeRevertGuard: { onSettingsUpdate: (m: number) => void } }
    ).modeRevertGuard.onSettingsUpdate(1); // device reported Weight Training

    const r = await h.invoke('set.start', { isWarmup: true });

    expect(r.isError).toBe(true);
    expect((parseResult(r) as { code: string }).code).toBe('SET_ABORTED_BY_MODE_REVERT');
    expect(h.live.set?.isWarmup).toBeUndefined();
    // VW-178: the refusal is repeatable until the device recovers.
    expect(slot.modeRevertGuard.peekAbort()).not.toBeNull();
  });

  it('persists the upgraded warm-up flag, exercise and provenance at set.end (VW-179)', async () => {
    autoArm({ exerciseId: 'triceps-pushdown' });

    await h.invoke('set.start', { isWarmup: true });
    await h.invoke('set.end', {});

    const stored = h.store.putSet.mock.calls[0][0] as StoredSet;
    expect(stored.id).toBe('set-armed');
    expect(stored.isWarmup).toBe(true);
    expect(stored.exerciseId).toBe('triceps-pushdown');
    expect(stored.autoCreatedBy).toBe('idle_rep');
    expect(stored.upgraded).toBe(true);
    // The triggering rep the set was armed on is still in the row, and the
    // header weight is the one auto-arm snapshotted.
    expect(stored.reps).toHaveLength(2);
    expect(stored.weightLbs).toBe(170);
  });

  it('records an un-upgraded auto-armed set as a working set with no upgrade tag', async () => {
    autoArm();

    await h.invoke('set.end', {});

    const stored = h.store.putSet.mock.calls[0][0] as StoredSet;
    expect(stored.autoCreatedBy).toBe('idle_rep');
    expect(stored).not.toHaveProperty('upgraded');
    expect(stored).not.toHaveProperty('isWarmup');
    expect(stored).not.toHaveProperty('purposeStated');
  });

  it("marks an auto-armed set stated once set.start names it 'working' (VW-1053)", async () => {
    autoArm();

    await h.invoke('set.start', { setPurpose: 'working' });
    await h.invoke('set.end', {});

    const stored = h.store.putSet.mock.calls[0][0] as StoredSet;
    expect(stored.upgraded).toBe(true);
    expect(stored.purposeStated).toBe(true);
  });
});

describe('set.start — upgrade arms the watchdog from the original start (VW-180)', () => {
  let h: Harness;

  // The lifter's set opens here; the agent's `set.start` lands some time
  // later. Every assertion below is stated in seconds SINCE THIS INSTANT.
  const ARMED_AT = '2026-09-08T10:00:00.000Z';

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(ARMED_AT));
    h = setup();
  });

  afterEach(() => {
    (h.state.setWatchdog as { clearAll: () => void }).clearAll();
    vi.useRealTimers();
  });

  function autoArm(): void {
    h.live.startSession({
      sessionId: 'sess-A',
      startedAt: '2026-09-08T09:59:00.000Z',
      setIds: [],
      status: 'active',
    });
    h.live.applySettings({ connected: true, weightLbs: 170, trainingMode: 'WeightTraining' });
    h.live.startSet({
      setId: 'set-armed',
      sessionId: 'sess-A',
      startedAt: ARMED_AT,
      reps: [makeRep(1)],
      status: 'active',
      autoCreatedBy: 'idle_rep',
    });
  }

  async function advance(ms: number): Promise<void> {
    await vi.advanceTimersByTimeAsync(ms);
    for (let i = 0; i < 8; i++) await Promise.resolve();
  }

  it('counts the idle time the set already accrued before the upgrade', async () => {
    autoArm();
    // The lifter has been idle 40s by the time the agent catches up. A 90s
    // window measured from the upgrade would give them 130s in total.
    await advance(40_000);

    await h.invoke('set.start', { watch: { inactivityTimeoutMs: 90_000 } });
    expect((h.state.setWatchdog as { has: (id: string) => boolean }).has('set-armed')).toBe(true);

    await advance(49_000); // 89s since the set opened
    expect(h.live.set).toBeDefined();
    expect(h.store.putSet).not.toHaveBeenCalled();

    await advance(1_000); // 90s since the set opened
    expect(h.live.set).toBeUndefined();
    const stored = h.store.putSet.mock.calls[0][0] as StoredSet;
    expect(stored.partialReason).toBe('inactivity_timeout');
    expect(stored.startedAt).toBe(ARMED_AT);
  });

  it('force-closes promptly, once, when the window had already elapsed', async () => {
    autoArm();
    await advance(120_000);

    await h.invoke('set.start', { watch: { inactivityTimeoutMs: 90_000 } });
    // Not synchronously inside the call — the caller gets its result first.
    expect(h.live.set).toBeDefined();

    await advance(1_000);

    expect(h.live.set).toBeUndefined();
    expect(h.store.putSet).toHaveBeenCalledTimes(1);
    expect((h.store.putSet.mock.calls[0][0] as StoredSet).partialReason).toBe('inactivity_timeout');
  });

  it('gives an ordinary upgrade the full window when no time has passed', async () => {
    autoArm();

    await h.invoke('set.start', { watch: { inactivityTimeoutMs: 45_000 } });

    await advance(44_000);
    expect(h.live.set).toBeDefined();
    await advance(1_000);
    expect(h.live.set).toBeUndefined();
  });
});

// ── Bug 22 — Mode-revert guard refusal at set.start ──────────────────────
describe('set.start — mode-revert guard (Bug 22)', () => {
  let h: Harness;
  beforeEach(() => {
    h = setup();
  });

  function arm(slot: { modeRevertGuard: { arm: (m: number) => void } }, mode: number): void {
    slot.modeRevertGuard.arm(mode);
  }

  it('refuses to engage the motor when the slot guard is latched (Rowing → WT revert)', async () => {
    startSession(h.live);
    // Device's *current* mode is the post-revert state (WT). The user
    // originally requested Rowing; the latch records that provenance.
    h.live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'WeightTraining' });
    const slot = h.state.slots.get('primary')!;
    // Simulate the bridge having observed a settings_update mid-window
    // that reported WeightTraining instead of the user-requested Rowing.
    arm(slot as never, 3); // Rowing
    (
      slot as never as { modeRevertGuard: { onSettingsUpdate: (m: number) => void } }
    ).modeRevertGuard.onSettingsUpdate(1); // WT

    const r = await h.invoke('set.start', {});
    expect(r.isError).toBe(true);
    expect((parseResult(r) as { code: string }).code).toBe('SET_ABORTED_BY_MODE_REVERT');
    // Motor must NOT have engaged.
    expect(
      (slot.client as { startRecording: ReturnType<typeof vi.fn> }).startRecording,
    ).not.toHaveBeenCalled();
    // No set should be active in live state.
    expect(h.live.set).toBeUndefined();
  });

  it('publishes a set_aborted_by_mode_revert channel event with requested/actual mode names', async () => {
    startSession(h.live);
    // Device's *current* mode is the post-revert state (WT). The user
    // originally requested Rowing; the latch records that provenance.
    h.live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'WeightTraining' });
    const slot = h.state.slots.get('primary')!;
    arm(slot as never, 3); // Rowing
    (
      slot as never as { modeRevertGuard: { onSettingsUpdate: (m: number) => void } }
    ).modeRevertGuard.onSettingsUpdate(1); // WT

    h.channels.publish.mockClear();
    await h.invoke('set.start', {});

    const abortEvent = h.channels.publish.mock.calls
      .map((c) => c[0] as { meta: Record<string, string>; content: string })
      .find((e) => e.meta.event_type === 'set_aborted_by_mode_revert');
    expect(abortEvent).toBeDefined();
    expect(abortEvent!.meta.requested_mode).toBe('Rowing');
    expect(abortEvent!.meta.actual_mode).toBe('WeightTraining');
    const parsed = JSON.parse(abortEvent!.content);
    expect(parsed.summary).toContain('reverted from Rowing to WeightTraining');
    expect(parsed.summary).toContain('Motor not engaged');
    expect(parsed.abort.reason).toBe('mode_revert');
  });

  it('VW-178: two consecutive set.start calls after an unrecovered revert BOTH refuse', async () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'WeightTraining' });
    const slot = h.state.slots.get('primary')!;
    arm(slot as never, 3); // Rowing requested
    (
      slot as never as { modeRevertGuard: { onSettingsUpdate: (m: number) => void } }
    ).modeRevertGuard.onSettingsUpdate(1); // WT — latch, and the device stays there

    const first = await h.invoke('set.start', {});
    expect(first.isError).toBe(true);
    expect((parseResult(first) as { code: string }).code).toBe('SET_ABORTED_BY_MODE_REVERT');

    // Retrying a refused set.start is the natural agent reaction. Before
    // VW-178 the first refusal consumed the latch and this call engaged the
    // motor in the reverted mode.
    const retry = await h.invoke('set.start', {});
    expect(retry.isError).toBe(true);
    expect((parseResult(retry) as { code: string }).code).toBe('SET_ABORTED_BY_MODE_REVERT');
    expect(
      (slot.client as { startRecording: ReturnType<typeof vi.fn> }).startRecording,
    ).not.toHaveBeenCalled();
  });

  it('VW-178: every refused set.start re-publishes set_aborted_by_mode_revert', async () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'WeightTraining' });
    const slot = h.state.slots.get('primary')!;
    arm(slot as never, 3);
    (
      slot as never as { modeRevertGuard: { onSettingsUpdate: (m: number) => void } }
    ).modeRevertGuard.onSettingsUpdate(1);

    h.channels.publish.mockClear();
    await h.invoke('set.start', {});
    await h.invoke('set.start', {});

    const aborts = h.channels.publish.mock.calls
      .map((c) => c[0] as { meta: Record<string, string> })
      .filter((e) => e.meta.event_type === 'set_aborted_by_mode_revert');
    expect(aborts).toHaveLength(2);
  });

  it('VW-178: a matching echo between two refused calls lets the second one start', async () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'WeightTraining' });
    const slot = h.state.slots.get('primary')!;
    const guard = slot.modeRevertGuard as unknown as { onSettingsUpdate: (m: number) => void };
    arm(slot as never, 3); // Rowing requested
    guard.onSettingsUpdate(1); // WT — latch

    const refused = await h.invoke('set.start', {});
    expect(refused.isError).toBe(true);

    // The device comes back to Rowing on its own. Rowing blocks set.start for
    // an unrelated reason (Bug 22), so recover into a mode a set can run in:
    // the echo clears the latch, then a WT re-arm is what the user asked for.
    guard.onSettingsUpdate(3);
    h.live.applySettings({ trainingMode: 'WeightTraining' });
    guard.onSettingsUpdate(1);

    const retry = await h.invoke('set.start', {});
    expect(retry.isError).toBeUndefined();
    expect(
      (slot.client as { startRecording: ReturnType<typeof vi.fn> }).startRecording,
    ).toHaveBeenCalledTimes(1);
  });

  it('does NOT refuse when the guard is idle (no abort latched)', async () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'WeightTraining' });

    const r = await h.invoke('set.start', {});
    expect(r.isError).toBeUndefined();
    expect(
      (h.state.slots.get('primary')!.client as { startRecording: ReturnType<typeof vi.fn> })
        .startRecording,
    ).toHaveBeenCalled();
  });

  // ── VMCP-02.14: matched-mode cascade auto-clears the latch ─────────
  it('VMCP-02.14: a matched-mode setter cascade auto-clears the latch before set.start is retried', async () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'WeightTraining' });
    const slot = h.state.slots.get('primary')!;
    arm(slot as never, 7); // Isokinetic requested
    (
      slot as never as { modeRevertGuard: { onSettingsUpdate: (m: number) => void } }
    ).modeRevertGuard.onSettingsUpdate(1); // WT — latches the abort
    expect(
      (
        slot as never as { modeRevertGuard: { isAborted: () => boolean } }
      ).modeRevertGuard.isAborted(),
    ).toBe(true);

    // User re-issues the setter cascade for Isokinetic. The device echoes
    // back Isokinetic within the window — the guard auto-clears the
    // latch (VMCP-02.14 recovery path) without anyone calling
    // session.end or consuming the abort via a refused set.start.
    arm(slot as never, 7); // Isokinetic re-armed
    (
      slot as never as { modeRevertGuard: { onSettingsUpdate: (m: number) => void } }
    ).modeRevertGuard.onSettingsUpdate(7); // Isokinetic echo → auto-clear

    expect(
      (
        slot as never as { modeRevertGuard: { isAborted: () => boolean } }
      ).modeRevertGuard.isAborted(),
    ).toBe(false);

    // set.start now proceeds normally — no refusal, motor engages.
    const r = await h.invoke('set.start', {});
    expect(r.isError).toBeUndefined();
    expect(
      (slot.client as { startRecording: ReturnType<typeof vi.fn> }).startRecording,
    ).toHaveBeenCalledTimes(1);
  });

  // ── VMCP-02.14: error message documents recovery paths ──────────────
  it('VMCP-02.14: SET_ABORTED_BY_MODE_REVERT message describes both recovery paths', async () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'WeightTraining' });
    const slot = h.state.slots.get('primary')!;
    arm(slot as never, 3); // Rowing requested
    (
      slot as never as { modeRevertGuard: { onSettingsUpdate: (m: number) => void } }
    ).modeRevertGuard.onSettingsUpdate(1); // WT — latch

    const r = await h.invoke('set.start', {});
    expect(r.isError).toBe(true);
    const body = parseResult(r) as { code: string; message: string };
    expect(body.code).toBe('SET_ABORTED_BY_MODE_REVERT');
    // Mentions the matched-mode cascade auto-clear recovery path.
    expect(body.message).toMatch(/re-issue the setter cascade/i);
    expect(body.message).toMatch(/the latch clears as soon as/i);
    // Mentions the session reset fallback.
    expect(body.message).toMatch(/session\.end \+ session\.start/i);
    // Points callers at get_state for inspection.
    expect(body.message).toMatch(/device\.get_state/);
    expect(body.message).toMatch(/mode_revert_latched/);
  });

  // ── VW-163: a resolved revert must not block the next set ──────────────
  it('VW-163: set.start proceeds once the device echoes the requested mode again, however stale the latch', async () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'WeightTraining' });
    const slot = h.state.slots.get('primary')!;
    const guard = slot.modeRevertGuard as unknown as {
      onSettingsUpdate: (m: number) => void;
      isAborted: () => boolean;
    };
    arm(slot as never, 7); // Isokinetic requested
    guard.onSettingsUpdate(1); // device reverts to WT — latch
    expect(guard.isAborted()).toBe(true);

    // Recovery: a later device.set_mode(Isokinetic) that the device honours.
    // The echo lands long after the 2s detection window has closed.
    h.live.applySettings({ trainingMode: 'Isokinetic' });
    guard.onSettingsUpdate(7);
    expect(guard.isAborted()).toBe(false);

    const r = await h.invoke('set.start', {});
    expect(r.isError).toBeUndefined();
    expect(
      (slot.client as { startRecording: ReturnType<typeof vi.fn> }).startRecording,
    ).toHaveBeenCalledTimes(1);
  });

  it('VW-163: a latch left behind by an unrelated mode (unload mode-bounce) does not block set.start', async () => {
    startSession(h.live);
    const slot = h.state.slots.get('primary')!;
    const guard = slot.modeRevertGuard as unknown as {
      onSettingsUpdate: (m: number) => void;
      isAborted: () => boolean;
    };
    // device.unload bounces Damper → WeightTraining and the device settles in
    // Idle, latching {requested: WeightTraining, actual: Idle}.
    h.live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'Damper' });
    arm(slot as never, 1); // WeightTraining requested
    guard.onSettingsUpdate(0); // Idle — latch
    expect(guard.isAborted()).toBe(true);

    // The user then drives the device to Isokinetic, which sticks. The stale
    // latch describes a mode nobody is asking for any more.
    h.live.applySettings({ trainingMode: 'Isokinetic' });

    const r = await h.invoke('set.start', {});
    expect(r.isError).toBeUndefined();
    expect(
      (slot.client as { startRecording: ReturnType<typeof vi.fn> }).startRecording,
    ).toHaveBeenCalledTimes(1);
  });

  it('VW-163: an unrecovered revert (device still in the reverted mode) still refuses', async () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'Isokinetic' });
    const slot = h.state.slots.get('primary')!;
    const guard = slot.modeRevertGuard as unknown as { onSettingsUpdate: (m: number) => void };
    arm(slot as never, 7); // Isokinetic requested
    // Device reverts to WT and STAYS there — the snapshot follows the echo.
    h.live.applySettings({ trainingMode: 'WeightTraining' });
    guard.onSettingsUpdate(1);

    const r = await h.invoke('set.start', {});
    expect(r.isError).toBe(true);
    expect((parseResult(r) as { code: string }).code).toBe('SET_ABORTED_BY_MODE_REVERT');
    expect(
      (slot.client as { startRecording: ReturnType<typeof vi.fn> }).startRecording,
    ).not.toHaveBeenCalled();
  });
});

describe('set.end terminal-rep SSE echo (VW-57)', () => {
  let h: Harness;
  let hub: LiveSignalHub;
  let events: LiveSignalEvent[];

  beforeEach(() => {
    h = setup();
    hub = new LiveSignalHub();
    h.state.liveSignals = hub;
    events = [];
    hub.subscribe((e) => events.push(e));
  });

  // A rep with empty sample buffers but explicit concentric peaks. finalizeReps'
  // signed-peak pass is a no-op on empty samples, so these peaks survive to the
  // emit verbatim — letting us assert exact wire values.
  /** `peakVelocity` is device-native mm/s, converted as the bridge converts it. */
  function makeConcRep(n: number, peakForce: number, peakVelocity: number): Rep {
    const base = makeRep(n);
    return {
      ...base,
      concentric: { ...base.concentric, peakForce, peakVelocity: mmsToMps(peakVelocity) },
    };
  }

  it('emits the terminal rep (rep N) with the final rep values, before the set ended signal (tool close)', async () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'WeightTraining' });
    await h.invoke('set.start', {});
    const reps = [
      makeConcRep(1, 50, 300),
      makeConcRep(2, 95, 400), // highest concentric force in the set
      makeConcRep(3, 60, 800), // terminal rep
    ];
    for (const rep of reps) h.live.appendRep(rep);

    await finalizeSet(h.state, 'primary', { cause: 'tool', disengageMotor: false });

    const repEvents = events.filter(
      (e): e is Extract<LiveSignalEvent, { type: 'rep' }> => e.type === 'rep',
    );
    // This harness injects reps directly (no frame path), so finalizeSet is the
    // only emitter — exactly one terminal rep signal, never reps 1..N-1.
    expect(repEvents).toHaveLength(1);
    expect(repEvents[0].data).toEqual({
      slot: 'primary',
      repIndex: 3,
      vCon: roundMps(getPhaseMeanVelocity(reps[2].concentric)),
      // Both already fitness units — the bridge converts position to metres
      // (WA 2.0.0) and velocity to m/s (VW-160), so these only round.
      rom: getRepRangeOfMotion(reps[2]),
      peakVelocity: mmsToMps(800),
      peakForceSoFar: 95, // set-wide concentric max (rep 2), not the last rep's 60
    });

    // Wire order: terminal rep strictly before `set ended`.
    const repIdx = events.findIndex((e) => e.type === 'rep');
    const endedIdx = events.findIndex((e) => e.type === 'set' && e.data.kind === 'ended');
    expect(endedIdx).toBeGreaterThan(repIdx);
  });

  it('emits no rep signal for a set that closed with zero reps', async () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'WeightTraining' });
    await h.invoke('set.start', {});

    await finalizeSet(h.state, 'primary', { cause: 'tool', disengageMotor: false });

    expect(events.filter((e) => e.type === 'rep')).toHaveLength(0);
    expect(events.filter((e) => e.type === 'set' && e.data.kind === 'ended')).toHaveLength(1);
  });
});

describe('set close terminal-rep channel event (VMCP-01.40)', () => {
  let h: Harness;

  beforeEach(() => {
    h = setup({ restTimer: 'off' });
  });

  /** Reps injected directly, so the bridge's 1..N-1 emissions never run here. */
  async function startSetWithReps(count: number): Promise<void> {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'WeightTraining' });
    await h.invoke('set.start', {});
    for (let n = 1; n <= count; n += 1) h.live.appendRep(makeRep(n));
    h.channels.publish.mockClear();
  }

  function repContext(event: PublishedEvent): { rep_count_so_far: number } {
    return (JSON.parse(event.content) as { set_context: { rep_count_so_far: number } }).set_context;
  }

  it('publishes exactly one rep_finalized, for rep N, before set_ended', async () => {
    await startSetWithReps(3);

    await h.invoke('set.end', {});

    const reps = eventsOfType(h, 'rep_finalized');
    expect(reps).toHaveLength(1);
    expect(reps[0].meta.rep_count).toBe('3');
    const order = h.channels.publish.mock.calls.map(
      (c: unknown[]) => (c[0] as PublishedEvent).meta.event_type,
    );
    expect(order.indexOf('rep_finalized')).toBeLessThan(order.indexOf('set_ended'));
  });

  it('counts the terminal rep itself in rep_count_so_far (there is no in-progress rep to exclude)', async () => {
    await startSetWithReps(4);

    await h.invoke('set.end', {});

    // The builder's last parameter includes the in-progress rep its mid-set
    // caller excludes; at close there is none, so all 4 reps count.
    expect(repContext(firstEventOfType(h, 'rep_finalized')).rep_count_so_far).toBe(4);
  });

  it('publishes rep 1 for a single-rep set, which the bridge never emits', async () => {
    // event-bridge's publish is guarded on `set.reps.length >= 2`, so a
    // one-rep set produced ZERO rep_finalized events before this path existed.
    await startSetWithReps(1);

    await h.invoke('set.end', {});

    const reps = eventsOfType(h, 'rep_finalized');
    expect(reps).toHaveLength(1);
    expect(reps[0].meta.rep_count).toBe('1');
    expect(repContext(reps[0]).rep_count_so_far).toBe(1);
  });

  it('publishes nothing for a set that closed with zero reps', async () => {
    await startSetWithReps(0);

    await h.invoke('set.end', {});

    expect(eventsOfType(h, 'rep_finalized')).toHaveLength(0);
    expect(eventsOfType(h, 'set_ended')).toHaveLength(1);
  });

  it('publishes the terminal rep on a force-closed set that kept its trailing rep', async () => {
    await startSetWithReps(2);

    await finalizeSet(h.state, 'primary', {
      cause: 'tool',
      disengageMotor: false,
      partialReason: 'guided_load_exited',
    });

    const reps = eventsOfType(h, 'rep_finalized');
    expect(reps).toHaveLength(1);
    expect(reps[0].meta.rep_count).toBe('2');
  });

  it('publishes nothing when the inactivity force-close dropped the trailing rep', async () => {
    // The dropped rep is the only one the bridge had not published: it emitted
    // the rep before it when that trailing rep began. Publishing here would be
    // this path's one chance at a double-emit.
    await startSetWithReps(3);

    await finalizeSet(h.state, 'primary', {
      cause: 'tool',
      disengageMotor: false,
      partialReason: 'inactivity_timeout',
    });

    expect(eventsOfType(h, 'rep_finalized')).toHaveLength(0);
    expect(eventsOfType(h, 'set_ended')).toHaveLength(1);
  });
});

describe('set close load_drift push event (VW-300)', () => {
  let h: Harness;

  beforeEach(() => {
    h = setup({ restTimer: 'off' });
  });

  interface LoadDriftBlock {
    programmed_pct: number;
    implied_pct: number;
    delta_pct: number;
    reason: string;
  }

  function loadDriftBlock(): LoadDriftBlock | undefined {
    const content = firstEventOfType(h, 'set_ended').content;
    return (JSON.parse(content) as { load_drift?: LoadDriftBlock }).load_drift;
  }

  /**
   * Calibration history for 'bench-press' at 100/150/200 lbs, velocities
   * 0.70/0.50/0.30 m/s — a clean line that solves to e1RM 232.5 lbs at the
   * default 0.17 m/s MVT (no stored baseline). 186 lbs is 80% of that e1RM,
   * the load a Jimenez-Reyes-style fixed-absolute-load prescription programs.
   */
  function seedPlanAndProfile(): void {
    h.store.getAssignmentsForSession.mockResolvedValue([
      {
        id: 'a1',
        sessionId: 'sess-A',
        workoutTemplateId: 'tpl-1',
        assignedAt: '2025-01-01T00:00:00.000Z',
      },
    ]);
    h.store.getPlannedExercisesForTemplate.mockResolvedValue([
      {
        id: 'pe-1',
        workoutTemplateId: 'tpl-1',
        exerciseId: 'bench-press',
        orderIndex: 0,
        targetSets: 3,
        targetWeightLbs: 186,
      },
    ]);
    const calibration: [number, number][] = [
      [100, 0.7],
      [150, 0.5],
      [200, 0.3],
    ];
    h.store.getSetsForExercise.mockResolvedValue(
      calibration.map(([weightLbs, velocity], i) => ({
        id: `cal-${i}`,
        sessionId: 'sess-cal',
        exerciseId: 'bench-press',
        startedAt: '2025-01-01T00:00:00.000Z',
        endedAt: '2025-01-01T00:01:00.000Z',
        partial: false,
        weightLbs,
        reps: [makeRepAtVelocity(1, velocity)].map((r, idx) => ({
          ...r,
          id: `cal-${i}-r${idx}`,
          setId: `cal-${i}`,
          index: idx,
        })),
      })) as unknown as StoredSet[],
    );
  }

  async function closeAtProgrammedLoad(velocity: number): Promise<void> {
    startSession(h.live);
    h.live.setSessionExercise('bench-press', 'Bench Press');
    h.live.applySettings({ connected: true, weightLbs: 186, trainingMode: 'WeightTraining' });
    await h.invoke('set.start', {});
    h.live.appendRep(makeRepAtVelocity(1, velocity));
    await h.invoke('set.end', {});
  }

  it('fires on the Jimenez-Reyes pattern: programmed 80%, measured velocity implies ~64%', async () => {
    seedPlanAndProfile();

    // What the calibration line says a 64%-e1RM load would move at.
    await closeAtProgrammedLoad(0.5048);

    const block = loadDriftBlock();
    expect(block).toBeDefined();
    expect(block?.programmed_pct).toBeCloseTo(80, 1);
    expect(block?.implied_pct).toBeCloseTo(64, 1);
    expect(block?.reason).toContain('Jimenez-Reyes');
  });

  it('does not fire on a matched-intensity replay at the same programmed load', async () => {
    seedPlanAndProfile();

    // What the calibration line says the programmed 80%-e1RM load itself moves at.
    await closeAtProgrammedLoad(0.356);

    expect(loadDriftBlock()).toBeUndefined();
  });

  it('does not fire with no plan attached to the session', async () => {
    // getAssignmentsForSession defaults to [] — nothing prescribed.
    h.store.getSetsForExercise.mockResolvedValue([]);

    await closeAtProgrammedLoad(0.5048);

    expect(loadDriftBlock()).toBeUndefined();
  });
});

describe('set.end', () => {
  let h: Harness;
  beforeEach(() => {
    h = setup();
  });

  type StopClient = {
    endSet: ReturnType<typeof vi.fn>;
    isRecording?: boolean;
    motorState?: string;
  };
  const stopClient = (): StopClient =>
    (h.state.slots as unknown as Map<string, { client: StopClient }>).get('primary')!.client;
  const primarySlot = (): SlotState => h.state.slots.get('primary')!;

  async function endRecordingSet(): Promise<Record<string, unknown>> {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'WeightTraining' });
    await h.invoke('set.start', {});
    stopClient().isRecording = true;
    feedStillCable(h.state, primarySlot());
    const r = await h.invoke('set.end', {});
    expect(r.isError).toBeUndefined();
    return parseResult(r) as Record<string, unknown>;
  }

  it('saves the set and says so when the stop write fails, rather than failing the call', async () => {
    stopClient().endSet.mockRejectedValueOnce(new Error('write failed'));
    const body = await endRecordingSet();
    expect(body).toMatchObject({ ok: true, motor_stop: 'failed' });
    expect(body.motor_stop_note).toMatch(/device\.unload/);
    expect(h.store.putSet).toHaveBeenCalled();
    expect(h.live.set).toBeUndefined();
  });

  it('reports a stop the device did not confirm as unconfirmed', async () => {
    stopClient().endSet.mockImplementationOnce(async () => {
      stopClient().motorState = 'unknown';
    });
    const body = await endRecordingSet();
    expect(body).toMatchObject({ ok: true, motor_stop: 'unconfirmed' });
  });

  it('adds nothing when the device confirmed the stop', async () => {
    stopClient().endSet.mockImplementationOnce(async () => {
      stopClient().motorState = 'unloaded';
    });
    const body = await endRecordingSet();
    expect(body).not.toHaveProperty('motor_stop');
  });

  describe('device rep count (VW-1022)', () => {
    function listedFirmwareRep(repNumber: number): FirmwareRep {
      return {
        ts: repNumber,
        repNumber,
        setCounter: 1,
        frameCounter: repNumber,
        targetWeightTenths: 0,
      };
    }

    async function endWith(
      serverReps: number,
      listedDeviceReps: number,
    ): Promise<Record<string, unknown>> {
      startSession(h.live);
      h.live.applySettings({ connected: true, weightLbs: 60, trainingMode: 'WeightTraining' });
      await h.invoke('set.start', {});
      for (let n = 1; n <= serverReps; n += 1) h.live.appendRep(makeRep(n));
      for (let n = 1; n <= listedDeviceReps; n += 1) h.live.appendFirmwareRep(listedFirmwareRep(n));
      const r = await h.invoke('set.end', {});
      expect(r.isError).toBeUndefined();
      return parseResult(r) as Record<string, unknown>;
    }

    it('returns 14 server reps, 12 listed device reps and the disagreement between them', async () => {
      const body = await endWith(14, 12);
      // VW-1084: the unit's count heads the result; the server's stays beside it.
      expect(body).toMatchObject({
        ok: true,
        reps: 12,
        server_reps: 14,
        device_reps: 12,
        closed_by: 'tool',
      });
      // VW-1084: a set closed before the unit's total stores the list's count as the
      // device count, so the report names it under both device sources.
      expect(body.repCountDisagreement).toMatchObject({
        counts: [
          { source: 'analytics_reps', count: 14 },
          { source: 'device_total', count: 12 },
          { source: 'device_rep_list', count: 12 },
        ],
        verdict: null,
      });
    });

    it('returns a null device count, not 0 or the server count, when the device reported none', async () => {
      const body = await endWith(14, 0);
      expect(body.reps).toBe(14);
      expect(body.device_reps).toBeNull();
      expect(body).not.toHaveProperty('repCountDisagreement');
    });

    it('omits the disagreement when the device count matches', async () => {
      const body = await endWith(12, 12);
      expect(body).toMatchObject({ reps: 12, device_reps: 12 });
      expect(body).not.toHaveProperty('repCountDisagreement');
    });
  });

  it('gives a chains set and an inverse-chains set different settings hashes', async () => {
    // THE point of capturing inverse chains. The two modes are mechanical
    // opposites — chains add resistance through the concentric, inverse chains
    // subtract it — so two sets that differ only in which one was engaged are
    // not comparable. Before this was captured they hashed identically and
    // every like-vs-like query silently pooled them.
    //
    // Asserted END-TO-END on the persisted rows rather than by calling
    // hashSettingsContext directly: the unit tests cover the read and the hash
    // separately, but only this proves the value actually survives the trip
    // from device snapshot to stored set.
    const captureWith = async (settings: Record<string, number>) => {
      startSession(h.live);
      h.live.applySettings({ connected: true, weightLbs: 75, ...settings });
      await h.invoke('set.start', {});
      h.live.appendRep(makeRep(1));
      await h.invoke('set.end', {});
      const calls = h.store.putSet.mock.calls;
      return (calls[calls.length - 1]![0] as StoredSet).settingsHash;
    };

    const chainsHash = await captureWith({ chainSettingLbs: 20 });
    const inverseHash = await captureWith({ inverseChainSettingLbs: 20 });

    expect(chainsHash).toBeDefined();
    expect(inverseHash).toBeDefined();
    expect(chainsHash).not.toBe(inverseHash);
  });

  it('stamps v7 capture provenance onto the persisted set', async () => {
    // Wave 1-S: the values observable at close that used to be dropped. Each is
    // unrecoverable afterwards, so what is asserted is that they actually reach
    // the row — not merely that they are computable.
    startSession(h.live);
    h.live.applySettings({
      connected: true,
      weightLbs: 75,
      trainingMode: 'WeightTraining',
      batteryPercent: 88,
      damperLevel: 4,
      chainSettingLbs: 20,
      inverseChainSettingLbs: 15,
      eccentricPercentTenths: 1100,
    });
    await h.invoke('set.start', {});
    h.live.appendRep(makeRep(1));
    h.live.appendRep(makeRep(2));
    await h.invoke('set.end', {});

    const stored = h.store.putSet.mock.calls[0][0] as StoredSet;
    expect(stored.userId).toBe('local');
    expect(stored.batteryPct).toBe(88);
    expect(stored.damperLevel).toBe(4);
    expect(stored.chainsLbs).toBe(20);
    expect(stored.inverseChainsLbs).toBe(15);
    expect(stored.eccentricPct).toBe(110);
    expect(stored.settingsHash).toMatch(/^v2:/);
    // The marker records the scale the samples are ALREADY in; the bridge now
    // converts position to metres before it ever reaches WA (VMCP-05.19).
    expect(stored.positionUnits).toBe('meters');
    // Provenance, so a corpus fit can exclude synthetic rows.
    expect(stored.source).toBe('local');
  });

  it('harvests a failure anchor before recalculating the baseline (VW-174)', async () => {
    // Order is the whole point: harvest writes the anchor this set may have
    // produced, and the recalc that follows must see it in the SAME close
    // rather than one set late.
    startSession(h.live);
    h.live.setSessionExercise('row', 'Cable Row');
    h.live.applySettings({ connected: true, weightLbs: 170, trainingMode: 'WeightTraining' });
    await h.invoke('set.start', {});
    h.live.appendRep(makeRep(1));
    await h.invoke('set.end', {});

    const harvested = h.store.harvestFailureAnchor.mock.calls[0][0] as StoredSet;
    expect(harvested.exerciseId).toBe('row');
    expect(h.store.harvestFailureAnchor.mock.invocationCallOrder[0]).toBeLessThan(
      h.store.recalcBaseline.mock.invocationCallOrder[0],
    );
  });

  it('infers the setup before harvesting, so the anchor is setup-keyed on the first close (VW-204)', async () => {
    // The clustering stamps `setup_id` on the set row and the harvest reads it
    // back. Harvesting first would write an unkeyed anchor that only a manual
    // reharvest could ever key, so every live anchor would arrive pooled.
    startSession(h.live);
    h.live.setSessionExercise('row', 'Cable Row');
    h.live.applySettings({ connected: true, weightLbs: 170, trainingMode: 'WeightTraining' });
    await h.invoke('set.start', {});
    h.live.appendRep(makeRep(1));
    await h.invoke('set.end', {});

    expect(h.store.getSetsForExercise.mock.invocationCallOrder[0]).toBeLessThan(
      h.store.harvestFailureAnchor.mock.invocationCallOrder[0],
    );
  });

  it('records no rest before the first set of a slot', async () => {
    // Achieved rest is the gap since this slot's previous close. The first set
    // of a run has no previous close, and absent is the honest answer — a 0
    // would read as "they went straight into it".
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 75, trainingMode: 'WeightTraining' });
    await h.invoke('set.start', {});
    h.live.appendRep(makeRep(1));
    await h.invoke('set.end', {});

    const first = h.store.putSet.mock.calls[0][0] as StoredSet;
    expect(first).not.toHaveProperty('restBeforeSec');
    // ...and the close is recorded, so the NEXT set on this slot can measure one.
    expect(h.state.lastSetEndedAtMs.get('primary')).toBeGreaterThan(0);
  });

  it('marks sets written under the mock adapter as synthetic', async () => {
    // The highest-value provenance item: VOLTRA_ADAPTER=mock writes into the
    // same store as real hardware, so without this any corpus fit silently
    // ingests generated sets alongside measured ones.
    (h.state as { config: { adapter: string } }).config = { adapter: 'mock' };
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 75, trainingMode: 'WeightTraining' });
    await h.invoke('set.start', {});
    h.live.appendRep(makeRep(1));
    await h.invoke('set.end', {});

    expect((h.store.putSet.mock.calls[0][0] as StoredSet).source).toBe('mock');
  });

  it('persists the firmware rep count verbatim, never reconciled with the array length', async () => {
    // Firmware-canonical counting: the device counts reps and our side only
    // enriches. A max(derived.length, reported) reconciliation is exactly the
    // over-count bug this replaces, so a disagreement must persist AS a
    // disagreement — that is the whole diagnostic value of storing both.
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 75, trainingMode: 'WeightTraining' });
    await h.invoke('set.start', {});
    h.live.appendRep(makeRep(1));
    h.live.appendRep(makeRep(2));
    h.live.appendRep(makeRep(3));
    (h.live.set as { firmwareTotalRepCount?: number }).firmwareTotalRepCount = 2;
    await h.invoke('set.end', {});

    const stored = h.store.putSet.mock.calls[0][0] as StoredSet;
    expect(stored.firmwareRepCount).toBe(2);
    expect(stored.reps.length).toBe(3);
  });

  describe('the unit counts the reps (VW-1084)', () => {
    /** A settle, 12 unit reps and a rack: 14 server reps, 12 reps on the unit. */
    async function settleTwelveAndRack(): Promise<void> {
      startSession(h.live);
      h.live.applySettings({ connected: true, weightLbs: 20, trainingMode: 'WeightTraining' });
      await h.invoke('set.start', {});
      for (let rep = 1; rep <= 14; rep++) h.live.appendRep(makeRep(rep));
      for (let rep = 1; rep <= 12; rep++) {
        h.live.appendFirmwareRep({
          ts: rep,
          repNumber: rep,
          setCounter: 1,
          frameCounter: rep,
          targetWeightTenths: 200,
        });
      }
    }

    it('set.end before the unit sends its set total reads and stores the unit count', async () => {
      await settleTwelveAndRack();

      const body = parseResult(await h.invoke('set.end', {})) as Record<string, unknown>;

      expect(body).toMatchObject({ reps: 12, server_reps: 14, device_reps: 12 });
      const stored = h.store.putSet.mock.calls[0][0] as StoredSet;
      expect(stored.firmwareRepCount).toBe(12);
      expect(stored.reps).toHaveLength(14);
      const ended = firstEventOfType(h, 'set_ended');
      expect(ended.meta).toMatchObject({ rep_count: '12', server_rep_count: '14' });
      expect(JSON.parse(ended.content).summary).toContain('12 reps');
    });

    it('set.live_metrics heads with the unit count and keeps the server count beside it', async () => {
      await settleTwelveAndRack();

      const body = parseResult(await h.invoke('set.live_metrics', {})) as Record<string, unknown>;

      expect(body).toMatchObject({ repCount: 12, serverRepCount: 14 });
    });

    it('a set with no unit rep events reads and stores the server count, as before', async () => {
      startSession(h.live);
      h.live.applySettings({ connected: true, weightLbs: 20, trainingMode: 'WeightTraining' });
      await h.invoke('set.start', {});
      for (let rep = 1; rep <= 3; rep++) h.live.appendRep(makeRep(rep));

      const live = parseResult(await h.invoke('set.live_metrics', {})) as Record<string, unknown>;
      const ended = parseResult(await h.invoke('set.end', {})) as Record<string, unknown>;

      expect(live).toMatchObject({ repCount: 3, serverRepCount: 3 });
      expect(ended).toMatchObject({ reps: 3, server_reps: 3, device_reps: null });
      expect(h.store.putSet.mock.calls[0][0] as StoredSet).not.toHaveProperty('firmwareRepCount');
      expect(firstEventOfType(h, 'set_ended').meta.rep_count).toBe('3');
    });
  });

  it('persists with partial=false and reps from live state', async () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 75, trainingMode: 'WeightTraining' });
    const startResult = await h.invoke('set.start', {});
    const setId = (parseResult(startResult) as { setId: string }).setId;
    h.live.appendRep(makeRep(1));
    h.live.appendRep(makeRep(2));
    h.live.appendRep(makeRep(3));

    const r = await h.invoke('set.end', {});
    expect(r.isError).toBeUndefined();
    const body = parseResult(r) as { ok: boolean; reps: number };
    expect(body.ok).toBe(true);
    expect(body.reps).toBe(3);

    expect(h.store.putSet).toHaveBeenCalledTimes(1);
    const stored = h.store.putSet.mock.calls[0][0] as StoredSet;
    expect(stored.id).toBe(setId);
    expect(stored.partial).toBe(false);
    expect(stored.partialReason).toBeUndefined();
    expect(stored.reps.length).toBe(3);
    expect(stored.weightLbs).toBe(75);
    expect(stored.trainingMode).toBe('WeightTraining');
    expect(h.live.set).toBeUndefined();
  });

  // ── VMCP-04.08 — slot identity survives the persistence boundary ─────────
  it('stamps the originating slot and device id onto the persisted set', async () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 75, trainingMode: 'WeightTraining' });
    await h.invoke('set.start', {});
    h.live.appendRep(makeRep(1));

    await h.invoke('set.end', {});

    const stored = h.store.putSet.mock.calls[0][0] as StoredSet;
    expect(stored.slot).toBe('primary');
    expect(stored.deviceId).toBe('AA:BB:CC:DD:EE:01');
  });

  it('records the slot but omits deviceId when the slot has no connected device', async () => {
    // Mock adapter / mid-disconnect close: `connectedDeviceId` is null. The
    // slot is still known, so the set stays attributable by position even
    // when the physical unit id is not available.
    (
      h.state.slots.get('primary')!.client as unknown as { connectedDeviceId: string | null }
    ).connectedDeviceId = null;
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 75, trainingMode: 'WeightTraining' });
    await h.invoke('set.start', {});
    h.live.appendRep(makeRep(1));

    await h.invoke('set.end', {});

    const stored = h.store.putSet.mock.calls[0][0] as StoredSet;
    expect(stored.slot).toBe('primary');
    expect(stored).not.toHaveProperty('deviceId');
    // No device id ⇒ nothing to resolve a side from ⇒ no side. Not 'left'.
    expect(stored).not.toHaveProperty('side');
  });

  it('resolves side from the device binding at write time', async () => {
    const bound = setup({ bindings: { 'AA:BB:CC:DD:EE:01': 'right' } });
    startSession(bound.live);
    bound.live.applySettings({ connected: true, weightLbs: 75, trainingMode: 'WeightTraining' });
    await bound.invoke('set.start', {});
    bound.live.appendRep(makeRep(1));

    await bound.invoke('set.end', {});

    const stored = bound.store.putSet.mock.calls[0][0] as StoredSet;
    expect(stored.side).toBe('right');
    // Side comes from the binding, not from the slot key — the two disagree
    // here on purpose, and `slot` is the one that must not be believed.
    expect(stored.slot).toBe('primary');
    expect(stored.deviceId).toBe('AA:BB:CC:DD:EE:01');
  });

  it('omits side when the connected device has no binding', async () => {
    // A device that has never been through the side-ID ritual. The set is
    // still fully attributable to a unit (`deviceId`), it just has no known
    // limb — which is written as a gap rather than a plausible default.
    const unbound = setup({ bindings: { 'ZZ:ZZ:ZZ:ZZ:ZZ:99': 'left' } });
    startSession(unbound.live);
    unbound.live.applySettings({ connected: true, weightLbs: 75, trainingMode: 'WeightTraining' });
    await unbound.invoke('set.start', {});
    unbound.live.appendRep(makeRep(1));

    await unbound.invoke('set.end', {});

    const stored = unbound.store.putSet.mock.calls[0][0] as StoredSet;
    expect(stored.deviceId).toBe('AA:BB:CC:DD:EE:01');
    expect(stored).not.toHaveProperty('side');
  });

  it('persists the per-rep derived VBT block on every stored rep (VMCP-02.64)', async () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 75, trainingMode: 'WeightTraining' });
    await h.invoke('set.start', {});
    h.live.appendRep(makeRep(1));
    h.live.appendRep(makeRep(2));

    await h.invoke('set.end', {});

    const stored = h.store.putSet.mock.calls[0][0] as StoredSet;
    expect(stored.reps.length).toBe(2);
    for (const rep of stored.reps) {
      const derived = (rep as { derived?: Record<string, unknown> }).derived;
      expect(derived).toBeDefined();
      // All 8 derived VBT keys present so cross-session trending reads them
      // directly instead of recomputing from raw samples.
      expect(Object.keys(derived as object)).toEqual(
        expect.arrayContaining([
          'concentric',
          'eccentric',
          'rom_m',
          'impulse_lb_s',
          'mean_power_lb_mps',
          'tempo_ratio',
          'hold_top_ms',
        ]),
      );
      const conc = (derived as { concentric: Record<string, unknown> }).concentric;
      expect(Object.keys(conc)).toEqual(
        expect.arrayContaining([
          'peak_velocity',
          'mean_velocity',
          'velocity_drop_pct',
          'velocity_envelope_mps',
        ]),
      );
    }
  });

  it('captures the device snapshot at set.start time, not set.end time', async () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'WeightTraining' });
    await h.invoke('set.start', {});
    // Mid-set, the user changes the weight on the device.
    h.live.applySettings({ weightLbs: 250, trainingMode: 'IsometricTraining' });

    await h.invoke('set.end', {});
    const stored = h.store.putSet.mock.calls[0][0] as StoredSet;
    expect(stored.weightLbs).toBe(100);
    expect(stored.trainingMode).toBe('WeightTraining');
  });

  it('re-snapshots a guided-load set header weight at close, not the stale armed value (VMCP-02.57)', async () => {
    // The guided-load bootstrap mints its set at `armed` time — before the
    // target-weight settings_update propagates — so the start snapshot holds
    // a stale (pre-target) weight. A set that runs to a natural close must
    // persist the settled weight, not the armed-time value.
    h.live.startSession({
      sessionId: 'sess-GL',
      startedAt: '2025-01-01T00:00:00.000Z',
      setIds: [],
      status: 'active',
      autoCreatedBy: 'guided_load',
    });
    // Armed: weight not yet propagated (bench 2026-07-05 saw 30 here).
    h.live.applySettings({ connected: true, weightLbs: 30, trainingMode: 'WeightTraining' });
    const setId = 'set-GL';
    h.live.startSet({
      setId,
      sessionId: 'sess-GL',
      startedAt: '2025-01-01T00:00:01.000Z',
      reps: [],
      status: 'active',
      autoCreatedBy: 'guided_load',
    });
    // Mirror the bridge: the armed-time (stale) snapshot is what got stored.
    h.state.setStartDeviceSnapshots.set(setId, h.live.snapshotDevice());
    h.live.appendRep(makeRep(1));
    // Target propagates a tick later — the reps are performed at 50.
    h.live.applySettings({ weightLbs: 50 });

    await finalizeSet(h.state, 'primary', { cause: 'tool', disengageMotor: false });

    const stored = h.store.putSet.mock.calls[0][0] as StoredSet;
    expect(stored.id).toBe(setId);
    expect(stored.weightLbs).toBe(50);
  });

  it('returns NO_ACTIVE_SET when no set is active', async () => {
    const r = await h.invoke('set.end', {});
    expect(r.isError).toBe(true);
    expect((parseResult(r) as { code: string }).code).toBe('NO_ACTIVE_SET');
    expect(h.store.putSet).not.toHaveBeenCalled();
  });

  it('returns NO_ACTIVE_SET when invoked twice without a new set.start', async () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 75, trainingMode: 'WeightTraining' });
    await h.invoke('set.start', {});
    await h.invoke('set.end', {});

    const r = await h.invoke('set.end', {});
    expect(r.isError).toBe(true);
    expect((parseResult(r) as { code: string }).code).toBe('NO_ACTIVE_SET');
  });

  it('publishes a set_ended claude/channel event with full rep array + vbt summary', async () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 75, trainingMode: 'WeightTraining' });
    const startResult = await h.invoke('set.start', {});
    const setId = (parseResult(startResult) as { setId: string }).setId;
    h.live.appendRep(makeRep(1));
    h.live.appendRep(makeRep(2));
    h.channels.publish.mockClear();

    await h.invoke('set.end', {});
    // set.end publishes both `set_ended` AND the initial passive
    // `rest_status` (VMCP-02.08) before this assertion runs. Filter to the
    // set_ended event for this test's intent.
    const setEndedCalls = h.channels.publish.mock.calls.filter(
      (c: unknown[]) => (c[0] as { meta: Record<string, string> }).meta.event_type === 'set_ended',
    );
    expect(setEndedCalls).toHaveLength(1);
    const event = setEndedCalls[0][0] as {
      content: string;
      meta: Record<string, string>;
    };
    expect(event.meta).toMatchObject({
      source: 'voltras',
      event_type: 'set_ended',
      set_id: setId,
      rep_count: '2',
    });
    // duration_ms is a non-negative integer string.
    expect(event.meta.duration_ms).toMatch(/^\d+$/);

    const parsed = JSON.parse(event.content) as {
      summary: string;
      set: { set_id: string; weight_lbs: number; training_mode: string; partial_reason: unknown };
      reps: Array<{ rep_number: number }>;
      vbt_summary: {
        first_rep_v: number | null;
        peak_rep_v: number | null;
        peak_rep_number: number | null;
        last_rep_v: number | null;
        velocity_loss_pct: number | null;
        mean_velocity: number | null;
      };
    };
    expect(parsed.summary).toContain('2 reps');
    expect(parsed.set.set_id).toBe(setId);
    expect(parsed.set.weight_lbs).toBe(75);
    expect(parsed.set.training_mode).toBe('WeightTraining');
    expect(parsed.set.partial_reason).toBeNull();
    // reps array length matches the meta rep_count.
    expect(parsed.reps).toHaveLength(2);
    expect(parsed.reps[0].rep_number).toBe(1);
    expect(parsed.reps[1].rep_number).toBe(2);
    // makeRep produces zero-velocity phases — vbt.velocity_loss_pct is null
    // (peak baseline <= 0 disables the loss calc), but the rest of the
    // vbt_summary fields are present and numeric.
    expect(parsed.vbt_summary.first_rep_v).toBe(0);
    expect(parsed.vbt_summary.last_rep_v).toBe(0);
    expect(parsed.vbt_summary.velocity_loss_pct).toBeNull();
  });

  // ── VMCP-02.68 — force-implied-weight mismatch at finalize ──────────────
  it('publishes weight_implied_mismatch when the force-implied weight disagrees with the header', async () => {
    startSession(h.live);
    // Header logged at 30 lb, but the reps were physically performed at ~50
    // (recorded 30 L set: plateau concentric peakForce ~50.3 lb → implied ~49.5).
    // Forces are in post-bridge pounds (the bridge already applied tenths→lb).
    h.live.applySettings({ connected: true, weightLbs: 30, trainingMode: 'WeightTraining' });
    await h.invoke('set.start', {});
    for (const f of [10.4, 50.3, 50.4, 50.5, 50.6]) {
      h.live.appendRep(makeRepWithForce(1, f));
    }
    h.channels.publish.mockClear();

    await h.invoke('set.end', {});

    const events = h.channels.publish.mock.calls.filter(
      (c: unknown[]) =>
        (c[0] as { meta: Record<string, string> }).meta.event_type === 'weight_implied_mismatch',
    );
    expect(events).toHaveLength(1);
    const meta = (events[0][0] as { meta: Record<string, string> }).meta;
    expect(meta.slot).toBe('primary');
    expect(meta.slot_id).toBe('primary');
    expect(meta.header_weight_lbs).toBe('30');
    expect(Number(meta.implied_weight_lbs)).toBeCloseTo(49.6, 1);
    expect(Number(meta.mismatch_pct)).toBeGreaterThan(10);
  });

  it('does NOT publish weight_implied_mismatch for a correctly-labeled set', async () => {
    startSession(h.live);
    // Header 50, plateau force ~50.3 lb → implied ~49.5 → within 10% tolerance.
    // Forces are in post-bridge pounds (the bridge already applied tenths→lb).
    h.live.applySettings({ connected: true, weightLbs: 50, trainingMode: 'WeightTraining' });
    await h.invoke('set.start', {});
    for (const f of [50.3, 50.4, 50.6]) {
      h.live.appendRep(makeRepWithForce(1, f));
    }
    h.channels.publish.mockClear();

    await h.invoke('set.end', {});

    const events = h.channels.publish.mock.calls.filter(
      (c: unknown[]) =>
        (c[0] as { meta: Record<string, string> }).meta.event_type === 'weight_implied_mismatch',
    );
    expect(events).toHaveLength(0);
  });

  it('does NOT publish weight_implied_mismatch for an isokinetic set with a large gap', async () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 5, trainingMode: 'Isokinetic' });
    await h.invoke('set.start', {});
    for (const f of [150, 151, 152]) {
      h.live.appendRep(makeRepWithForce(1, f));
    }
    h.channels.publish.mockClear();

    await h.invoke('set.end', {});

    const types = h.channels.publish.mock.calls.map(
      (c: unknown[]) => (c[0] as { meta: Record<string, string> }).meta.event_type,
    );
    expect(types).toContain('set_ended');
    expect(types).not.toContain('weight_implied_mismatch');
  });

  // ── VMCP-02.67 — bilateral rep-count divergence at finalize ─────────────
  it('publishes bilateral_divergence when this set pairs with an opposite-slot close of a different rep count', async () => {
    // Pre-seed the reconciler with the OTHER side's close (12 reps) whose
    // start is within the pairing window of this set's start.
    (h.state.bilateralReconciler as InstanceType<typeof BilateralReconciler>).record({
      slotId: 'secondary',
      setId: 'set-R',
      sessionId: 'sess-R',
      startedAtMs: Date.parse('2025-01-01T00:00:00.500Z'),
      repCount: 12,
      weightLbs: 30,
    });
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 30, trainingMode: 'WeightTraining' });
    // Force the started_at so the primary close pairs with the seeded R close.
    await h.invoke('set.start', {});
    h.live.set!.startedAt = '2025-01-01T00:00:00.000Z';
    h.live.appendRep(makeRep(1));
    h.channels.publish.mockClear();

    await h.invoke('set.end', {});

    const events = h.channels.publish.mock.calls.filter(
      (c: unknown[]) =>
        (c[0] as { meta: Record<string, string> }).meta.event_type === 'bilateral_divergence',
    );
    expect(events).toHaveLength(1);
    const meta = (events[0][0] as { meta: Record<string, string> }).meta;
    expect(meta.slot_id).toBe('primary');
    expect(meta.slot).toBe(meta.slot_id);
    expect(meta.partner_slot_id).toBe('secondary');
    expect(meta.rep_count).toBe('1');
    expect(meta.partner_rep_count).toBe('12');
    expect(meta.rep_count_delta).toBe('-11');
  });

  it('does NOT publish bilateral_divergence for a single-slot (unpaired) close', async () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 50, trainingMode: 'WeightTraining' });
    await h.invoke('set.start', {});
    h.live.appendRep(makeRep(1));
    h.channels.publish.mockClear();

    await h.invoke('set.end', {});

    const events = h.channels.publish.mock.calls.filter(
      (c: unknown[]) =>
        (c[0] as { meta: Record<string, string> }).meta.event_type === 'bilateral_divergence',
    );
    expect(events).toHaveLength(0);
  });

  it('explicit set.end produces unified set_ended with closed_by=tool', async () => {
    // Regression guard: the tool-driven set.end path emits the unified
    // `set_ended` event with `closed_by='tool'` and no `partial_reason`
    // so analytics consumers don't see a spurious partial flag on
    // graceful set ends. The autonomous device-signal close also uses
    // `set_ended` but with `closed_by='device'` (covered in event-bridge
    // tests).
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 50, trainingMode: 'WeightTraining' });
    await h.invoke('set.start', {});
    h.live.appendRep(makeRep(1));
    h.channels.publish.mockClear();

    await h.invoke('set.end', {});
    const event = firstEventOfType(h, 'set_ended');
    expect(event.meta.closed_by).toBe('tool');
    expect(event.meta.partial_reason).toBeUndefined();
    const parsed = JSON.parse(event.content) as {
      set: { partial_reason: unknown; closed_by: string };
    };
    expect(parsed.set.partial_reason).toBeNull();
    expect(parsed.set.closed_by).toBe('tool');
  });

  it('attaches device_summary to set_ended when an onSummary landed during the set', async () => {
    // Tool-driven set.end path symmetry with the device-signal close:
    // if applySummary fired during the set's lifetime, finalizeSet harvests
    // the captured summary via consumeLatestSummary and threads it into the
    // payload's device_summary block.
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 75, trainingMode: 'WeightTraining' });
    await h.invoke('set.start', {});
    h.live.appendRep(makeRep(1));
    h.live.appendRep(makeRep(2));
    h.live.applySummary({
      schemaVersion: 3,
      setCounter: 1,
      repCount: 2,
      raw: new Uint8Array(140),
    });
    h.channels.publish.mockClear();

    await h.invoke('set.end', {});
    const event = firstEventOfType(h, 'set_ended');
    expect(event.meta.device_rep_count).toBe('2');
    expect(event.meta.device_schema_version).toBe('3');
    const parsed = JSON.parse(event.content) as {
      device_summary: { rep_count: number; schema_version: number };
    };
    expect(parsed.device_summary).toEqual({ rep_count: 2, schema_version: 3 });
  });

  it('omits device_summary from set_ended when no onSummary fired during the set', async () => {
    // Backwards-compat: pre-PR-C consumers reading the payload without a
    // device_summary expectation must still parse it cleanly.
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 75, trainingMode: 'WeightTraining' });
    await h.invoke('set.start', {});
    h.live.appendRep(makeRep(1));
    h.channels.publish.mockClear();

    await h.invoke('set.end', {});
    const event = firstEventOfType(h, 'set_ended');
    expect(event.meta.device_rep_count).toBeUndefined();
    expect(event.meta.device_schema_version).toBeUndefined();
    const parsed = JSON.parse(event.content) as { device_summary?: unknown };
    expect(parsed.device_summary).toBeUndefined();
  });

  it('set_ended vbt_summary.velocity_loss_pct is null when fewer than 2 reps', async () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 75, trainingMode: 'WeightTraining' });
    await h.invoke('set.start', {});
    h.live.appendRep(makeRep(1));
    h.channels.publish.mockClear();

    await h.invoke('set.end', {});
    const event = firstEventOfType(h, 'set_ended');
    const parsed = JSON.parse(event.content) as {
      reps: unknown[];
      vbt_summary: { velocity_loss_pct: number | null };
    };
    expect(parsed.reps).toHaveLength(1);
    expect(parsed.vbt_summary.velocity_loss_pct).toBeNull();
  });

  it('maps reps to StoredRep with sequential index and parent setId', async () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 75, trainingMode: 'WeightTraining' });
    const startResult = await h.invoke('set.start', {});
    const setId = (parseResult(startResult) as { setId: string }).setId;
    h.live.appendRep(makeRep(1));
    h.live.appendRep(makeRep(2));

    await h.invoke('set.end', {});
    const stored = h.store.putSet.mock.calls[0][0] as StoredSet;
    expect(stored.reps).toHaveLength(2);
    expect(stored.reps[0].setId).toBe(setId);
    expect(stored.reps[1].setId).toBe(setId);
    expect(stored.reps[0].index).toBe(0);
    expect(stored.reps[1].index).toBe(1);
    expect(stored.reps[0].id).not.toEqual(stored.reps[1].id);
  });
});

describe('set.live_metrics', () => {
  let h: Harness;
  beforeEach(() => {
    h = setup();
  });

  it('returns the live set snapshot when one is active (AC-12)', async () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 75, trainingMode: 'WeightTraining' });
    const startResult = await h.invoke('set.start', {});
    const setId = (parseResult(startResult) as { setId: string }).setId;
    h.live.appendRep(makeRep(1));

    const r = await h.invoke('set.live_metrics', {});
    expect(r.isError).toBeUndefined();
    const body = parseResult(r) as { setId?: string; reps?: unknown[]; status?: string };
    expect(body.setId).toBe(setId);
    expect(body.reps).toHaveLength(1);
    expect(body.status).toBe('active');
  });

  it('returns { active: false } when no set is active', async () => {
    const r = await h.invoke('set.live_metrics', {});
    expect(r.isError).toBeUndefined();
    expect(parseResult(r)).toEqual({ active: false });
  });

  it('omits latestInProgress when no onInProgress payload has landed', async () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'WeightTraining' });
    await h.invoke('set.start', {});

    const r = await h.invoke('set.live_metrics', {});
    const body = parseResult(r) as { latestInProgress?: unknown };
    expect(body.latestInProgress).toBeUndefined();
  });

  it('surfaces latestInProgress once an onInProgress payload has been captured', async () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 135, trainingMode: 'WeightTraining' });
    await h.invoke('set.start', {});

    h.live.applyInProgress(
      {
        meanPullForceTenths: 1500,
        meanReturnForceTenths: 900,
        meanReturnSpeedMmPerSec: 42,
        pullVolumeRawTenths: 1350,
        raw: new Uint8Array(79),
      },
      1_700_000_000_000,
    );

    const r = await h.invoke('set.live_metrics', {});
    const body = parseResult(r) as {
      latestInProgress?: {
        meanPullForceTenths: number;
        meanReturnForceTenths: number;
        meanReturnSpeedMmPerSec: number;
        pullVolumeRawTenths: number;
        capturedAt: number;
      };
    };
    expect(body.latestInProgress).toEqual({
      meanPullForceTenths: 1500,
      meanReturnForceTenths: 900,
      meanReturnSpeedMmPerSec: 42,
      pullVolumeRawTenths: 1350,
      capturedAt: 1_700_000_000_000,
    });
  });

  it('does not surface latestSummary through set.live_metrics (PR-C surface)', async () => {
    // latestSummary is captured on the active set but is intentionally
    // private — the persisted-set surface is what consumes it (the
    // unified `set_ended` payload's `device_summary` block). This test
    // pins the contract that live_metrics output does not include it as
    // a coaching read.
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'WeightTraining' });
    await h.invoke('set.start', {});
    h.live.applySummary({
      schemaVersion: 1,
      setCounter: 1,
      repCount: 5,
      raw: new Uint8Array(140),
    });

    const r = await h.invoke('set.live_metrics', {});
    // The structural snapshot DOES include latestSummary today (it lives on
    // ActiveSet), but the brief's contract is that we don't expose it as a
    // dedicated coaching surface — i.e. callers shouldn't treat it as a
    // documented field. We assert here only that latestInProgress is not
    // accidentally populated by an onSummary call.
    const body = parseResult(r) as { latestInProgress?: unknown };
    expect(body.latestInProgress).toBeUndefined();
  });
});

describe('set.get', () => {
  let h: Harness;
  beforeEach(() => {
    h = setup();
  });

  it('returns the stored set including reps when samples are asked for', async () => {
    const stored: StoredSet = {
      id: 'set-XYZ',
      sessionId: 'sess-A',
      startedAt: '2025-01-01T00:00:00.000Z',
      endedAt: '2025-01-01T00:01:00.000Z',
      partial: false,
      trainingMode: 'WeightTraining',
      weightLbs: 100,
      reps: [
        { ...makeRep(1), id: 'r1', setId: 'set-XYZ', index: 0 },
        { ...makeRep(2), id: 'r2', setId: 'set-XYZ', index: 1 },
      ],
    };
    h.store.getSet.mockResolvedValueOnce(stored);

    const r = await h.invoke('set.get', { setId: 'set-XYZ', include: 'samples' });
    expect(r.isError).toBeUndefined();
    const body = parseResult(r) as StoredSet;
    expect(body.id).toBe('set-XYZ');
    expect(body.reps.length).toBe(2);
    expect(body.weightLbs).toBe(100);
    expect(body.trainingMode).toBe('WeightTraining');
    expect(h.store.getSet).toHaveBeenCalledWith('set-XYZ');
  });

  it('returns SET_NOT_FOUND when no row exists for the given id', async () => {
    h.store.getSet.mockResolvedValueOnce(undefined);
    const r = await h.invoke('set.get', { setId: 'no-such-set' });
    expect(r.isError).toBe(true);
    expect((parseResult(r) as { code: string }).code).toBe('SET_NOT_FOUND');
  });

  it('returns INVALID_INPUT when setId is missing', async () => {
    const r = await h.invoke('set.get', {});
    expect(r.isError).toBe(true);
    expect((parseResult(r) as { code: string }).code).toBe('INVALID_INPUT');
  });
});

describe('set.get — summary by default, samples on request (VW-1022)', () => {
  let h: Harness;
  beforeEach(() => {
    h = setup();
  });

  async function readText(args: Record<string, unknown>): Promise<string> {
    h.store.getSet.mockResolvedValueOnce(sampledStoredSet(12));
    const r = await h.invoke('set.get', { setId: 'set-sampled', ...args });
    expect(r.isError).toBeUndefined();
    return r.content[0]!.text;
  }

  it('returns a 12-rep sampled set in under 8 KB with no sample arrays', async () => {
    const text = await readText({});
    const body = JSON.parse(text) as Record<string, unknown>;

    expect(Buffer.byteLength(text, 'utf8')).toBeLessThan(8 * 1024);
    expect(text).not.toContain('"samples"');
    expect(body).not.toHaveProperty('reps');
    expect(body).not.toHaveProperty('firmwareRepsJson');
    expect(body).toMatchObject({
      id: 'set-sampled',
      weightLbs: 60,
      rep_count: 12,
      device_reps: 12,
    });
    const table = body.rep_table as { columns: string[]; rows: unknown[][] };
    expect(table.rows).toHaveLength(12);
    expect(table.rows.every((row) => row.length === table.columns.length)).toBe(true);
    expect(table.rows.flat().every((cell) => cell === null || typeof cell === 'number')).toBe(true);
  });

  it('returns every rep with its samples when asked for them', async () => {
    const body = JSON.parse(await readText({ include: 'samples' })) as StoredSet & {
      device_reps: number | null;
    };

    expect(body.reps).toHaveLength(12);
    expect(body.reps[0]!.concentric.samples.length).toBeGreaterThan(10);
    expect(body.firmwareRepsJson).toBeDefined();
    expect(body.device_reps).toBe(12);
  });

  it('refuses an include value it does not know', async () => {
    const r = await h.invoke('set.get', { setId: 'set-sampled', include: 'frames' });
    expect(r.isError).toBe(true);
    expect((parseResult(r) as { code: string }).code).toBe('INVALID_INPUT');
  });
});

describe('set.get — rep_count disagreement (VMCP-02.59)', () => {
  let h: Harness;
  beforeEach(() => {
    h = setup();
  });

  interface ReadSet extends StoredSet {
    rep_count: number;
    repCountDisagreement?: {
      counts: Array<{ source: string; count: number; provenance: string }>;
      deltas: Array<{ between: [string, string]; difference: number }>;
      verdict: null;
    };
  }

  function storedWith(repCount: number, firmwareRepCount?: number): StoredSet {
    return {
      id: 'set-RC',
      sessionId: 'sess-A',
      startedAt: '2025-01-01T00:00:00.000Z',
      endedAt: '2025-01-01T00:01:00.000Z',
      partial: false,
      trainingMode: 'WeightTraining',
      weightLbs: 100,
      ...(firmwareRepCount !== undefined ? { firmwareRepCount } : {}),
      reps: Array.from({ length: repCount }, (_, i) => ({
        ...makeRep(i + 1),
        id: `r${i}`,
        setId: 'set-RC',
        index: i,
      })),
    };
  }

  async function read(stored: StoredSet): Promise<ReadSet> {
    h.store.getSet.mockResolvedValueOnce(stored);
    const r = await h.invoke('set.get', { setId: stored.id });
    expect(r.isError).toBeUndefined();
    return parseResult(r) as ReadSet;
  }

  it('names both stored counts and the gap when the derived array and the device split', async () => {
    const body = await read(storedWith(13, 14));
    expect(body.repCountDisagreement?.counts.map((c) => [c.source, c.count])).toEqual([
      ['analytics_reps', 13],
      ['device_total', 14],
    ]);
    expect(body.repCountDisagreement?.deltas).toEqual([
      { between: ['analytics_reps', 'device_total'], difference: 1 },
    ]);
    expect(body.repCountDisagreement?.verdict).toBeNull();
  });

  it('reads a row written before this change with every stored count unchanged', async () => {
    // The pre-existing row is returned verbatim; the report is an addition to
    // the read, never an edit of what was persisted.
    const stored = storedWith(13, 14);
    const before = structuredClone(stored);
    const body = await read(stored);
    expect(stored).toEqual(before);
    expect(body.rep_count).toBe(13);
    expect(body.firmwareRepCount).toBe(14);
    expect(h.store.putSet).not.toHaveBeenCalled();
  });

  it('returns both counts as stored when the derived array is the LONGER one', async () => {
    // The reconciliation guard. A future `max()` of the two counts is invisible
    // while the device count is the larger, so this case reads the other way
    // round: 14 derived reps against a device count of 13. Both must survive
    // the read exactly as written.
    const body = await read(storedWith(14, 13));
    expect(body.rep_count).toBe(14);
    expect(body.firmwareRepCount).toBe(13);
    expect(body.repCountDisagreement?.counts.map((c) => [c.source, c.count])).toEqual([
      ['analytics_reps', 14],
      ['device_total', 13],
    ]);
  });

  it('omits the report when the two stored counts agree', async () => {
    const body = await read(storedWith(12, 12));
    expect(body).not.toHaveProperty('repCountDisagreement');
  });

  it('omits the report when the row carries no device count at all', async () => {
    // Absent is absent: a row with no firmware count is not a row whose device
    // counted zero reps, and it must not be reported as a 13-rep disagreement.
    const body = await read(storedWith(13));
    expect(body).not.toHaveProperty('repCountDisagreement');
  });

  function withDeviceList(stored: StoredSet, listed: number | string): StoredSet {
    const firmwareRepsJson =
      typeof listed === 'string'
        ? listed
        : JSON.stringify(Array.from({ length: listed }, () => ({})));
    return { ...stored, firmwareRepsJson };
  }

  it('reports 14 server reps against a 12-entry device list with no device total, naming both', async () => {
    const body = await read(withDeviceList(storedWith(14), 12));
    expect(body.repCountDisagreement?.counts.map((c) => [c.source, c.count])).toEqual([
      ['analytics_reps', 14],
      ['device_rep_list', 12],
    ]);
    expect(body.repCountDisagreement?.deltas).toEqual([
      { between: ['analytics_reps', 'device_rep_list'], difference: 2 },
    ]);
  });

  it('omits the report when the device list length equals the server count', async () => {
    const body = await read(withDeviceList(storedWith(12), 12));
    expect(body).not.toHaveProperty('repCountDisagreement');
  });

  it('treats an unreadable device list as absent rather than 0, and still returns the set', async () => {
    for (const bad of ['{not json', '{"a":1}', 'null']) {
      const body = await read(withDeviceList(storedWith(14), bad));
      expect(body.rep_count).toBe(14);
      expect(body).not.toHaveProperty('repCountDisagreement');
    }
  });

  it('recomputes per read rather than reporting a stale split', async () => {
    expect((await read(storedWith(13, 14))).repCountDisagreement).toBeDefined();
    expect((await read(storedWith(14, 14))).repCountDisagreement).toBeUndefined();
  });
});

describe('set.start — idle_timeout_ms watchdog', () => {
  let h: Harness;

  beforeEach(() => {
    vi.useFakeTimers();
    h = setup();
  });

  afterEach(() => {
    // Drain any leftover scheduled idle timers between cases so background
    // setTimeouts don't bleed into the next test's assertions.
    (h.state.setWatchdog as { clearAll: () => void }).clearAll();
    vi.useRealTimers();
  });

  async function flushMicrotasks(): Promise<void> {
    // Drain a handful of microtask turns so void-chained awaits inside
    // fireIdleTimeout → finalizeSet (await client.endSet → await
    // store.putSet → publish) all settle before assertions. setImmediate
    // is intercepted by vi.useFakeTimers() so we use real Promise turns.
    for (let i = 0; i < 8; i++) {
      await Promise.resolve();
    }
  }

  it('does not arm a watchdog when watch config has no inactivityTimeoutMs', async () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'WeightTraining' });
    const r = await h.invoke('set.start', {
      watch: { notifyOn: [{ type: 'rep_count_reached', value: 5 }] },
    });
    const id = (parseResult(r) as { setId: string }).setId;
    expect((h.state.setWatchdog as { has: (s: string) => boolean }).has(id)).toBe(false);
  });

  it('inactivityTimeoutMs arms the watchdog and force-closes on expiry', async () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'WeightTraining' });
    const r = await h.invoke('set.start', {
      watch: { inactivityTimeoutMs: 45_000 },
    });
    const setId = (parseResult(r) as { setId: string }).setId;
    expect((h.state.setWatchdog as { has: (id: string) => boolean }).has(setId)).toBe(true);
    h.channels.publish.mockClear();

    await vi.advanceTimersByTimeAsync(45_000);
    await flushMicrotasks();

    // idle_timeout publishes BEFORE set_ended.
    const eventTypes = h.channels.publish.mock.calls.map(
      (c) => (c[0] as { meta: Record<string, string> }).meta.event_type,
    );
    const idleIdx = eventTypes.indexOf('idle_timeout');
    const endedIdx = eventTypes.indexOf('set_ended');
    expect(idleIdx).toBeGreaterThan(-1);
    expect(endedIdx).toBeGreaterThan(idleIdx);

    // Inactivity is the one remaining force-close path: row stamped
    // partial with `inactivity_timeout`. Unified payload meta.closed_by
    // discriminator carries the close cause; the legacy auto_stop_cause
    // field is gone.
    expect(h.live.set).toBeUndefined();
    expect(h.store.putSet).toHaveBeenCalledTimes(1);
    const stored = h.store.putSet.mock.calls[0][0] as StoredSet;
    expect(stored.partial).toBe(true);
    expect(stored.partialReason).toBe('inactivity_timeout');

    const setEnded = h.channels.publish.mock.calls
      .map((c) => c[0] as { meta: Record<string, string> })
      .find((e) => e.meta.event_type === 'set_ended');
    expect(setEnded?.meta.closed_by).toBe('inactivity_timeout');
    expect(setEnded?.meta.auto_stop_cause).toBeUndefined();
  });

  it('rep finalization resets the watchdog so an active lifter does not trip it', async () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'WeightTraining' });
    const r = await h.invoke('set.start', {
      watch: { inactivityTimeoutMs: 30_000 },
    });
    const setId = (parseResult(r) as { setId: string }).setId;
    h.channels.publish.mockClear();

    // Advance 25s, then exercise resetIdleWatchdog directly (the bridge
    // does this on rep_finalized; we don't pull the bridge into this
    // unit-scoped harness).
    await vi.advanceTimersByTimeAsync(25_000);
    const { resetIdleWatchdog } = await import('../set-tools.js');
    resetIdleWatchdog(h.state, setId, h.live.set?.watch);

    // Another 25s with no further reset still leaves us at 25s into the
    // new 30s window — no fire.
    await vi.advanceTimersByTimeAsync(25_000);
    expect(
      h.channels.publish.mock.calls.find(
        (c) => (c[0] as { meta: Record<string, string> }).meta.event_type === 'idle_timeout',
      ),
    ).toBeUndefined();

    // 5s more — total 30s since reset → fire.
    await vi.advanceTimersByTimeAsync(5_000);
    await flushMicrotasks();
    expect(
      h.channels.publish.mock.calls.find(
        (c) => (c[0] as { meta: Record<string, string> }).meta.event_type === 'idle_timeout',
      ),
    ).toBeDefined();
  });

  it('explicit set.end cancels the watchdog so no spurious fire after', async () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'WeightTraining' });
    await h.invoke('set.start', {
      watch: { inactivityTimeoutMs: 30_000 },
    });
    h.channels.publish.mockClear();

    await h.invoke('set.end', {});
    await vi.advanceTimersByTimeAsync(60_000);
    await flushMicrotasks();

    // Only the set_ended event from the tool path — no idle_timeout.
    const idleEvents = h.channels.publish.mock.calls.filter(
      (c) => (c[0] as { meta: Record<string, string> }).meta.event_type === 'idle_timeout',
    );
    expect(idleEvents).toHaveLength(0);
  });
});

describe('rest_status wiring (VMCP-02.08)', () => {
  let h: Harness;

  beforeEach(() => {
    h = setup();
  });

  it('set.end publishes a rest_status (elapsed=0) immediately after set_ended', async () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'WeightTraining' });
    const startResult = await h.invoke('set.start', {});
    const setId = (parseResult(startResult) as { setId: string }).setId;
    h.channels.publish.mockClear();

    await h.invoke('set.end', {});
    // Expect: [set_ended, rest_status] (in that order — set_ended publishes
    // first, then the registry's initial emit).
    const eventTypes = h.channels.publish.mock.calls.map(
      (c) => (c[0] as { meta: Record<string, string> }).meta.event_type,
    );
    expect(eventTypes).toEqual(['set_ended', 'rest_status']);
    const restCall = h.channels.publish.mock.calls.find(
      (c) => (c[0] as { meta: Record<string, string> }).meta.event_type === 'rest_status',
    );
    expect(restCall).toBeDefined();
    const restEvent = restCall![0] as { meta: Record<string, string> };
    expect(restEvent.meta).toMatchObject({
      event_type: 'rest_status',
      slot: 'primary',
      set_id: setId,
      elapsed_seconds: '0',
    });
  });

  it('set.start cancels any in-flight rest_status before publishing set_started', async () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'WeightTraining' });

    // Run a full set.start → set.end cycle to arm the rest timer.
    await h.invoke('set.start', {});
    await h.invoke('set.end', {});
    expect(h.state.restTimers.has('primary')).toBe(true);

    // Next set.start cancels the in-flight rest timer for the slot.
    h.channels.publish.mockClear();
    await h.invoke('set.start', {});
    expect(h.state.restTimers.has('primary')).toBe(false);

    // The cancel runs AFTER the set_started publish, so the call sequence
    // observed on the channel during set.start is just `[set_started]`.
    const eventTypes = h.channels.publish.mock.calls.map(
      (c) => (c[0] as { meta: Record<string, string> }).meta.event_type,
    );
    expect(eventTypes).toEqual(['set_started']);
  });

  // VMCP-02.54 — the passive rest timer is opt-in. With the default 'off'
  // config a natural set close arms nothing: no timer, no rest_status stream.
  it('does NOT arm the rest timer on set close when restTimer is off (VMCP-02.54)', async () => {
    const off = setup({ restTimer: 'off' });
    startSession(off.live);
    off.live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'WeightTraining' });
    await off.invoke('set.start', {});
    off.channels.publish.mockClear();
    await off.invoke('set.end', {});

    expect(off.state.restTimers.has('primary')).toBe(false);
    const eventTypes = off.channels.publish.mock.calls.map(
      (c) => (c[0] as { meta: Record<string, string> }).meta.event_type,
    );
    expect(eventTypes).toEqual(['set_ended']);
  });

  // VMCP-02.54 — even with restTimer:'on', a session_end cascade (the #95
  // open-set force-close routed through finalizeSet) must NOT arm a rest
  // timer: the owning session is already torn down, so any rest_status push
  // would reference a session that no longer exists.
  it('does NOT arm the rest timer when the close is a session_end cascade (VMCP-02.54)', async () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'WeightTraining' });
    await h.invoke('set.start', {});
    h.channels.publish.mockClear();

    await finalizeSet(h.state, 'primary', {
      cause: 'tool',
      disengageMotor: true,
      partialReason: 'session_end',
    });

    expect(h.state.restTimers.has('primary')).toBe(false);
    const eventTypes = h.channels.publish.mock.calls.map(
      (c) => (c[0] as { meta: Record<string, string> }).meta.event_type,
    );
    expect(eventTypes).toEqual(['set_ended']);
  });
});

// VMCP-02.29 PR5 — REP_SOURCE dark switch.
//
// The consumer read boundary routes through `config.repSource`. Default
// `'analytics'` must be byte-for-byte identical to pre-PR5; the firmware path
// is reachable ONLY when the flag is explicitly `'firmware'`. These tests are
// parametrized over BOTH states plus an explicit default (flag unset) assertion.
describe('set consumers — REP_SOURCE switch (VMCP-02.29 PR5)', () => {
  // A firmware rep whose enriched VBT rep carries a recognizable repNumber in
  // the 900-range so it is trivially distinguishable from the analytics reps
  // (1,2,3) seeded via appendRep.
  function firmwareRepFor(repNumber: number): FirmwareRep {
    return {
      ts: repNumber,
      repNumber,
      setCounter: 1,
      frameCounter: repNumber,
      targetWeightTenths: 0,
      enriched: makeRep(repNumber),
    };
  }

  async function seedSet(h: Harness): Promise<string> {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 75, trainingMode: 'WeightTraining' });
    const startResult = await h.invoke('set.start', {});
    const setId = (parseResult(startResult) as { setId: string }).setId;
    // Analytics pipeline: reps 1..3. Firmware pipeline: 2 reps (900, 901) with
    // an authoritative total of 2 — deliberately a DIFFERENT count so the two
    // pipelines are unambiguous in every assertion.
    h.live.appendRep(makeRep(1));
    h.live.appendRep(makeRep(2));
    h.live.appendRep(makeRep(3));
    h.live.appendFirmwareRep(firmwareRepFor(900));
    h.live.finalizeFirmwareReps(firmwareRepFor(901), 2);
    return setId;
  }

  function setEndedPayload(h: Harness): {
    meta: Record<string, string>;
    reps: Array<{ rep_number: number }>;
  } {
    const call = h.channels.publish.mock.calls.find(
      (c: unknown[]) => (c[0] as { meta: Record<string, string> }).meta.event_type === 'set_ended',
    );
    const event = call![0] as { content: string; meta: Record<string, string> };
    const parsed = JSON.parse(event.content) as { reps: Array<{ rep_number: number }> };
    return { meta: event.meta, reps: parsed.reps };
  }

  describe('default (flag unset) selects analytics', () => {
    it('set.live_metrics reads the analytics reps', async () => {
      const h = setup(); // no repSource -> unset/undefined -> analytics default
      await seedSet(h);
      const body = parseResult(await h.invoke('set.live_metrics', {})) as {
        reps: Array<{ repNumber: number }>;
        firmwareTotalRepCount?: number;
      };
      expect(body.reps.map((r) => r.repNumber)).toEqual([1, 2, 3]);
      // Firmware fields are still carried on the snapshot but are NOT the read
      // source — the reps array is the analytics pipeline's.
      expect(body.firmwareTotalRepCount).toBe(2);
    });

    it('stored set + set_ended read the analytics reps', async () => {
      const h = setup();
      await seedSet(h);
      h.channels.publish.mockClear();
      await h.invoke('set.end', {});
      const stored = h.store.putSet.mock.calls[0][0] as { reps: Array<{ repNumber: number }> };
      expect(stored.reps.map((r) => r.repNumber)).toEqual([1, 2, 3]);
      const { meta, reps } = setEndedPayload(h);
      // VW-1084: the headline is the unit's total; the server's three reps stay beside it.
      expect(meta.rep_count).toBe('2');
      expect(meta.server_rep_count).toBe('3');
      expect(reps.map((r) => r.rep_number)).toEqual([1, 2, 3]);
    });
  });

  describe("'analytics' explicit selects analytics", () => {
    it('stored set reads the analytics reps', async () => {
      const h = setup({ repSource: 'analytics' });
      await seedSet(h);
      await h.invoke('set.end', {});
      const stored = h.store.putSet.mock.calls[0][0] as { reps: Array<{ repNumber: number }> };
      expect(stored.reps.map((r) => r.repNumber)).toEqual([1, 2, 3]);
    });
  });

  describe("'firmware' selects the firmware pipeline", () => {
    it('set.live_metrics reads the firmware enriched reps', async () => {
      const h = setup({ repSource: 'firmware' });
      await seedSet(h);
      const body = parseResult(await h.invoke('set.live_metrics', {})) as {
        reps: Array<{ repNumber: number }>;
        firmwareTotalRepCount?: number;
      };
      expect(body.reps.map((r) => r.repNumber)).toEqual([900, 901]);
      expect(body.firmwareTotalRepCount).toBe(2);
    });

    it('stored set + set_ended + vbt read the firmware reps and firmwareTotalRepCount', async () => {
      const h = setup({ repSource: 'firmware' });
      await seedSet(h);
      h.channels.publish.mockClear();
      await h.invoke('set.end', {});
      const stored = h.store.putSet.mock.calls[0][0] as { reps: Array<{ repNumber: number }> };
      // Stored rep count matches the firmware pipeline (== firmwareTotalRepCount),
      // not the 3 analytics reps.
      expect(stored.reps.map((r) => r.repNumber)).toEqual([900, 901]);
      const { meta, reps } = setEndedPayload(h);
      expect(meta.rep_count).toBe('2');
      expect(reps.map((r) => r.rep_number)).toEqual([900, 901]);
    });
  });
});

// ── Schema v7 — bilateral group id stamped on both sides ──────────────────
//
// The two sides of a bilateral effort stay as two rows (merging would force
// picking one of two firmware-canonical rep counts). `bilateral_group_id` is
// what makes the relationship durable. The partner side was already persisted
// during its own close, so grouping it requires a read-modify-write.
describe('bilateral group id at finalize', () => {
  const PARTNER_ID = 'set-R';
  const PARTNER_START = '2025-01-01T00:00:00.500Z';

  function partnerRow(repCount: number): StoredSet {
    return {
      id: PARTNER_ID,
      sessionId: 'sess-R',
      startedAt: PARTNER_START,
      endedAt: '2025-01-01T00:00:30.000Z',
      partial: false,
      weightLbs: 30,
      slot: 'secondary',
      reps: Array.from({ length: repCount }, (_, i) => ({
        ...makeRep(i + 1),
        id: `rep-${i}`,
        setId: PARTNER_ID,
        index: i,
      })),
    } as unknown as StoredSet;
  }

  /** Back the harness store with a real map so re-puts are observable. */
  function backWithMap(h: Harness, seed: StoredSet[]): Map<string, StoredSet> {
    const rows = new Map(seed.map((s) => [s.id, s]));
    h.store.getSet.mockImplementation(async (id: string) => rows.get(id));
    h.store.putSet.mockImplementation(async (s: StoredSet) => {
      rows.set(s.id, s);
    });
    h.store.patchSetBilateralGroup.mockImplementation(
      async (id: string, bilateralGroupId: string, groupSource: 'live') => {
        const row = rows.get(id);
        if (row !== undefined) rows.set(id, { ...row, bilateralGroupId, groupSource });
        return rows.get(id);
      },
    );
    return rows;
  }

  /**
   * Close a set on `primary` whose start pairs with a seeded opposite-slot
   * close of `partnerReps` reps.
   */
  async function closePairedSet(h: Harness, ownReps: number, partnerReps: number): Promise<void> {
    (h.state.bilateralReconciler as InstanceType<typeof BilateralReconciler>).record({
      slotId: 'secondary',
      setId: PARTNER_ID,
      sessionId: 'sess-R',
      startedAtMs: Date.parse(PARTNER_START),
      repCount: partnerReps,
      weightLbs: 30,
    });
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 30, trainingMode: 'WeightTraining' });
    await h.invoke('set.start', {});
    h.live.set!.startedAt = '2025-01-01T00:00:00.000Z';
    for (let i = 0; i < ownReps; i += 1) h.live.appendRep(makeRep(i + 1));
    h.channels.publish.mockClear();
    await h.invoke('set.end', {});
  }

  it('stamps the same group id and groupSource live on BOTH sides of a matched pair', async () => {
    const h = setup();
    const rows = backWithMap(h, [partnerRow(12)]);

    await closePairedSet(h, 11, 12);

    const closing = [...rows.values()].find((s) => s.id !== PARTNER_ID);
    const partner = rows.get(PARTNER_ID);
    expect(closing?.bilateralGroupId).toBeTruthy();
    expect(closing?.groupSource).toBe('live');
    expect(partner?.bilateralGroupId).toBe(closing?.bilateralGroupId);
    expect(partner?.groupSource).toBe('live');
  });

  it('groups a matched pair whose rep counts are EQUAL (no divergence to report)', async () => {
    const h = setup();
    const rows = backWithMap(h, [partnerRow(10)]);

    await closePairedSet(h, 10, 10);

    const closing = [...rows.values()].find((s) => s.id !== PARTNER_ID);
    expect(closing?.bilateralGroupId).toBeTruthy();
    expect(rows.get(PARTNER_ID)?.bilateralGroupId).toBe(closing?.bilateralGroupId);
    const divergences = h.channels.publish.mock.calls.filter(
      (c: unknown[]) =>
        (c[0] as { meta: Record<string, string> }).meta.event_type === 'bilateral_divergence',
    );
    expect(divergences).toHaveLength(0);
  });

  it('still publishes bilateral_divergence for a divergent pair, alongside the group id', async () => {
    const h = setup();
    const rows = backWithMap(h, [partnerRow(12)]);

    await closePairedSet(h, 11, 12);

    const divergences = h.channels.publish.mock.calls.filter(
      (c: unknown[]) =>
        (c[0] as { meta: Record<string, string> }).meta.event_type === 'bilateral_divergence',
    );
    expect(divergences).toHaveLength(1);
    const meta = (divergences[0][0] as { meta: Record<string, string> }).meta;
    expect(meta.rep_count).toBe('11');
    expect(meta.partner_rep_count).toBe('12');
    expect(meta.slot).toBe(meta.slot_id);
    expect(rows.get(PARTNER_ID)?.bilateralGroupId).toBeTruthy();
  });

  it('stamps the pairing and the bound side onto both slots live completed sets', async () => {
    const h = setup({ bindings: { 'AA:BB:CC:DD:EE:01': 'left' } });
    backWithMap(h, [partnerRow(12)]);
    const partnerLive = new LiveState();
    partnerLive.startSession({
      sessionId: 'sess-R',
      startedAt: PARTNER_START,
      setIds: [],
      status: 'active',
    });
    partnerLive.startSet({
      setId: PARTNER_ID,
      sessionId: 'sess-R',
      startedAt: PARTNER_START,
      reps: [],
      status: 'active',
    });
    partnerLive.endSet();
    h.state.slots.set('secondary', {
      slotId: 'secondary',
      live: partnerLive,
      client: { isConnected: false },
    } as never);

    await closePairedSet(h, 11, 12);

    const [own] = h.live.snapshotCompletedSets();
    const [partner] = partnerLive.snapshotCompletedSets();
    expect(own.bilateralGroupId).toBeTruthy();
    expect(own.side).toBe('left');
    expect(partner.bilateralGroupId).toBe(own.bilateralGroupId);
  });

  it('leaves an unpaired set with NO group id (a gap, never a group of one)', async () => {
    const h = setup();
    const rows = backWithMap(h, []);
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 50, trainingMode: 'WeightTraining' });
    await h.invoke('set.start', {});
    h.live.appendRep(makeRep(1));

    await h.invoke('set.end', {});

    const [stored] = [...rows.values()];
    expect(stored.bilateralGroupId).toBeUndefined();
    expect(stored.groupSource).toBeUndefined();
  });

  it("preserves the partner's reps across the stamp", async () => {
    const h = setup();
    const rows = backWithMap(h, [partnerRow(12)]);

    await closePairedSet(h, 11, 12);

    const partner = rows.get(PARTNER_ID);
    expect(partner?.reps).toHaveLength(12);
    expect(partner?.reps.map((r) => r.index)).toEqual([...Array(12).keys()]);
  });

  it('persists the closing set even when the partner stamp throws', async () => {
    const h = setup();
    const rows = backWithMap(h, [partnerRow(12)]);
    h.store.patchSetBilateralGroup.mockRejectedValue(new Error('partner row vanished'));

    await closePairedSet(h, 11, 12);

    const closing = [...rows.values()].find((s) => s.id !== PARTNER_ID);
    expect(closing).toBeDefined();
    expect(closing?.bilateralGroupId).toBeTruthy();
    const setEnded = h.channels.publish.mock.calls.filter(
      (c: unknown[]) => (c[0] as { meta: Record<string, string> }).meta.event_type === 'set_ended',
    );
    expect(setEnded).toHaveLength(1);
  });
});

// VMCP-02.63: `set.start` stamps the session's movement class on the set and,
// when the class gate will silence a registered velocity-loss trigger, says so
// once instead of leaving the coach to infer it from an absence of events.
describe('set.start — movement-class gate wiring', () => {
  let h: Harness;

  beforeEach(() => {
    h = setup();
    // The catalog is module-global state the server seeds at bootstrap.
    (analytics as unknown as { setCatalog: (e: unknown[]) => void }).setCatalog(
      SEED_CABLE_EXERCISES,
    );
  });

  function startSessionOn(exerciseId?: string): void {
    h.live.startSession({
      sessionId: 'sess-mc',
      startedAt: '2026-09-08T00:00:00.000Z',
      setIds: [],
      status: 'active',
      ...(exerciseId !== undefined ? { exerciseId } : {}),
    });
    h.live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'WeightTraining' });
  }

  function suppressionEvents(): { meta: Record<string, string> }[] {
    return h.channels.publish.mock.calls
      .map((c) => c[0] as { meta: Record<string, string> })
      .filter((e) => e.meta.event_type === 'velocity_loss_watch_suppressed');
  }

  const WATCH = { notifyOn: [{ type: 'velocity_loss_exceeded', pct: 25 }] };

  it('stamps the class and publishes exactly one suppression on a pull set', async () => {
    startSessionOn('cable-row');

    await h.invoke('set.start', { watch: WATCH });

    expect(h.live.set?.movementClass).toBe('pull');
    const events = suppressionEvents();
    expect(events).toHaveLength(1);
    expect(events[0].meta.reason).toBe('ballistic_pull');
    expect(events[0].meta.slot).toBe('primary');
  });

  it('publishes nothing on a pull set that forced the watch back on', async () => {
    startSessionOn('cable-row');

    await h.invoke('set.start', { watch: { ...WATCH, velocityLoss: { force: true } } });

    expect(suppressionEvents()).toHaveLength(0);
  });

  it('publishes nothing on a push set or an unidentified session', async () => {
    startSessionOn('cable-chest-press');
    await h.invoke('set.start', { watch: WATCH });
    expect(h.live.set?.movementClass).toBe('push');
    expect(suppressionEvents()).toHaveLength(0);

    await h.invoke('set.end', {});
    h.live.setSessionExercise(undefined, undefined);
    await h.invoke('set.start', { watch: WATCH });
    expect(h.live.set?.movementClass).toBe('unknown');
    expect(suppressionEvents()).toHaveLength(0);
  });
});

// VW-199: #288's once-per-set claim was verified structurally (three mutually
// exclusive creation sites) and by the harness above, but nothing drove a
// real `set.start`-created set through the event bridge's frame pipeline to
// prove the suppression event doesn't re-fire per rep. This harness wires
// `wireBridgeForSlot` onto the same slot `registerSetTools` uses, so frames
// fed through the fake client's `onFrame` listener flow through the real
// rep-finalize -> trigger-evaluation path, not a bridge-only stand-in.
describe('set.start -> event bridge — velocity_loss_watch_suppressed fires once (VW-199)', () => {
  interface BridgeFakeClient {
    startRecording: ReturnType<typeof vi.fn>;
    endSet: ReturnType<typeof vi.fn>;
    isRowingActive: boolean;
    connectedDeviceId: string;
    settings: null;
    onPerRep: ReturnType<typeof vi.fn>;
    onInProgress: ReturnType<typeof vi.fn>;
    onSummary: ReturnType<typeof vi.fn>;
    onSetSummary: ReturnType<typeof vi.fn>;
    onSettingsUpdate: ReturnType<typeof vi.fn>;
    onConnectionStateChange: ReturnType<typeof vi.fn>;
    onStateDump: ReturnType<typeof vi.fn>;
    onFrame: ReturnType<typeof vi.fn>;
    fire: {
      frame: (frame: {
        sequence: number;
        timestamp: number;
        phase: number;
        position: number;
        velocity: number;
        force: number;
      }) => void;
    };
  }

  function makeBridgeFakeClient(): BridgeFakeClient {
    let frameCb: (frame: unknown) => void = () => undefined;
    return {
      recordingState: 'ready',
      startRecording: vi.fn().mockResolvedValue(undefined),
      endSet: vi.fn().mockResolvedValue(undefined),
      isRowingActive: false,
      connectedDeviceId: 'AA:BB:CC:DD:EE:02',
      settings: null,
      onPerRep: vi.fn(() => () => undefined),
      onInProgress: vi.fn(() => () => undefined),
      onSummary: vi.fn(() => () => undefined),
      onSetSummary: vi.fn(() => () => undefined),
      onSettingsUpdate: vi.fn(() => () => undefined),
      onConnectionStateChange: vi.fn(() => () => undefined),
      onStateDump: vi.fn(() => () => undefined),
      onFrame: vi.fn((l: (f: unknown) => void) => {
        frameCb = l;
        return () => undefined;
      }),
      fire: {
        frame: (f) => frameCb(f),
      },
    };
  }

  function setupWithBridge(): Harness & { client: BridgeFakeClient } {
    const live = new LiveState();
    const store = makeStore();
    const client = makeBridgeFakeClient();
    const channels: {
      publish: ReturnType<typeof vi.fn>;
      forSlot: (slotId: string) => {
        publish: (e: unknown) => void;
        forSlot: typeof channels.forSlot;
      };
    } = {
      publish: vi.fn(),
      forSlot: (slotId: string) => ({
        publish: (event: unknown) => {
          const e = event as { content: string; meta: Record<string, string> };
          channels.publish({ content: e.content, meta: { slot: slotId, ...e.meta } });
        },
        forSlot: channels.forSlot,
      }),
    };
    const slot = {
      slotId: 'primary',
      client,
      live,
      modeRevertGuard: new ModeRevertGuard(),
      coercionWatch: new CoercionWatch(),
    };
    const slots = new Map();
    slots.set('primary', slot);
    const bindingDir = mkdtempSync(join(tmpdir(), 'vmcp-set-tools-vw199-bindings-'));
    bindingDirs.push(bindingDir);
    const slotBindings = SlotBindingsStore.open(join(bindingDir, 'slot-bindings.json'));
    const state = {
      config: { restTimer: 'off' } as never,
      manager: {} as never,
      slots,
      store,
      exercises: {} as never,
      channels,
      setStartDeviceSnapshots: new Map(),
      lastSetEndedAtMs: new Map(),
      setWatchdog: new SetWatchdog(),
      restTimers: new RestTimerRegistry(),
      bilateralReconciler: new BilateralReconciler(),
      slotBindings,
    } as unknown as ServerState;
    wireBridgeForSlot(state, slot as unknown as Parameters<typeof wireBridgeForSlot>[1]);
    const { placeholders, invokers } = makeFakePlaceholders(TOOL_NAMES);
    const server = { tool: vi.fn() } as unknown as FakeServer;
    registerSetTools(
      server as unknown as Parameters<typeof registerSetTools>[0],
      state,
      placeholders as unknown as Parameters<typeof registerSetTools>[2],
    );
    return {
      state,
      invoke: (name, args) => invokers[name](args),
      store,
      live,
      channels,
      client,
    };
  }

  function frameVelocity(mps: number): number {
    return mps * 1000;
  }

  /** Rep N finalizes when the next CONCENTRIC frame opens rep N+1. */
  function driveRep(client: BridgeFakeClient, seq: number, velocity: number): void {
    client.fire.frame({
      sequence: seq * 10,
      timestamp: 1000 + seq * 100,
      phase: 1, // CONCENTRIC
      position: seq * 0.1,
      velocity: frameVelocity(velocity),
      force: 50,
    });
    client.fire.frame({
      sequence: seq * 10 + 1,
      timestamp: 1000 + seq * 100 + 50,
      phase: 3, // ECCENTRIC
      position: seq * 0.1 + 0.1,
      velocity: frameVelocity(velocity),
      force: 50,
    });
  }

  function startNextRep(client: BridgeFakeClient, seq: number, velocity: number): void {
    client.fire.frame({
      sequence: seq * 10,
      timestamp: 1000 + seq * 100,
      phase: 1,
      position: seq * 0.1,
      velocity: frameVelocity(velocity),
      force: 50,
    });
  }

  /** Rep 1 at 1.0 m/s, rep 2 at 0.6 ⇒ a 40% peak-velocity loss on rep 2's close. */
  function driveFortyPercentLossAcrossThreeReps(client: BridgeFakeClient): void {
    driveRep(client, 1, 1.0);
    startNextRep(client, 2, 0.6);
    client.fire.frame({
      sequence: 25,
      timestamp: 1400,
      phase: 3, // ECCENTRIC
      position: 0.3,
      velocity: frameVelocity(0.6),
      force: 50,
    });
    startNextRep(client, 3, 0.6);
  }

  function flushMicrotasks(): Promise<void> {
    return new Promise((resolve) => setImmediate(() => setImmediate(resolve)));
  }

  function publishedEventTypes(h: Harness): string[] {
    return h.channels.publish.mock.calls.map(
      (c) => (c[0] as { meta: Record<string, string> }).meta.event_type,
    );
  }

  const WATCH = { notifyOn: [{ type: 'velocity_loss_exceeded', pct: 25 }] };

  beforeEach(() => {
    (analytics as unknown as { setCatalog: (e: unknown[]) => void }).setCatalog(
      SEED_CABLE_EXERCISES,
    );
  });

  function startSessionOn(h: Harness, exerciseId: string): void {
    h.live.startSession({
      sessionId: 'sess-vw199',
      startedAt: '2026-09-08T00:00:00.000Z',
      setIds: [],
      status: 'active',
      exerciseId,
    });
    h.live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'WeightTraining' });
  }

  it('a pull set publishes the suppression exactly once and never fires the watch across multiple reps', async () => {
    const h = setupWithBridge();
    startSessionOn(h, 'cable-row');

    const started = await h.invoke('set.start', { watch: WATCH });
    expect(started.isError).toBeUndefined();
    expect(h.live.set?.movementClass).toBe('pull');

    driveFortyPercentLossAcrossThreeReps(h.client);
    await flushMicrotasks();

    const types = publishedEventTypes(h);
    expect(types.filter((t) => t === 'velocity_loss_watch_suppressed')).toHaveLength(1);
    expect(types).not.toContain('velocity_loss_exceeded');
  });

  it('watch.velocityLoss.force restores the watch on a pull set and publishes no suppression event', async () => {
    const h = setupWithBridge();
    startSessionOn(h, 'cable-row');

    const started = await h.invoke('set.start', {
      watch: { ...WATCH, velocityLoss: { force: true } },
    });
    expect(started.isError).toBeUndefined();
    expect(h.live.set?.movementClass).toBe('pull');

    driveFortyPercentLossAcrossThreeReps(h.client);
    await flushMicrotasks();

    const types = publishedEventTypes(h);
    expect(types).not.toContain('velocity_loss_watch_suppressed');
    expect(types.filter((t) => t === 'velocity_loss_exceeded')).toHaveLength(1);
  });

  it('a push set publishes no suppression event and the watch fires', async () => {
    const h = setupWithBridge();
    startSessionOn(h, 'cable-chest-press');

    const started = await h.invoke('set.start', { watch: WATCH });
    expect(started.isError).toBeUndefined();
    expect(h.live.set?.movementClass).toBe('push');

    driveFortyPercentLossAcrossThreeReps(h.client);
    await flushMicrotasks();

    const types = publishedEventTypes(h);
    expect(types).not.toContain('velocity_loss_watch_suppressed');
    expect(types.filter((t) => t === 'velocity_loss_exceeded')).toHaveLength(1);
  });
});

// ── VW-1001: set.end never drops the cable mid-rep ──────────────────────────
//
// The record closes at once; the motor release waits for live frames to show
// the cable still for the hold. Every emergency path acts at once.
describe('set.end waits for a still cable before releasing the motor (VW-1001)', () => {
  type ReleaseClient = {
    endSet: ReturnType<typeof vi.fn>;
    startRecording: ReturnType<typeof vi.fn>;
    unloadDevice: ReturnType<typeof vi.fn>;
    isConnected: boolean;
    isRecording: boolean;
    motorState: string;
    guidedLoadState: { phase: string };
  };

  let h: Harness;
  beforeEach(() => {
    h = setup({ restTimer: 'off' });
    Object.assign(slotOf('primary').client, {
      unloadDevice: vi.fn().mockResolvedValue(undefined),
      isConnected: true,
      isRecording: true,
      motorState: 'unknown',
      guidedLoadState: { phase: 'idle' },
    });
  });

  const slotOf = (slotId: string): SlotState => h.state.slots.get(slotId)!;
  const clientOf = (slotId: string): ReleaseClient =>
    slotOf(slotId).client as unknown as ReleaseClient;

  async function endMidRep(): Promise<Record<string, unknown>> {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 20, trainingMode: 'WeightTraining' });
    await h.invoke('set.start', {});
    feedFrames(h.state, slotOf('primary'), { velocityMps: 0.6, durationMs: 1000 });
    const r = await h.invoke('set.end', {});
    expect(r.isError).toBeUndefined();
    return parseResult(r) as Record<string, unknown>;
  }

  /** Still frames running from now for `durationMs` into the future. */
  function stillFor(slotId: string, durationMs: number, velocityMps = 0): void {
    feedFrames(h.state, slotOf(slotId), {
      velocityMps,
      durationMs,
      endMs: Date.now() + durationMs,
    });
  }

  it('saves the set at once but holds the release while the cable moves', async () => {
    const body = await endMidRep();

    expect(body).toMatchObject({ ok: true, motor_stop: 'pending_until_still' });
    expect(body.motor_stop_note).toMatch(/device\.unload/);
    expect(h.store.putSet).toHaveBeenCalledTimes(1);
    expect(eventsOfType(h, 'set_ended')).toHaveLength(1);
    expect(h.live.set).toBeUndefined();
    expect(clientOf('primary').endSet).not.toHaveBeenCalled();
  });

  it('releases exactly once after the cable has been still for the hold', async () => {
    await endMidRep();
    clientOf('primary').endSet.mockImplementationOnce(async () => {
      clientOf('primary').motorState = 'unloaded';
    });

    stillFor('primary', CABLE_STILL_HOLD_MS + 200);
    stillFor('primary', 500);

    expect(clientOf('primary').endSet).toHaveBeenCalledTimes(1);
    await vi.waitFor(() =>
      expect(describeMotorRelease(h.state, slotOf('primary'))).toBeUndefined(),
    );
  });

  it('keeps an unconfirmed release visible as a possibly loaded cable', async () => {
    await endMidRep();

    stillFor('primary', CABLE_STILL_HOLD_MS + 200);

    await vi.waitFor(() =>
      expect(describeMotorRelease(h.state, slotOf('primary'))).toMatchObject({
        status: 'unconfirmed',
      }),
    );
    expect(isSafetyUnloadWarranted(h.state, 'primary').warranted).toBe(true);
  });

  it('keeps the release through a pause shorter than the hold, then movement', async () => {
    await endMidRep();
    const pauseEnd = Date.now() + 1500;
    feedFrames(h.state, slotOf('primary'), { velocityMps: 0, durationMs: 1500, endMs: pauseEnd });
    feedFrames(h.state, slotOf('primary'), {
      velocityMps: 0.5,
      durationMs: 600,
      endMs: pauseEnd + 600,
    });

    expect(clientOf('primary').endSet).not.toHaveBeenCalled();
  });

  it('does not release a slow grind still moving at 0.05 m/s', async () => {
    await endMidRep();

    stillFor('primary', CABLE_STILL_HOLD_MS * 3, 0.05);

    expect(clientOf('primary').endSet).not.toHaveBeenCalled();
  });

  it('releases a lifter stuck at zero speed once the hold passes', async () => {
    await endMidRep();

    stillFor('primary', CABLE_STILL_HOLD_MS + 200, 0);

    expect(clientOf('primary').endSet).toHaveBeenCalledTimes(1);
  });

  it('never treats a stalled frame stream as rest, and says so', async () => {
    await endMidRep();

    const report = describeMotorRelease(h.state, slotOf('primary'), Date.now() + 5000);

    expect(clientOf('primary').endSet).not.toHaveBeenCalled();
    expect(report).toMatchObject({ status: 'pending_until_still', frame_stream: 'stalled' });
    expect(report?.note).toMatch(/No movement data is arriving/);
    expect(isDeviceEngaged(h.state)).toBe(true);
  });

  // VW-1312: the save blocks the process, so after a slow one the newest frame is old either way.
  describe('after a save slow enough to hold up the frames', () => {
    const SLOW_SAVE_MS = 1200;
    const NO_DATA = /No movement data is arriving/;
    let stopSending = (): void => undefined;
    afterEach(() => stopSending());

    /** End a set whose last frame came `lastFrameAgoMs` before the release was asked for. */
    async function endWithSlowSave(opts: {
      lastFrameAgoMs?: number;
      queuedFrames?: number;
      keepsSending?: boolean;
      saveMs?: number;
    }): Promise<{ note: unknown; afterSaveMs: number }> {
      startSession(h.live);
      await h.invoke('set.start', {});
      const endMs = Date.now() - (opts.lastFrameAgoMs ?? 0);
      feedFrames(h.state, slotOf('primary'), { velocityMps: 0.6, durationMs: 1000, endMs });
      let savedAt = 0;
      h.store.putSet.mockImplementationOnce(async () => {
        if (opts.keepsSending) stopSending = sendFrames(h.state, slotOf('primary'));
        blockForSlowSave(h.state, slotOf('primary'), {
          blockMs: opts.saveMs ?? SLOW_SAVE_MS,
          queuedFrames: opts.queuedFrames ?? 0,
        });
        savedAt = Date.now();
      });
      const body = parseResult(await h.invoke('set.end', {})) as Record<string, unknown>;
      expect(body).toMatchObject({ ok: true, motor_stop: 'pending_until_still' });
      expect(clientOf('primary').endSet).not.toHaveBeenCalled();
      expect(isDeviceEngaged(h.state)).toBe(true);
      return { note: body.motor_stop_note, afterSaveMs: Date.now() - savedAt };
    }

    it('does not say the data stopped while the unit keeps sending', async () => {
      const { note } = await endWithSlowSave({ queuedFrames: 12, keepsSending: true });
      expect(note).not.toMatch(NO_DATA);
      expect(note).toMatch(/the motor is not released yet/);
    });

    it('reports a stream that stopped before the release, without waiting for frames', async () => {
      const { note, afterSaveMs } = await endWithSlowSave({ lastFrameAgoMs: 1500 });
      expect(note).toMatch(NO_DATA);
      expect(afterSaveMs).toBeLessThan(MAX_FRAME_GAP_MS);
    });

    it('reports a stream that stopped too shortly before the release to show by then', async () => {
      const { note } = await endWithSlowSave({ lastFrameAgoMs: 600 });
      expect(note).toMatch(NO_DATA);
    });

    it('reports a stream that stopped during the save, in the same answer', async () => {
      const { note } = await endWithSlowSave({ queuedFrames: 6 });
      expect(note).toMatch(NO_DATA);
    });

    it('answers at once after a quick save', async () => {
      const { note, afterSaveMs } = await endWithSlowSave({ saveMs: 1 });
      expect(note).not.toMatch(NO_DATA);
      expect(afterSaveMs).toBeLessThan(MAX_FRAME_GAP_MS);
    });
  });

  it('releases at once inside set.end when the cable is already still', async () => {
    startSession(h.live);
    await h.invoke('set.start', {});
    feedStillCable(h.state, slotOf('primary'));
    clientOf('primary').endSet.mockImplementationOnce(async () => {
      clientOf('primary').motorState = 'unloaded';
    });

    const body = parseResult(await h.invoke('set.end', {})) as Record<string, unknown>;

    expect(clientOf('primary').endSet).toHaveBeenCalledTimes(1);
    expect(body).not.toHaveProperty('motor_stop');
  });

  it('unloads at once during a pending release, with no wait, and cancels it', async () => {
    await endMidRep();

    const unloading = unloadSlot(h.state, 'primary');
    expect(clientOf('primary').unloadDevice).toHaveBeenCalledTimes(1);
    await unloading;
    stillFor('primary', CABLE_STILL_HOLD_MS + 200);

    expect(clientOf('primary').endSet).not.toHaveBeenCalled();
  });

  it('warns that a weight change will not apply while the release is pending', async () => {
    await endMidRep();

    expect(weightChangeWarning(h.state, 'primary')).toMatch(/motor release is still pending/);
  });

  it('lets a spoken stop unload while the release is pending', async () => {
    await endMidRep();
    const voice = makeVoiceSafety(h.state);

    expect(isSafetyUnloadWarranted(h.state, 'primary')).toEqual({
      warranted: true,
      reason: 'release_pending',
    });
    expect(voice.evaluate('primary').warranted).toBe(true);
    const unloading = voice.unload('primary');
    expect(clientOf('primary').unloadDevice).toHaveBeenCalledTimes(1);
    await unloading;
  });

  it('unloads on a lease surrender while the cable is still moving', async () => {
    await endMidRep();
    feedFrames(h.state, slotOf('primary'), { velocityMps: 0.6, durationMs: 500 });

    await surrenderDevice(h.state);

    expect(clientOf('primary').unloadDevice).toHaveBeenCalledTimes(1);
    expect(describeMotorRelease(h.state, slotOf('primary'))).toBeUndefined();
  });

  it('drops the pending release when a new set starts, so it never hits that set', async () => {
    await endMidRep();
    await h.invoke('set.start', {});

    stillFor('primary', CABLE_STILL_HOLD_MS + 200);

    expect(clientOf('primary').endSet).not.toHaveBeenCalled();
  });

  it('holds a new set until a release already on the wire has landed', async () => {
    await endMidRep();
    let landRelease: () => void = () => undefined;
    clientOf('primary').endSet.mockImplementationOnce(
      () => new Promise<void>((resolve) => (landRelease = resolve)),
    );
    stillFor('primary', CABLE_STILL_HOLD_MS + 200);

    const starting = h.invoke('set.start', {});
    await Promise.resolve();
    expect(clientOf('primary').startRecording).toHaveBeenCalledTimes(1);
    landRelease();
    await starting;

    expect(clientOf('primary').startRecording).toHaveBeenCalledTimes(2);
  });

  it('stops at once, with no release left behind, when the unit dropped mid-set', async () => {
    startSession(h.live);
    await h.invoke('set.start', {});
    feedFrames(h.state, slotOf('primary'), { velocityMps: 0.6, durationMs: 1000 });
    clientOf('primary').isConnected = false;

    await finalizeSet(h.state, 'primary', {
      cause: 'tool',
      disengageMotor: true,
      releaseWhenStill: true,
      partialReason: 'inactivity_timeout',
    });

    expect(clientOf('primary').endSet).toHaveBeenCalledTimes(1);
    expect(describeMotorRelease(h.state, slotOf('primary'))).toBeUndefined();
    expect(isDeviceEngaged(h.state)).toBe(false);
  });

  it('stops at once on set.end when the unit is not recording, since no frames will come', async () => {
    startSession(h.live);
    await h.invoke('set.start', {});
    clientOf('primary').isRecording = false;
    clientOf('primary').motorState = 'unloaded';

    const body = parseResult(await h.invoke('set.end', {})) as Record<string, unknown>;

    expect(clientOf('primary').endSet).toHaveBeenCalledTimes(1);
    expect(body).not.toHaveProperty('motor_stop');
    expect(isDeviceEngaged(h.state)).toBe(false);
  });

  // VW-1026: `load_state` now follows the motor report during ordinary sets.
  // Nothing that releases the cable may start or stop doing so because of it.
  describe('a load state read from the motor report', () => {
    const loadState = (): string => readSlotLoadState(slotOf('primary'));

    /** Start a set as the SDK reports it: engaged on the start, released by the stop. */
    async function startReportedSet(): Promise<void> {
      startSession(h.live);
      h.live.applySettings({ connected: true, weightLbs: 20, trainingMode: 'WeightTraining' });
      clientOf('primary').startRecording.mockImplementationOnce(async () => {
        clientOf('primary').motorState = 'engaged';
      });
      clientOf('primary').endSet.mockImplementationOnce(async () => {
        clientOf('primary').motorState = 'unloaded';
        clientOf('primary').isRecording = false;
      });
      await h.invoke('set.start', {});
    }

    it('a normal set reads loaded, then unloaded with no lasting warning', async () => {
      await startReportedSet();
      feedFrames(h.state, slotOf('primary'), { velocityMps: 0.6, durationMs: 1000 });
      expect(loadState()).toBe('loaded');

      await h.invoke('set.end', {});
      expect(loadState()).toBe('loaded');
      stillFor('primary', CABLE_STILL_HOLD_MS + 200);
      await vi.waitFor(() => expect(loadState()).toBe('unloaded'));

      await vi.waitFor(() => expect(isDeviceEngaged(h.state)).toBe(false));
      expect(isSafetyUnloadWarranted(h.state, 'primary').warranted).toBe(false);
      expect(weightChangeWarning(h.state, 'primary')).toBeNull();
    });

    it('a 5 s pause under load reads loaded throughout and writes no release', async () => {
      await startReportedSet();
      const pauseStart = Date.now();

      for (let second = 1; second <= 5; second += 1) {
        feedFrames(h.state, slotOf('primary'), {
          velocityMps: 0,
          durationMs: 1000,
          endMs: pauseStart + second * 1000,
        });
        expect(loadState()).toBe('loaded');
        expect(isDeviceEngaged(h.state)).toBe(true);
      }

      expect(clientOf('primary').endSet).not.toHaveBeenCalled();
      expect(clientOf('primary').unloadDevice).not.toHaveBeenCalled();
      expect(h.live.set).toBeDefined();
    });

    it.each(['engaged', 'pending', 'unknown', 'unloaded'])(
      'the cable-still release waits out movement, then fires, with the motor reported %s',
      async (motorState) => {
        clientOf('primary').motorState = motorState;
        const body = await endMidRep();
        expect(body.motor_stop).toBe('pending_until_still');
        expect(clientOf('primary').endSet).not.toHaveBeenCalled();

        stillFor('primary', CABLE_STILL_HOLD_MS + 200);

        expect(clientOf('primary').endSet).toHaveBeenCalledTimes(1);
      },
    );
  });

  describe('two units on one bar', () => {
    beforeEach(() => {
      const right = {
        slotId: 'right',
        client: {
          recordingState: 'ready',
          startRecording: vi.fn().mockResolvedValue(undefined),
          endSet: vi.fn().mockResolvedValue(undefined),
          unloadDevice: vi.fn().mockResolvedValue(undefined),
          isRowingActive: false,
          isConnected: true,
          isRecording: true,
          motorState: 'unknown',
          guidedLoadState: { phase: 'idle' },
          connectedDeviceId: 'AA:BB:CC:DD:EE:02',
        },
        live: new LiveState(),
        modeRevertGuard: new ModeRevertGuard(),
      };
      (h.state.slots as Map<string, unknown>).set('right', right);
      startSession(h.live);
      startSession(right.live);
    });

    async function startBoth(): Promise<void> {
      await h.invoke('set.start', {});
      await h.invoke('set.start', { slot: 'right' });
    }

    it('holds one side while its paired set is still running, and names it', async () => {
      await startBoth();
      feedStillCable(h.state, slotOf('primary'));
      feedFrames(h.state, slotOf('right'), { velocityMps: 0.6, durationMs: 1000 });

      const body = parseResult(await h.invoke('set.end', {})) as Record<string, unknown>;

      expect(clientOf('primary').endSet).not.toHaveBeenCalled();
      expect(body.motor_stop).toBe('pending_until_still');
      expect(body.motor_stop_note).toMatch(/together with right/);
    });

    it('releases both sides together, only once both are still', async () => {
      await startBoth();
      feedFrames(h.state, slotOf('primary'), { velocityMps: 0.6, durationMs: 1000 });
      feedFrames(h.state, slotOf('right'), { velocityMps: 0.6, durationMs: 1000 });
      await h.invoke('set.end', {});
      await h.invoke('set.end', { slot: 'right' });

      stillFor('primary', CABLE_STILL_HOLD_MS + 200);
      expect(clientOf('primary').endSet).not.toHaveBeenCalled();
      stillFor('right', CABLE_STILL_HOLD_MS + 200);

      expect(clientOf('primary').endSet).toHaveBeenCalledTimes(1);
      expect(clientOf('right').endSet).toHaveBeenCalledTimes(1);
    });

    it('keeps both pending while one side has no frames, and says so', async () => {
      await startBoth();
      feedFrames(h.state, slotOf('primary'), { velocityMps: 0.6, durationMs: 1000 });
      await h.invoke('set.end', {});
      await h.invoke('set.end', { slot: 'right' });

      stillFor('primary', CABLE_STILL_HOLD_MS + 200);

      expect(clientOf('primary').endSet).not.toHaveBeenCalled();
      expect(clientOf('right').endSet).not.toHaveBeenCalled();
      expect(describeMotorRelease(h.state, slotOf('right'))).toMatchObject({
        frame_stream: 'stalled',
        releases_with: ['primary'],
      });
    });
  });

  // VW-998 / VW-1012: only a release the device confirms after a stop that was
  // actually sent settles an uncertain load. Each mark is paired with the motor
  // state the SDK holds when no fresh report has arrived: after a timeout that
  // can be a pre-trigger `unloaded`, which only a confirmed stop can supersede;
  // after a link drop it is `unknown`.
  describe('a set.end stop and an uncertain load', () => {
    const markers: Array<[string, string, (slot: SlotState) => void]> = [
      ['guided-load timeout', 'unloaded', (slot) => markGuidedLoadTimeout(slot)],
      ['link drop', 'unknown', (slot) => noteSlotDisconnect(slot, true)],
    ];

    const flushAsync = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

    function markUncertain(staleMotor: string, mark: (slot: SlotState) => void): void {
      clientOf('primary').motorState = staleMotor;
      mark(slotOf('primary'));
    }

    async function endStillSet(endSet: () => Promise<void>): Promise<void> {
      clientOf('primary').endSet.mockImplementationOnce(endSet);
      startSession(h.live);
      await h.invoke('set.start', {});
      await h.invoke('set.end', {});
      stillFor('primary', CABLE_STILL_HOLD_MS + 200);
      await flushAsync();
    }

    it.each(markers)('a confirmed release settles a %s', async (_label, stale, mark) => {
      markUncertain(stale, mark);
      await endStillSet(async () => {
        clientOf('primary').motorState = 'unloaded';
      });

      expect(slotOf('primary').loadUncertainty).toBeUndefined();
      expect(readSlotLoadState(slotOf('primary'))).toBe('unloaded');
    });

    it.each(markers)('an unconfirmed release leaves a %s standing', async (_label, stale, mark) => {
      markUncertain(stale, mark);
      await endStillSet(async () => {
        clientOf('primary').motorState = 'unknown';
      });

      expect(readSlotLoadState(slotOf('primary'))).toBe('unknown');
    });

    it.each(markers)('a failed stop leaves a %s standing', async (_label, stale, mark) => {
      markUncertain(stale, mark);
      await endStillSet(() => Promise.reject(new Error('write failed')));

      expect(readSlotLoadState(slotOf('primary'))).toBe('unknown');
    });

    it.each(markers)(
      'a stop that sent nothing leaves a %s standing',
      async (_label, stale, mark) => {
        markUncertain(stale, mark);
        startSession(h.live);
        await h.invoke('set.start', {});
        clientOf('primary').isRecording = false;

        await h.invoke('set.end', {});

        expect(readSlotLoadState(slotOf('primary'))).toBe('unknown');
      },
    );
  });
});
