// Unit tests for src/tools/session-tools.ts.
//
// Covers the `session.start` / `session.end` lifecycle handlers:
//   * SESSION_ALREADY_ACTIVE guard (EC-14)
//   * EXERCISE_NOT_FOUND when an unknown id is supplied (AC-21 case 5)
//   * INVALID_INPUT when neither id nor name is given (AC-21 case 4)
//   * "exerciseId wins over exerciseName" rule (AC-21 case 1, R21)
//   * Force-end of an active set on session.end with partialReason='session_end'
//     (EC-06)
//   * session.end clears live state and writes endedAt to the store row
//
// The MCP `RegisteredTool` is faked with the minimum surface that
// `registerSessionTools` actually consumes (`update({ callback })`); the
// real SDK is mocked so the static import chain doesn't pull native peers.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Rep } from '@voltras/workout-analytics';
import type { LiveState as LiveStateType } from '../../state/live-state.js';
import type { ServerState } from '../../state/server-state.js';
import {
  blockForSlowSave,
  feedFrames,
  feedStillCable,
  sendFrames,
} from '../../state/__tests__/fixtures/cable-frames.js';
import type { SessionStore, StoredSession, StoredSet } from '../../store/types.js';
import type { Exercise, ExerciseService } from '../../exercises/exercise-service.js';
import { MUSCLE_MAP_VERSION } from '../../exercises/muscle-map.js';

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
const { writeSessionOutbox } = await import('../../integrations/truecoach/outbox.js');
const { registerSessionTools } = await import('../session-tools.js');
const { ModeRevertGuard } = await import('../../state/mode-revert-guard.js');

interface FakeRegisteredTool {
  callback?: (args: unknown, extra?: unknown) => Promise<unknown>;
  update(updates: { callback: (args: unknown, extra?: unknown) => Promise<unknown> }): void;
  remove(): void;
}

interface FakeServer {
  // unused — registerSessionTools uses placeholders, not server.tool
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
  getSetsForSession: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
} {
  return {
    putSession: vi.fn(async () => {}),
    putSet: vi.fn(async () => {}),
    getSession: vi.fn(async () => undefined),
    getSet: vi.fn(async () => undefined),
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
    listAdvisoryDecisions: vi.fn(async () => []),
    getPlannedExercisesForTemplate: vi.fn(async () => []),
    putProgramAssignment: vi.fn(async () => {}),
    getAssignmentsForSession: vi.fn(async () => []),
    getAssignmentsForTemplate: vi.fn(async () => []),
    getTrainingProfile: vi.fn(async () => undefined),
    close: vi.fn(async () => {}),
  };
}

function makeExercises(known: Record<string, Exercise>): ExerciseService {
  return {
    search: vi.fn((q: string) =>
      Object.values(known).filter((e) => e.name.toLowerCase().includes(q.toLowerCase())),
    ),
    getById: vi.fn((id: string) => known[id]),
  } as unknown as ExerciseService;
}

const BENCH: Exercise = {
  id: 'bench-press',
  name: 'Bench Press',
  muscleGroups: ['chest'],
  movementPattern: 'push',
  exerciseType: 'compound',
  equipment: [{ name: 'barbell', category: 'free-weight' }],
  cableEquivalent: false,
  qualityScore: 100,
};

const SQUAT: Exercise = {
  id: 'back-squat',
  name: 'Back Squat',
  muscleGroups: ['quads'],
  movementPattern: 'squat',
  exerciseType: 'compound',
  equipment: [{ name: 'barbell', category: 'free-weight' }],
  cableEquivalent: false,
  qualityScore: 100,
};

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

const TOOL_NAMES = [
  'session.start',
  'session.end',
  'session.checkin',
  'session.set_exercise',
  'session.set_lifter',
  'session.list',
  'session.get',
  'session.mark_kind',
  'session.review_list',
];

interface PublishedEvent {
  content: string;
  meta: Record<string, string>;
}

interface Harness {
  state: ServerState;
  invoke: (
    name: string,
    args: unknown,
  ) => Promise<{ content: { text: string }[]; isError?: boolean }>;
  store: ReturnType<typeof makeStore>;
  exercises: ExerciseService;
  live: LiveStateType;
  /** Mock for the slot client's motor-disengage call (`slot.client.endSet`). */
  clientEndSet: ReturnType<typeof vi.fn>;
  /** Spy on the idle watchdog's per-set cancel. */
  setWatchdogCancel: ReturnType<typeof vi.fn>;
  /** The `state.setStartDeviceSnapshots` map, seedable per test. */
  setStartDeviceSnapshots: Map<string, unknown>;
  /** Every channel event published during the invocation, in order. */
  published: PublishedEvent[];
}

function setup(): Harness {
  const live = new LiveState();
  const store = makeStore();
  const exercises = makeExercises({ 'bench-press': BENCH, 'back-squat': SQUAT });
  // VMCP-02.50: session.end now routes an open set through the shared
  // `finalizeSet`, which touches the slot client, the idle watchdog, the
  // start-snapshot map, the channel publisher, and the rest-timer registry.
  // The harness supplies just enough of each for the delegation to run.
  const clientEndSet = vi.fn(async () => {});
  const slots = new Map();
  slots.set('primary', {
    slotId: 'primary',
    client: { endSet: clientEndSet } as never,
    live,
    modeRevertGuard: new ModeRevertGuard(),
  });
  const published: PublishedEvent[] = [];
  const slotPublisher: {
    publish: (e: PublishedEvent) => void;
    forSlot: () => typeof slotPublisher;
  } = {
    publish: (e: PublishedEvent) => {
      published.push(e);
    },
    forSlot: () => slotPublisher,
  };
  const setWatchdogCancel = vi.fn();
  const setStartDeviceSnapshots = new Map<string, unknown>();
  const state = {
    config: {} as never,
    manager: {} as never,
    slots,
    store,
    exercises,
    setWatchdog: {
      register: vi.fn(),
      reset: vi.fn(),
      cancel: setWatchdogCancel,
      has: vi.fn(() => false),
    },
    restTimers: { start: vi.fn(), cancel: vi.fn(), dispose: vi.fn(), has: vi.fn(() => false) },
    lease: { isLoanOver: () => false },
    setStartDeviceSnapshots,
    lastSetEndedAtMs: new Map(),
    channels: { forSlot: () => slotPublisher },
    // VMCP-04.08: finalizeSet resolves the persisted `side` through the
    // bindings store. Nothing here binds a device, so an empty store is
    // enough and every set is written side-unknown; the real-store
    // resolution is covered in set-tools.test.ts.
    slotBindings: { get: () => null },
  } as unknown as ServerState;
  const { placeholders, invokers } = makeFakePlaceholders(TOOL_NAMES);
  const server = { tool: vi.fn() } as unknown as FakeServer;
  registerSessionTools(
    server as unknown as Parameters<typeof registerSessionTools>[0],
    state,
    placeholders as unknown as Parameters<typeof registerSessionTools>[2],
  );
  return {
    state,
    invoke: (name, args) => invokers[name](args),
    store,
    exercises,
    live,
    clientEndSet,
    setWatchdogCancel,
    setStartDeviceSnapshots,
    lastSetEndedAtMs: new Map(),
    published,
  };
}

function parseResult(r: { content: { text: string }[] }): unknown {
  return JSON.parse(r.content[0].text);
}

describe('session.start', () => {
  let h: Harness;
  beforeEach(() => {
    h = setup();
  });

  it('creates a session when given a known exerciseId', async () => {
    const r = await h.invoke('session.start', { exerciseId: 'bench-press' });
    expect(r.isError).toBeUndefined();
    const body = parseResult(r) as { sessionId: string };
    expect(typeof body.sessionId).toBe('string');
    expect(body.sessionId.length).toBeGreaterThan(0);

    expect(h.live.session?.sessionId).toBe(body.sessionId);
    expect(h.live.session?.exerciseId).toBe('bench-press');
    expect(h.live.session?.exerciseName).toBeUndefined();
    expect(h.store.putSession).toHaveBeenCalledTimes(1);
    const stored = h.store.putSession.mock.calls[0][0] as StoredSession;
    expect(stored.id).toBe(body.sessionId);
    expect(stored.exerciseId).toBe('bench-press');
    expect(stored.exerciseName).toBeUndefined();
    expect(stored.endedAt).toBeUndefined();
  });

  // VW-489. Marking is the exception, not the rule: a session someone started on
  // purpose is training, so nobody has to answer a question to get counted.
  it('stamps a new session training by default', async () => {
    await h.invoke('session.start', { exerciseId: 'bench-press' });
    const stored = h.store.putSession.mock.calls[0][0] as StoredSession;
    expect(stored.kind).toBe('training');
  });

  it('takes an explicit test kind from the caller', async () => {
    await h.invoke('session.start', { exerciseId: 'bench-press', kind: 'test' });
    const stored = h.store.putSession.mock.calls[0][0] as StoredSession;
    expect(stored.kind).toBe('test');
  });

  it('forces test under the mock adapter, whatever the caller asked for', async () => {
    (h.state as { config: unknown }).config = { adapter: 'mock' };
    await h.invoke('session.start', { exerciseId: 'bench-press', kind: 'training' });
    const stored = h.store.putSession.mock.calls[0][0] as StoredSession;
    expect(stored.kind).toBe('test');
  });

  it('stamps the started session with MUSCLE_MAP_VERSION (VW-328)', async () => {
    await h.invoke('session.start', { exerciseId: 'bench-press' });
    const stored = h.store.putSession.mock.calls[0][0] as StoredSession;
    expect(stored.catalogVersion).toBe(MUSCLE_MAP_VERSION);
  });

  it('returns SESSION_ALREADY_ACTIVE while a session is active (EC-14)', async () => {
    await h.invoke('session.start', { exerciseId: 'bench-press' });
    h.store.putSession.mockClear();

    const r = await h.invoke('session.start', { exerciseId: 'bench-press' });
    expect(r.isError).toBe(true);
    expect((parseResult(r) as { code: string }).code).toBe('SESSION_ALREADY_ACTIVE');
    expect(h.store.putSession).not.toHaveBeenCalled();
  });

  it('returns EXERCISE_NOT_FOUND when the id is unknown (AC-21 case 5)', async () => {
    const r = await h.invoke('session.start', { exerciseId: 'does-not-exist' });
    expect(r.isError).toBe(true);
    expect((parseResult(r) as { code: string }).code).toBe('EXERCISE_NOT_FOUND');
    expect(h.live.session).toBeUndefined();
    expect(h.store.putSession).not.toHaveBeenCalled();
  });

  it('returns INVALID_INPUT when neither field is given (AC-21 case 4)', async () => {
    const r = await h.invoke('session.start', {});
    expect(r.isError).toBe(true);
    expect((parseResult(r) as { code: string }).code).toBe('INVALID_INPUT');
    expect(h.live.session).toBeUndefined();
  });

  it('drops exerciseName when both are provided (AC-21 case 1, R21)', async () => {
    const r = await h.invoke('session.start', {
      exerciseId: 'bench-press',
      exerciseName: 'free text fallback',
    });
    expect(r.isError).toBeUndefined();
    expect(h.live.session?.exerciseId).toBe('bench-press');
    expect(h.live.session?.exerciseName).toBeUndefined();
    const stored = h.store.putSession.mock.calls[0][0] as StoredSession;
    expect(stored.exerciseId).toBe('bench-press');
    expect(stored.exerciseName).toBeUndefined();
  });

  it('persists exerciseName when only the name is supplied (AC-21 case 3)', async () => {
    const r = await h.invoke('session.start', { exerciseName: 'something custom' });
    expect(r.isError).toBeUndefined();
    expect(h.live.session?.exerciseId).toBeUndefined();
    expect(h.live.session?.exerciseName).toBe('something custom');
    const stored = h.store.putSession.mock.calls[0][0] as StoredSession;
    expect(stored.exerciseId).toBeUndefined();
    expect(stored.exerciseName).toBe('something custom');
  });

  // ── Bug 22 — Mode-revert guard arming on session.start ─────────────────
  it('arms the slot mode-revert guard with the current device training mode', async () => {
    h.live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'Rowing' });
    const slot = h.state.slots.get('primary')!;

    await h.invoke('session.start', { exerciseName: 'Row' });

    // Direct guard inspection: a settings_update reporting a different
    // mode within the window should now latch.
    (
      slot as never as { modeRevertGuard: { onSettingsUpdate: (m: number) => void } }
    ).modeRevertGuard.onSettingsUpdate(1); // WT
    expect(
      (
        slot as never as { modeRevertGuard: { isAborted: () => boolean } }
      ).modeRevertGuard.isAborted(),
    ).toBe(true);
  });

  // ── VMCP-02.11 — verboseIdleReps opt-in plumbing ──────────────────────
  it('defaults verboseIdleReps to undefined (= batched summary)', async () => {
    const r = await h.invoke('session.start', { exerciseName: 'Test' });
    expect(r.isError).toBeUndefined();
    expect(h.live.session?.verboseIdleReps).toBeUndefined();
  });

  it('persists verboseIdleReps=true on the active session when requested', async () => {
    const r = await h.invoke('session.start', {
      exerciseName: 'Test',
      verboseIdleReps: true,
    });
    expect(r.isError).toBeUndefined();
    expect(h.live.session?.verboseIdleReps).toBe(true);
  });

  it('omits verboseIdleReps from the active session when explicitly false', async () => {
    const r = await h.invoke('session.start', {
      exerciseName: 'Test',
      verboseIdleReps: false,
    });
    expect(r.isError).toBeUndefined();
    // We intentionally only set the field when explicitly true so that the
    // default + explicit-false paths converge on the same downstream check
    // (`session?.verboseIdleReps === true`).
    expect(h.live.session?.verboseIdleReps).toBeUndefined();
  });

  it('persists preSessionCarbs on the stored session row when given', async () => {
    const r = await h.invoke('session.start', {
      exerciseName: 'Test',
      preSessionCarbs: { level: 'high', hoursSinceLastMeal: 2 },
    });
    expect(r.isError).toBeUndefined();
    const stored = h.store.putSession.mock.calls[0][0] as StoredSession;
    expect(stored.preSessionCarbs).toEqual({ level: 'high', hoursSinceLastMeal: 2 });
    expect(h.live.session?.preSessionCarbs).toEqual({ level: 'high', hoursSinceLastMeal: 2 });
  });

  it('leaves preSessionCarbs absent (never defaulted) when omitted', async () => {
    const r = await h.invoke('session.start', { exerciseName: 'Test' });
    expect(r.isError).toBeUndefined();
    const stored = h.store.putSession.mock.calls[0][0] as StoredSession;
    expect(stored.preSessionCarbs).toBeUndefined();
    expect('preSessionCarbs' in stored).toBe(false);
  });

  it('rejects a preSessionCarbs.level outside low/normal/high with INVALID_INPUT', async () => {
    const r = await h.invoke('session.start', {
      exerciseName: 'Test',
      preSessionCarbs: { level: 'medium' },
    });
    expect(r.isError).toBe(true);
    expect((parseResult(r) as { code: string }).code).toBe('INVALID_INPUT');
  });

  it('does NOT arm the guard when the device has no recognised training mode', async () => {
    // Fresh device: applySettings has not run yet, so trainingMode is undefined.
    const slot = h.state.slots.get('primary')!;
    await h.invoke('session.start', { exerciseName: 'Test' });

    // No requested mode in flight → settings_update does not latch.
    (
      slot as never as { modeRevertGuard: { onSettingsUpdate: (m: number) => void } }
    ).modeRevertGuard.onSettingsUpdate(1);
    expect(
      (
        slot as never as { modeRevertGuard: { isAborted: () => boolean } }
      ).modeRevertGuard.isAborted(),
    ).toBe(false);
  });

  // ── VMCP-02.72 — latch clears on the session boundary ──────────────────
  it('clears a latched mode-revert abort left over from a prior session', async () => {
    h.live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'WeightTraining' });
    const slot = h.state.slots.get('primary')!;
    const guard = (slot as never as { modeRevertGuard: ModeRevertGuard }).modeRevertGuard;

    // Simulate a stale latch: a prior session armed Damper, the device reported
    // WeightTraining inside the window → abort latched. session.start requires
    // no active session, so this latch is always from a prior cycle.
    guard.arm(4 as never); // Damper
    guard.onSettingsUpdate(1 as never); // WT within window → latches
    expect(guard.isAborted()).toBe(true);

    await h.invoke('session.start', { exerciseName: 'Test' });

    // The new session must not inherit the prior abort (the error text tells
    // the user a session cycle recovers — it now actually does).
    expect(guard.isAborted()).toBe(false);
  });
});

describe('session.end', () => {
  let h: Harness;
  beforeEach(() => {
    h = setup();
  });

  it('returns NO_ACTIVE_SESSION when none is active', async () => {
    const r = await h.invoke('session.end', {});
    expect(r.isError).toBe(true);
    expect((parseResult(r) as { code: string }).code).toBe('NO_ACTIVE_SESSION');
  });

  // VW-1312: the session row is a second save between the release request and the answer.
  it.each([
    ['says nothing of the data while the unit keeps sending', true],
    ['reports a stream that stopped during the save', false],
  ])('%s, after a slow save of the session', async (_name, keepsSending) => {
    const slot = h.state.slots.get('primary')!;
    Object.assign(slot.client, { isConnected: true, isRecording: true });
    await h.invoke('session.start', { exerciseName: 'Test' });
    h.live.startSet({
      setId: 'slow-save',
      sessionId: h.live.session!.sessionId,
      startedAt: new Date().toISOString(),
      reps: [],
      status: 'active',
    });
    feedFrames(h.state, slot, { velocityMps: 0.6, durationMs: 1000 });
    let stopSending = (): void => undefined;
    h.store.putSession.mockImplementationOnce(async () => {
      if (keepsSending) stopSending = sendFrames(h.state, slot);
      blockForSlowSave(h.state, slot, { blockMs: 1200, queuedFrames: 6 });
    });

    const body = parseResult(await h.invoke('session.end', {})) as Record<string, unknown>;
    stopSending();

    expect(body).toMatchObject({ ok: true, motor_stop: 'pending_until_still' });
    expect(/No movement data is arriving/.test(String(body.motor_stop_note))).toBe(!keepsSending);
  });

  // ── VMCP-02.72 — latch clears on the session boundary ──────────────────
  it('clears a latched mode-revert abort on session.end', async () => {
    h.live.applySettings({ connected: true, weightLbs: 100, trainingMode: 'WeightTraining' });
    const slot = h.state.slots.get('primary')!;
    const guard = (slot as never as { modeRevertGuard: ModeRevertGuard }).modeRevertGuard;

    await h.invoke('session.start', { exerciseName: 'Test' });
    // Latch mid-session: guard was armed with WeightTraining at start; the
    // device reporting ResistanceBand inside the window latches the abort.
    guard.onSettingsUpdate(2 as never);
    expect(guard.isAborted()).toBe(true);

    await h.invoke('session.end', {});
    expect(guard.isAborted()).toBe(false);
  });

  it('force-ends an active set as partial with session_end reason (EC-06)', async () => {
    await h.invoke('session.start', { exerciseId: 'bench-press' });
    const sessionId = h.live.session!.sessionId;
    h.live.applySettings({
      connected: true,
      weightLbs: 95,
      trainingMode: 'WeightTraining',
    });
    h.live.startSet({
      setId: 'set-X',
      sessionId,
      startedAt: '2025-01-01T00:00:00.000Z',
      reps: [],
      status: 'active',
    });
    h.live.appendRep(makeRep(1));
    h.live.appendRep(makeRep(2));
    h.store.putSession.mockClear();

    const r = await h.invoke('session.end', {});
    expect(r.isError).toBeUndefined();

    expect(h.store.putSet).toHaveBeenCalledTimes(1);
    const persistedSet = h.store.putSet.mock.calls[0][0] as StoredSet;
    expect(persistedSet.partial).toBe(true);
    expect(persistedSet.partialReason).toBe('session_end');
    expect(persistedSet.reps.length).toBe(2);
    expect(persistedSet.id).toBe('set-X');
    expect(persistedSet.sessionId).toBe(sessionId);
    expect(persistedSet.trainingMode).toBe('WeightTraining');
    expect(persistedSet.weightLbs).toBe(95);

    expect(h.store.putSession).toHaveBeenCalledTimes(1);
    const finalRow = h.store.putSession.mock.calls[0][0] as StoredSession;
    expect(finalRow.id).toBe(sessionId);
    expect(typeof finalRow.endedAt).toBe('string');
    expect(finalRow.endedAt!.length).toBeGreaterThan(0);

    expect(h.live.session).toBeUndefined();
    expect(h.live.set).toBeUndefined();
  });

  it('clears live.session and writes endedAt to the persisted row', async () => {
    await h.invoke('session.start', { exerciseId: 'bench-press' });
    const sessionId = h.live.session!.sessionId;
    h.store.putSession.mockClear();

    const r = await h.invoke('session.end', {});
    expect(r.isError).toBeUndefined();
    expect(h.live.session).toBeUndefined();
    expect(h.store.putSession).toHaveBeenCalledTimes(1);
    const finalRow = h.store.putSession.mock.calls[0][0] as StoredSession;
    expect(finalRow.id).toBe(sessionId);
    expect(typeof finalRow.endedAt).toBe('string');
  });

  it('carries preSessionCarbs through the session.end re-put (VW-307)', async () => {
    await h.invoke('session.start', {
      exerciseId: 'bench-press',
      preSessionCarbs: { level: 'low' },
    });
    h.store.putSession.mockClear();

    const r = await h.invoke('session.end', {});
    expect(r.isError).toBeUndefined();
    const finalRow = h.store.putSession.mock.calls[0][0] as StoredSession;
    expect(finalRow.preSessionCarbs).toEqual({ level: 'low' });
  });

  // ── VMCP-02.50 — session.end's open-set cascade delegates to finalizeSet ──
  //
  // Opens a session + active set (2 reps) so `session.end` must force-close
  // the set. Each test asserts one of the behaviours the hand-rolled close
  // used to skip.
  async function openSessionWithActiveSet(): Promise<string> {
    await h.invoke('session.start', { exerciseId: 'bench-press' });
    const sessionId = h.live.session!.sessionId;
    h.live.applySettings({ connected: true, weightLbs: 95, trainingMode: 'WeightTraining' });
    h.live.startSet({
      setId: 'set-X',
      sessionId,
      startedAt: '2025-01-01T00:00:00.000Z',
      reps: [],
      status: 'active',
    });
    h.live.appendRep(makeRep(1));
    h.live.appendRep(makeRep(2));
    return sessionId;
  }

  it('disengages the motor when force-closing an open set (safety)', async () => {
    await openSessionWithActiveSet();
    feedStillCable(h.state, h.state.slots.get('primary')!);
    const r = await h.invoke('session.end', {});
    expect(r.isError).toBeUndefined();
    // The hand-rolled close never issued a motor stop — the cable stayed
    // loaded through session end. Delegating to finalizeSet fixes that.
    expect(h.clientEndSet).toHaveBeenCalledTimes(1);
  });

  it('clears the set-start device snapshot for the closed set', async () => {
    await openSessionWithActiveSet();
    h.setStartDeviceSnapshots.set('set-X', { weightLbs: 95, trainingMode: 'WeightTraining' });
    const r = await h.invoke('session.end', {});
    expect(r.isError).toBeUndefined();
    expect(h.setStartDeviceSnapshots.has('set-X')).toBe(false);
  });

  it('cancels the idle watchdog for the closed set', async () => {
    await openSessionWithActiveSet();
    const r = await h.invoke('session.end', {});
    expect(r.isError).toBeUndefined();
    expect(h.setWatchdogCancel).toHaveBeenCalledWith('set-X');
  });

  it('emits a set_ended channel event tagged session_end', async () => {
    await openSessionWithActiveSet();
    const r = await h.invoke('session.end', {});
    expect(r.isError).toBeUndefined();
    const setEnded = h.published.find((e) => e.meta.event_type === 'set_ended');
    expect(setEnded).toBeDefined();
    expect(setEnded!.meta.closed_by).toBe('session_end');
    expect(setEnded!.meta.partial_reason).toBe('session_end');
  });

  it('persists the START-of-set weight, not a mid-set change', async () => {
    const sessionId = await openSessionWithActiveSet();
    // Snapshot captured at set.start time = 95 lb.
    h.setStartDeviceSnapshots.set('set-X', { weightLbs: 95, trainingMode: 'WeightTraining' });
    // User bumps the device to 135 lb mid-set; the persisted row must still
    // reflect the load actually lifted (the start snapshot), not the drift.
    h.live.applySettings({ connected: true, weightLbs: 135, trainingMode: 'WeightTraining' });

    const r = await h.invoke('session.end', {});
    expect(r.isError).toBeUndefined();
    expect(h.store.putSet).toHaveBeenCalledTimes(1);
    const persistedSet = h.store.putSet.mock.calls[0][0] as StoredSet;
    expect(persistedSet.sessionId).toBe(sessionId);
    expect(persistedSet.weightLbs).toBe(95);
  });

  it('guard: session.end with NO open set runs no set cascade', async () => {
    await h.invoke('session.start', { exerciseId: 'bench-press' });
    const r = await h.invoke('session.end', {});
    expect(r.isError).toBeUndefined();
    // No set was open, so none of the finalize side effects should fire.
    expect(h.store.putSet).not.toHaveBeenCalled();
    expect(h.clientEndSet).not.toHaveBeenCalled();
    expect(h.published.find((e) => e.meta.event_type === 'set_ended')).toBeUndefined();
    // The session itself still closes normally.
    expect(h.live.session).toBeUndefined();
    expect(h.store.putSession).toHaveBeenCalled();
  });
});

// ── session.set_exercise (VMCP-01.72b) ──────────────────────────────────────

describe('session.set_exercise', () => {
  let h: Harness;
  beforeEach(() => {
    h = setup();
  });

  it('returns NO_ACTIVE_SESSION when no session is active', async () => {
    const r = await h.invoke('session.set_exercise', { exerciseId: 'back-squat' });
    expect(r.isError).toBe(true);
    expect((parseResult(r) as { code: string }).code).toBe('NO_ACTIVE_SESSION');
  });

  it('returns EXERCISE_NOT_FOUND when the id is unknown, leaving the pointer unchanged', async () => {
    await h.invoke('session.start', { exerciseId: 'bench-press' });
    const r = await h.invoke('session.set_exercise', { exerciseId: 'does-not-exist' });
    expect(r.isError).toBe(true);
    expect((parseResult(r) as { code: string }).code).toBe('EXERCISE_NOT_FOUND');
    expect(h.live.session?.exerciseId).toBe('bench-press');
  });

  it('returns INVALID_INPUT when neither field is given', async () => {
    await h.invoke('session.start', { exerciseId: 'bench-press' });
    const r = await h.invoke('session.set_exercise', {});
    expect(r.isError).toBe(true);
    expect((parseResult(r) as { code: string }).code).toBe('INVALID_INPUT');
  });

  it('repoints the session to a new exerciseId', async () => {
    await h.invoke('session.start', { exerciseId: 'bench-press' });
    const r = await h.invoke('session.set_exercise', { exerciseId: 'back-squat' });
    expect(r.isError).toBeUndefined();
    const body = parseResult(r) as {
      sessionId: string;
      exerciseId?: string;
      exerciseName?: string;
    };
    expect(body.exerciseId).toBe('back-squat');
    expect(body.exerciseName).toBeUndefined();
    expect(h.live.session?.exerciseId).toBe('back-squat');
    expect(h.live.session?.exerciseName).toBeUndefined();
  });

  it('drops exerciseName when both id and name are provided (R21, id wins)', async () => {
    await h.invoke('session.start', { exerciseId: 'bench-press' });
    const r = await h.invoke('session.set_exercise', {
      exerciseId: 'back-squat',
      exerciseName: 'Ignored Name',
    });
    expect(r.isError).toBeUndefined();
    expect(h.live.session?.exerciseId).toBe('back-squat');
    expect(h.live.session?.exerciseName).toBeUndefined();
  });

  it('accepts a free-text exerciseName and clears a prior exerciseId', async () => {
    await h.invoke('session.start', { exerciseId: 'bench-press' });
    const r = await h.invoke('session.set_exercise', { exerciseName: 'Cable Row' });
    expect(r.isError).toBeUndefined();
    expect(h.live.session?.exerciseId).toBeUndefined();
    expect(h.live.session?.exerciseName).toBe('Cable Row');
  });

  // ── S3: close the exerciseName bypass of the H2 (unattributed leniency) guard ──

  it('S3: a free-text exerciseName that exactly matches the catalog resolves to that id', async () => {
    await h.invoke('session.start', { exerciseId: 'bench-press' });
    // Catalog has 'back-squat' named 'Back Squat' — an exact (normalized)
    // name match should silently resolve to the id, same as passing it
    // directly, rather than leaving the pointer unattributed.
    const r = await h.invoke('session.set_exercise', { exerciseName: 'Back Squat' });
    expect(r.isError).toBeUndefined();
    const body = parseResult(r) as { exerciseId?: string; exerciseName?: string };
    expect(body.exerciseId).toBe('back-squat');
    expect(body.exerciseName).toBeUndefined();
    expect(h.live.session?.exerciseId).toBe('back-squat');
    expect(h.live.session?.exerciseName).toBeUndefined();
  });

  it('S3: an unresolvable name-only switch is REJECTED once the session already holds an attributed set', async () => {
    await h.invoke('session.start', { exerciseId: 'bench-press' });
    // Simulate a real, catalog-attributed set having closed in this
    // session — the scenario `scopeSessionSetsToExercise`'s multi-exercise
    // detection depends on being able to see.
    h.live.startSet({
      setId: 'set-bench-1',
      sessionId: h.live.session!.sessionId,
      startedAt: new Date().toISOString(),
      reps: [],
      status: 'active',
      exerciseId: 'bench-press',
    });
    h.live.endSet();

    const r = await h.invoke('session.set_exercise', { exerciseName: 'Good Morning' });
    expect(r.isError).toBe(true);
    expect((parseResult(r) as { code: string }).code).toBe('AMBIGUOUS_EXERCISE_SWITCH');
    // The pointer is unchanged on a rejected switch.
    expect(h.live.session?.exerciseId).toBe('bench-press');
  });

  it('S3: an unresolvable name-only switch is ALLOWED when the session has recorded no attributed set yet', async () => {
    // Session started with a catalog id but never actually recorded a set
    // under it — as far as the session's OWN sets show, it is still
    // single-exercise (vacuously), so the leniency this switch relies on
    // has nothing to disagree with yet.
    await h.invoke('session.start', { exerciseId: 'bench-press' });
    const r = await h.invoke('session.set_exercise', { exerciseName: 'Good Morning' });
    expect(r.isError).toBeUndefined();
    expect(h.live.session?.exerciseId).toBeUndefined();
    expect(h.live.session?.exerciseName).toBe('Good Morning');
  });

  it('does not write to the store directly (deferred persistence)', async () => {
    await h.invoke('session.start', { exerciseId: 'bench-press' });
    h.store.putSession.mockClear();
    const r = await h.invoke('session.set_exercise', { exerciseId: 'back-squat' });
    expect(r.isError).toBeUndefined();
    expect(h.store.putSession).not.toHaveBeenCalled();
  });

  it('the next session.end persists the LAST exercise set via session.set_exercise', async () => {
    await h.invoke('session.start', { exerciseId: 'bench-press' });
    await h.invoke('session.set_exercise', { exerciseId: 'back-squat' });
    h.store.putSession.mockClear();
    const r = await h.invoke('session.end', {});
    expect(r.isError).toBeUndefined();
    expect(h.store.putSession).toHaveBeenCalledTimes(1);
    const stored = h.store.putSession.mock.calls[0][0] as StoredSession;
    expect(stored.exerciseId).toBe('back-squat');
  });

  it('emits a session_exercise_changed channel event', async () => {
    await h.invoke('session.start', { exerciseId: 'bench-press' });
    const r = await h.invoke('session.set_exercise', { exerciseId: 'back-squat' });
    expect(r.isError).toBeUndefined();
    const changed = h.published.find((e) => e.meta.event_type === 'session_exercise_changed');
    expect(changed).toBeDefined();
    expect(changed!.meta.exercise_id).toBe('back-squat');
    const content = JSON.parse(changed!.content) as { previous_exercise_id: string | null };
    expect(content.previous_exercise_id).toBe('bench-press');
  });

  it('session.set_exercise does not mutate an already-installed ActiveSet.exerciseId in LiveState', async () => {
    // Narrow unit check on `setSessionExercise` alone: it must not touch
    // `live.set`. This does NOT prove the end-to-end persisted-attribution
    // claim (that requires going through the real `set.start` snapshot
    // write and `set.end`'s `finalizeSet` → `buildSetCapture` persist path,
    // neither of which is wired in this harness) — see the mutation-tested
    // end-to-end coverage in `session-set-exercise-e2e.test.ts`.
    const startResult = await h.invoke('session.start', { exerciseId: 'bench-press' });
    const { sessionId } = parseResult(startResult) as { sessionId: string };
    // Mirror set.start's own exercise-snapshot logic (VMCP-01.72b,
    // set-tools.ts) without going through that tool's registration, which
    // isn't wired in this harness.
    h.live.startSet({
      setId: 'set-X',
      sessionId,
      startedAt: new Date().toISOString(),
      reps: [],
      status: 'active',
      ...(h.live.session?.exerciseId !== undefined
        ? { exerciseId: h.live.session.exerciseId }
        : {}),
    });

    await h.invoke('session.set_exercise', { exerciseId: 'back-squat' });

    // The already-open set kept its start-time snapshot...
    expect(h.live.set?.exerciseId).toBe('bench-press');
    // ...while the session's pointer for the NEXT set has moved.
    expect(h.live.session?.exerciseId).toBe('back-squat');
  });
});

// ── session.list detail enum ────────────────────────────────────────────────

function makeStoredSet(
  id: string,
  sessionId: string,
  overrides: Partial<StoredSet> = {},
): StoredSet {
  return {
    id,
    sessionId,
    startedAt: '2025-01-01T10:00:00.000Z',
    endedAt: '2025-01-01T10:30:00.000Z',
    partial: false,
    trainingMode: 'WeightTraining',
    weightLbs: 135,
    reps: [
      {
        id: `rep-${id}`,
        setId: id,
        index: 0,
        repNumber: 1,
        concentric: {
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
        },
        eccentric: {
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
        },
      },
    ],
    ...overrides,
  };
}

describe('session.get pace for a finished session', () => {
  it('uses endedAt as the clock and reports a final state', async () => {
    const h = setup();
    const session: StoredSession = {
      id: 'sess-pace',
      startedAt: '2025-01-01T10:00:00.000Z',
      endedAt: '2025-01-01T12:00:00.000Z',
    };
    h.store.getSession.mockResolvedValueOnce(session);
    (h.store as Record<string, unknown>).getSelfReportsForSession = vi.fn(async () => []);
    h.store.getSetsForSession.mockResolvedValueOnce([
      makeStoredSet('s1', 'sess-pace', { exerciseId: 'bench-press' }),
    ]);
    h.store.getAssignmentsForSession.mockResolvedValueOnce([
      {
        id: 'asg-1',
        sessionId: 'sess-pace',
        workoutTemplateId: 't1',
        assignedAt: '2025-01-01T10:00:00.000Z',
      },
    ]);
    h.store.getPlannedExercisesForTemplate.mockResolvedValueOnce([
      {
        id: 'pe1',
        workoutTemplateId: 't1',
        exerciseId: 'bench-press',
        orderIndex: 0,
        targetSets: 3,
      },
    ]);

    const body = parseResult(await h.invoke('session.get', { id: 'sess-pace' })) as {
      sessionPace: { state: string; elapsedMinutes: number; slipMinutes: number };
    };

    expect(body.sessionPace.elapsedMinutes).toBe(120);
    expect(body.sessionPace.state).toBe('behind');
    expect(body.sessionPace.slipMinutes).toBeGreaterThan(0);
  });
});

describe('session.get pace for an in-progress session', () => {
  async function getPace(endedAt: string | undefined, streaming: boolean) {
    const h = setup();
    const session: StoredSession = {
      id: 'sess-live',
      startedAt: '2025-01-01T10:00:00.000Z',
      ...(endedAt !== undefined ? { endedAt } : {}),
    };
    const live = h.state.slots.get('primary')!.live;
    vi.spyOn(live, 'session', 'get').mockReturnValue({ sessionId: 'sess-live' } as never);
    vi.spyOn(live, 'snapshotSet').mockReturnValue(
      streaming ? ({ setId: 'live-1' } as never) : undefined,
    );
    h.store.getSession.mockResolvedValueOnce(session);
    (h.store as Record<string, unknown>).getSelfReportsForSession = vi.fn(async () => []);
    h.store.getSetsForSession.mockResolvedValueOnce([]);
    h.store.getAssignmentsForSession.mockResolvedValueOnce([
      {
        id: 'asg-1',
        sessionId: 'sess-live',
        workoutTemplateId: 't1',
        assignedAt: '2025-01-01T10:00:00.000Z',
      },
    ]);
    h.store.getPlannedExercisesForTemplate.mockResolvedValueOnce([
      {
        id: 'pe1',
        workoutTemplateId: 't1',
        exerciseId: 'bench-press',
        orderIndex: 0,
        targetSets: 3,
      },
    ]);
    const body = parseResult(await h.invoke('session.get', { id: 'sess-live' })) as {
      sessionPace: { state: string; slipMinutes: number };
    };
    return body.sessionPace;
  }

  it('reports a non-idle state while the first set is streaming', async () => {
    const pace = await getPace(undefined, true);

    expect(pace.state).toBe('on_pace');
    expect(pace.slipMinutes).toBe(0);
  });

  it('stays idle before any set has started', async () => {
    const pace = await getPace(undefined, false);

    expect(pace.state).toBe('idle');
  });

  it('ignores a set still open on the slot once the session has ended', async () => {
    const pace = await getPace('2025-01-01T11:00:00.000Z', true);

    expect(pace.state).toBe('idle');
  });
});

describe('session.list', () => {
  let h: Harness;
  beforeEach(() => {
    h = setup();
  });

  it('defaults to detail=summary and returns aggregate fields', async () => {
    const session: StoredSession = {
      id: 'sess-1',
      startedAt: '2025-01-01T10:00:00.000Z',
      endedAt: '2025-01-01T11:00:00.000Z',
    };
    const set = makeStoredSet('set-1', 'sess-1', { weightLbs: 135 });
    h.store.listSessions.mockResolvedValueOnce([session]);
    h.store.getSetsForSession.mockResolvedValueOnce([set]);

    const r = await h.invoke('session.list', {});
    expect(r.isError).toBeUndefined();
    const body = parseResult(r) as Array<Record<string, unknown>>;
    expect(body).toHaveLength(1);
    const entry = body[0];

    // Existing session fields preserved
    expect(entry.id).toBe('sess-1');
    expect(entry.startedAt).toBe('2025-01-01T10:00:00.000Z');

    // New aggregate fields present
    expect(entry.setCount).toBe(1);
    expect(entry.totalReps).toBe(1);
    expect(entry.topWeightLbs).toBe(135);
    expect(entry.trainingModes).toEqual(['WeightTraining']);
    expect(typeof entry.totalDurationMs).toBe('number');

    // Sets array must NOT be present in summary tier
    expect(entry.sets).toBeUndefined();
  });

  it('calls getSetsForSession for each listed session (N+1)', async () => {
    const sessions: StoredSession[] = [
      { id: 'sess-a', startedAt: '2025-01-01T10:00:00.000Z' },
      { id: 'sess-b', startedAt: '2025-01-02T10:00:00.000Z' },
    ];
    h.store.listSessions.mockResolvedValueOnce(sessions);
    h.store.getSetsForSession
      .mockResolvedValueOnce([makeStoredSet('s1', 'sess-a')])
      .mockResolvedValueOnce([]);

    await h.invoke('session.list', {});
    expect(h.store.getSetsForSession).toHaveBeenCalledTimes(2);
  });

  it('detail=summary does not include sets array', async () => {
    const session: StoredSession = { id: 'sess-1', startedAt: '2025-01-01T10:00:00.000Z' };
    h.store.listSessions.mockResolvedValueOnce([session]);
    h.store.getSetsForSession.mockResolvedValueOnce([makeStoredSet('s1', 'sess-1')]);

    const r = await h.invoke('session.list', { detail: 'summary' });
    const body = parseResult(r) as Array<Record<string, unknown>>;
    expect(body[0].sets).toBeUndefined();
  });

  it('detail=full includes sets array with reps', async () => {
    const session: StoredSession = { id: 'sess-1', startedAt: '2025-01-01T10:00:00.000Z' };
    const set = makeStoredSet('s1', 'sess-1');
    h.store.listSessions.mockResolvedValueOnce([session]);
    h.store.getSetsForSession.mockResolvedValueOnce([set]);

    const r = await h.invoke('session.list', { detail: 'full' });
    expect(r.isError).toBeUndefined();
    const body = parseResult(r) as Array<Record<string, unknown>>;
    expect(body[0].sets).toBeDefined();
    expect(Array.isArray(body[0].sets)).toBe(true);
    const sets = body[0].sets as Array<Record<string, unknown>>;
    expect(sets).toHaveLength(1);
    expect(sets[0].id).toBe('s1');
    expect(Array.isArray(sets[0].reps)).toBe(true);
  });

  it('detail=full also includes summary aggregate fields', async () => {
    const session: StoredSession = {
      id: 'sess-1',
      startedAt: '2025-01-01T10:00:00.000Z',
      endedAt: '2025-01-01T11:00:00.000Z',
    };
    const set = makeStoredSet('s1', 'sess-1', { weightLbs: 200 });
    h.store.listSessions.mockResolvedValueOnce([session]);
    h.store.getSetsForSession.mockResolvedValueOnce([set]);

    const r = await h.invoke('session.list', { detail: 'full' });
    const body = parseResult(r) as Array<Record<string, unknown>>;
    const entry = body[0];
    expect(entry.setCount).toBe(1);
    expect(entry.totalReps).toBe(1);
    expect(entry.topWeightLbs).toBe(200);
  });

  it('returns INVALID_INPUT for an unknown detail value', async () => {
    const r = await h.invoke('session.list', { detail: 'bogus' });
    expect(r.isError).toBe(true);
    expect((parseResult(r) as { code: string }).code).toBe('INVALID_INPUT');
  });

  it('empty session list returns empty array', async () => {
    h.store.listSessions.mockResolvedValueOnce([]);
    const r = await h.invoke('session.list', {});
    expect(r.isError).toBeUndefined();
    expect(parseResult(r)).toEqual([]);
  });
});

// ── Coach-results outbox on session.end ─────────────────────────────────────
//
// The rendering itself is covered by report-tools.test.ts and the writer's own
// skip conditions by integrations/truecoach/__tests__/outbox.test.ts. What is
// specific to this file is the WIRING: that `session.end` runs `afterSessionEnd`
// after the session row lands, and that a failure there cannot fail the close.
describe('session.end coach-results outbox', () => {
  let h: Harness;
  let dir: string;

  beforeEach(() => {
    h = setup();
    dir = mkdtempSync(join(tmpdir(), 'vmcp-session-outbox-'));
    // The default harness config is empty; the outbox reads these two keys.
    (h.state as { config: unknown }).config = {
      adapter: 'node',
      trueCoachOutbox: 'on',
      trueCoachOutboxDir: dir,
    };
    h.state.afterSessionEnd = [writeSessionOutbox];
    // The writer re-reads the session it just persisted.
    let saved: StoredSession | undefined;
    h.store.putSession.mockImplementation((s: StoredSession) => {
      saved = s;
      return Promise.resolve();
    });
    h.store.getSession.mockImplementation(() => Promise.resolve(saved));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('writes the ended session to the outbox', async () => {
    // Arrange
    await h.invoke('session.start', { exerciseId: 'bench-press' });
    const sessionId = h.live.session!.sessionId;
    h.store.getSetsForSession.mockResolvedValue([
      makeStoredSet('s1', sessionId, {
        weightLbs: 170,
        firmwareRepCount: 12,
        exerciseId: 'bench-press',
      }),
    ]);

    // Act
    const r = await h.invoke('session.end', {});

    // Assert
    expect(r.isError).toBeUndefined();
    const payload = JSON.parse(readFileSync(join(dir, 'pending', `${sessionId}.json`), 'utf8')) as {
      endedAt: string;
      generatedAt: string;
      exercises: { result: string }[];
    };
    expect(payload.exercises[0]?.result).toBe('170 lb x 12');
    expect(new Date(payload.generatedAt).getTime()).toBeGreaterThanOrEqual(
      new Date(payload.endedAt).getTime(),
    );
  });

  it('still ends the session when a step throws, and runs the next one', async () => {
    const calls: string[] = [];
    h.state.afterSessionEnd = [
      () => {
        throw new Error('synthetic failure');
      },
      () => Promise.reject(new Error('synthetic failure')),
      (state, id) => {
        calls.push(`${id} after ${String(h.store.putSession.mock.calls.length)} saves`);
        return Promise.resolve(void state);
      },
    ];
    await h.invoke('session.start', { exerciseId: 'bench-press' });
    const sessionId = h.live.session!.sessionId;
    const savesAtStart = h.store.putSession.mock.calls.length;

    const r = await h.invoke('session.end', {});

    expect(r.isError).toBeFalsy();
    expect(h.live.session).toBeUndefined();
    expect(calls).toEqual([`${sessionId} after ${String(savesAtStart + 1)} saves`]);
  });

  it('still ends the session when the outbox write fails', async () => {
    // Arrange: an outbox root that is a regular file, so the write fails.
    const asFile = join(dir, 'not-a-directory');
    writeFileSync(asFile, 'occupied');
    (h.state.config as { trueCoachOutboxDir: string }).trueCoachOutboxDir = asFile;
    await h.invoke('session.start', { exerciseId: 'bench-press' });
    const sessionId = h.live.session!.sessionId;
    h.store.getSetsForSession.mockResolvedValue([
      makeStoredSet('s1', sessionId, {
        weightLbs: 170,
        firmwareRepCount: 12,
        exerciseId: 'bench-press',
      }),
    ]);

    // Act
    const r = await h.invoke('session.end', {});

    // Assert
    expect(r.isError).toBeUndefined();
    expect(h.live.session).toBeUndefined();
  });
});
