// Unit tests for auto-arm (VW-164) — the bridge opening a set on the first
// idle rep of an open session, and the inactivity safety net honouring a
// set's own `watch.inactivityTimeoutMs`.
//
// Frame phase values mirror the SDK's `MovementPhase` enum (numeric):
//   0 = IDLE, 1 = CONCENTRIC, 3 = ECCENTRIC. An ECC → CONC transition closes
// the previous rep, which is what triggers the arm.

import { describe, expect, it, beforeEach, vi } from 'vitest';
import type { Mock } from 'vitest';

vi.mock('@voltras/node-sdk', () => ({
  VoltraSDKError: class VoltraSDKError extends Error {},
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
    1: 'Weight Training',
    2: 'Resistance Band',
    3: 'Rowing',
    4: 'Damper',
    6: 'Custom Curves',
    7: 'Isokinetic',
    8: 'Isometric',
  },
}));

const { LiveState } = await import('../live-state.js');
type LiveStateT = InstanceType<typeof LiveState>;
const { wireBridgeForSlot } = await import('../event-bridge.js');
const { SetWatchdog } = await import('../set-watchdog.js');
const { ModeRevertGuard } = await import('../mode-revert-guard.js');
const { CoercionWatch } = await import('../coercion-watch.js');
const { RestTimerRegistry } = await import('../rest-timer.js');
const { registerSetTools } = await import('../../tools/set-tools.js');
const { onSetStarted } = await import('../set-start-seam.js');
const analytics = await import('@voltras/workout-analytics');
const { SEED_CABLE_EXERCISES } = await import('../../exercises/seed-catalog.js');

interface FakeChannels {
  publish: Mock<(event: { content: string; meta: Record<string, string> }) => void>;
  forSlot: Mock<(slotId: string) => FakeChannels>;
}

function makeFakeChannels(): FakeChannels {
  const channels = {
    publish: vi.fn() as FakeChannels['publish'],
    forSlot: vi.fn() as FakeChannels['forSlot'],
  } as FakeChannels;
  channels.forSlot.mockImplementation((slotId: string) => {
    const scoped: FakeChannels = {
      publish: vi.fn((event) => {
        channels.publish({ content: event.content, meta: { slot: slotId, ...event.meta } });
      }) as FakeChannels['publish'],
      forSlot: vi.fn(),
    };
    scoped.forSlot.mockImplementation((nextSlotId) => makeFakeChannels().forSlot(nextSlotId));
    return scoped;
  });
  return channels;
}

function makeFakeClient() {
  let frameCb: (frame: unknown) => void = () => undefined;
  let settingsCb: (settings: unknown) => void = () => undefined;
  return {
    onFrame: vi.fn((l: (f: unknown) => void) => {
      frameCb = l;
      return () => undefined;
    }),
    onPerRep: vi.fn(() => () => undefined),
    onInProgress: vi.fn(() => () => undefined),
    onSummary: vi.fn(() => () => undefined),
    onSetSummary: vi.fn(() => () => undefined),
    onSettingsUpdate: vi.fn((l: (s: unknown) => void) => {
      settingsCb = l;
      return () => undefined;
    }),
    onConnectionStateChange: vi.fn(() => () => undefined),
    onStateDump: vi.fn(() => () => undefined),
    endSet: vi.fn(async () => undefined),
    settings: null,
    fire: {
      frame: (f: {
        sequence: number;
        timestamp: number;
        phase: number;
        position: number;
        velocity: number;
        force: number;
      }) => frameCb(f),
      settingsUpdate: (s: { weight: number }) => settingsCb(s),
    },
  };
}

type FakeClient = ReturnType<typeof makeFakeClient>;

function makeHarness(opts: { autoArm?: 'on' | 'off' } = {}) {
  const live: LiveStateT = new LiveState();
  const client = makeFakeClient();
  const channels = makeFakeChannels();
  const slots = new Map<string, unknown>();
  slots.set('primary', {
    slotId: 'primary',
    client,
    live,
    modeRevertGuard: new ModeRevertGuard(),
    coercionWatch: new CoercionWatch(),
  });
  const state = {
    slots,
    channels,
    server: { server: { sendResourceUpdated: vi.fn(() => Promise.resolve()) } },
    setWatchdog: new SetWatchdog(),
    restTimers: new RestTimerRegistry(),
    setStartDeviceSnapshots: new Map(),
    config: { autoArm: opts.autoArm ?? 'on' },
  };
  wireBridgeForSlot(
    state as unknown as Parameters<typeof wireBridgeForSlot>[0],
    slots.get('primary') as unknown as Parameters<typeof wireBridgeForSlot>[1],
  );
  return { live, client, channels, state };
}

function feedFrame(
  client: FakeClient,
  seq: number,
  phase: number,
  positionMm = 0.1 * seq,
  velocityMms = 500,
): void {
  client.fire.frame({
    sequence: seq,
    timestamp: 1000 + seq * 100,
    phase,
    position: positionMm,
    velocity: velocityMms,
    force: 50,
  });
}

/** Feed a C→E→C cycle, which closes exactly one rep in whichever pipeline is live. */
function feedRepCycle(client: FakeClient, startSeq: number): void {
  feedFrame(client, startSeq, 1);
  feedFrame(client, startSeq + 1, 3);
  feedFrame(client, startSeq + 2, 1);
}

// Frame units are device-native: position in mm of cable extension, velocity in
// mm/s. The bridge converts both once (VW-160 / WA 2.0.0), so a 500 mm / 850
// mm/s rep reaches the eligibility rule as 0.5 m at 0.85 m/s — the 2026-09-07
// working-rep shape. The pull ran twice the cable at twice the speed.
const WORKING_SHAPE = { romMm: 500, velocityMms: 850 };
const PULL_SHAPE = { romMm: 1000, velocityMms: 1600 };

const SAMPLES_PER_PHASE = 3;

/**
 * Feed one complete rep (concentric out, eccentric back) and return the next
 * free sequence number. The rep does not CLOSE until the following rep's first
 * concentric sample arrives — that is the boundary the idle pipeline reports.
 */
function feedShapedRep(
  client: FakeClient,
  startSeq: number,
  shape: { romMm: number; velocityMms: number },
): number {
  const step = shape.romMm / (SAMPLES_PER_PHASE - 1);
  for (let i = 0; i < SAMPLES_PER_PHASE; i++) {
    feedFrame(client, startSeq + i, 1, step * i, shape.velocityMms);
  }
  for (let i = 0; i < SAMPLES_PER_PHASE; i++) {
    feedFrame(
      client,
      startSeq + SAMPLES_PER_PHASE + i,
      3,
      shape.romMm - step * i,
      shape.velocityMms * 0.6,
    );
  }
  return startSeq + SAMPLES_PER_PHASE * 2;
}

function startSession(live: LiveStateT): void {
  live.startSession({
    sessionId: 'sess-1',
    startedAt: new Date().toISOString(),
    setIds: [],
    status: 'active',
  });
}

describe('auto-arm on the lifter’s idle reps (VW-164)', () => {
  let h: ReturnType<typeof makeHarness>;

  /** Two working reps, then the frame that closes the second one and arms. */
  function feedTwoWorkingReps(): void {
    const next = feedShapedRep(h.client, 1, WORKING_SHAPE);
    const after = feedShapedRep(h.client, next, WORKING_SHAPE);
    feedFrame(h.client, after, 1, 0, WORKING_SHAPE.velocityMms);
  }

  beforeEach(() => {
    h = makeHarness();
  });

  it('opens a set and counts both performed reps into it', () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 170, trainingMode: 'Weight Training' });

    feedTwoWorkingReps();

    expect(h.live.set).toBeDefined();
    expect(h.live.set?.autoCreatedBy).toBe('idle_rep');
    // Both performed reps plus the in-progress one belong to the set, and
    // neither is left claimed by the idle ledger.
    expect(h.live.set!.reps.length).toBe(3);
    expect(h.live.idleRepCount).toBe(0);
    expect(h.live.idleReps).toEqual([]);
  });

  // VW-540: auto-arm opens a set with no watch, so its goal is the planned row's or none.
  it('pins an effort context with no goal on a set armed with nothing planned', async () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 170, trainingMode: 'Weight Training' });

    feedTwoWorkingReps();

    await vi.waitFor(() => expect(h.live.set?.effortContext).toBeDefined());
    expect(h.live.set?.effortContext).toMatchObject({
      goal: null,
      resistance: { family: 'constant' },
      profileWithheld: 'no_exercise',
    });
  });

  it("pins the planned row's goal on a set armed against a planned exercise", async () => {
    Object.assign(h.state, {
      store: {
        getAssignmentsForSession: async () => [{ id: 'a1', plannedExerciseId: 'pe-1' }],
        getAssignmentsForTemplate: async () => [],
        listAdvisoryDecisions: async () => [],
        getPlannedExercisesForTemplate: async () => [],
        getPlannedExercise: async () => ({
          id: 'pe-1',
          workoutTemplateId: 'tpl-1',
          exerciseId: 'ex-row',
          orderIndex: 0,
          targetSets: 3,
          targetRepsLow: 10,
          targetRepsHigh: 12,
          goalKind: 'rep_range',
        }),
        getRirVelocityModel: async () => undefined,
      },
    });
    h.live.startSession({
      sessionId: 'sess-1',
      startedAt: new Date().toISOString(),
      setIds: [],
      status: 'active',
      exerciseId: 'ex-row',
    });
    h.live.applySettings({ connected: true, weightLbs: 170, trainingMode: 'Weight Training' });

    feedTwoWorkingReps();

    await vi.waitFor(() => expect(h.live.set?.effortContext).toBeDefined());
    expect(h.live.set?.effortContext).toMatchObject({
      goal: { kind: 'rep_range', repsLow: 10, repsHigh: 12, source: 'plan' },
      profileWithheld: 'no_model',
    });
  });

  it('publishes set_started with the auto_armed marker and the current weight', () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 170, trainingMode: 'Weight Training' });

    feedTwoWorkingReps();

    const started = h.channels.publish.mock.calls
      .map((c) => c[0])
      .find((e) => e.meta.event_type === 'set_started');
    expect(started).toBeDefined();
    expect(started!.meta.auto_armed).toBe('true');
    expect(started!.meta.weight_lbs).toBe('170');
    expect(JSON.parse(started!.content).set.auto_armed).toBe(true);
  });

  // VW-169 — the reps a guest starts before anyone can call a tool are still
  // the guest's, so the arm has to inherit the session's lifter default.
  it('inherits the session lifter onto the auto-armed set', () => {
    startSession(h.live);
    h.live.setSessionLifter('Jordan');

    feedTwoWorkingReps();

    expect(h.live.set?.lifter).toBe('Jordan');
    const started = h.channels.publish.mock.calls
      .map((c) => c[0])
      .find((e) => e.meta.event_type === 'set_started');
    expect(started!.meta.lifter).toBe('Jordan');
  });

  it('leaves the auto-armed set unlabelled when the owner is lifting', () => {
    startSession(h.live);

    feedTwoWorkingReps();

    expect(h.live.set?.lifter).toBeUndefined();
  });

  it('records the start device snapshot so the set persists a header weight', () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 170, trainingMode: 'Weight Training' });

    feedTwoWorkingReps();

    const setId = h.live.set!.setId;
    expect(h.state.setStartDeviceSnapshots.get(setId)).toMatchObject({ weightLbs: 170 });
  });

  it('continues to count reps into the auto-armed set', () => {
    startSession(h.live);
    feedTwoWorkingReps();
    const setId = h.live.set!.setId;
    const afterArm = h.live.set!.reps.length;

    feedFrame(h.client, 40, 3);
    feedFrame(h.client, 41, 1);

    expect(h.live.set!.setId).toBe(setId);
    expect(h.live.set!.reps.length).toBeGreaterThan(afterArm);
  });

  it('holds off on the first closed rep — one rep says nothing about itself', () => {
    startSession(h.live);

    const next = feedShapedRep(h.client, 1, WORKING_SHAPE);
    feedFrame(h.client, next, 1, 0, WORKING_SHAPE.velocityMms);

    expect(h.live.set).toBeUndefined();
    expect(h.live.idleRepCount).toBe(1);
  });

  // VW-856 — reps the morning after must not arm into a session nobody ended.
  it('ends a session idle past the window instead of arming into it', () => {
    h.live.startSession({
      sessionId: 'sess-stale',
      startedAt: new Date(Date.now() - 24 * 3_600_000).toISOString(),
      setIds: [],
      status: 'active',
    });

    feedTwoWorkingReps();

    expect(h.live.session).toBeUndefined();
    expect(h.live.set).toBeUndefined();
  });

  it('reports idle reps as before when no session is open', () => {
    feedRepCycle(h.client, 1);

    expect(h.live.set).toBeUndefined();
    expect(h.live.idleRepCount).toBe(1);
  });

  it('reports idle reps as before when auto-arm is off', () => {
    h = makeHarness({ autoArm: 'off' });
    startSession(h.live);

    feedTwoWorkingReps();

    expect(h.live.set).toBeUndefined();
    expect(h.live.idleRepCount).toBe(2);
  });
});

// VW-182. The VW-165 refresh keeps the set header tracking the unit until the
// lifter's first rep closes, then freezes. Its guard was `reps.length > 0`,
// which auto-arm broke: an auto-armed set is born holding the reps the lifter
// performed BEFORE it existed, so the guard always skipped and the header froze
// on the pre-lift weight. Eligibility is now "no rep has closed under this set".
describe('the pre-first-rep header refresh for an auto-armed set (VW-182)', () => {
  let h: ReturnType<typeof makeHarness>;

  beforeEach(() => {
    h = makeHarness();
  });

  /** Two working reps, then the frame that closes the second one and arms. */
  function armWithTwoReps(): void {
    const next = feedShapedRep(h.client, 1, WORKING_SHAPE);
    const after = feedShapedRep(h.client, next, WORKING_SHAPE);
    feedFrame(h.client, after, 1, 0, WORKING_SHAPE.velocityMms);
  }

  function headerWeight(): number | undefined {
    const setId = h.live.set!.setId;
    return (h.state.setStartDeviceSnapshots.get(setId) as { weightLbs?: number } | undefined)
      ?.weightLbs;
  }

  it('follows a weight dialled in after the set armed but before a rep closes under it', () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 170, trainingMode: 'Weight Training' });
    armWithTwoReps();
    expect(headerWeight()).toBe(170);

    h.live.applySettings({ connected: true, weightLbs: 185, trainingMode: 'Weight Training' });
    h.client.fire.settingsUpdate({ weight: 185 });

    expect(headerWeight()).toBe(185);
  });

  it('records what the set adopted rather than recorded', () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 170, trainingMode: 'Weight Training' });

    armWithTwoReps();

    expect(h.live.set!.adoptedRepCount).toBe(h.live.set!.reps.length);
  });

  it('freezes as soon as a rep closes UNDER the set — the window is not widened', () => {
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 170, trainingMode: 'Weight Training' });
    armWithTwoReps();
    const adopted = h.live.set!.reps.length;

    // One more rep, closed inside the set this time.
    const next = feedShapedRep(h.client, 100, WORKING_SHAPE);
    feedFrame(h.client, next, 1, 0, WORKING_SHAPE.velocityMms);
    expect(h.live.set!.reps.length).toBeGreaterThan(adopted);

    h.live.applySettings({ connected: true, weightLbs: 185, trainingMode: 'Weight Training' });
    h.client.fire.settingsUpdate({ weight: 185 });

    expect(headerWeight()).toBe(170);
  });

  it('leaves a set that adopted nothing on the original VW-165 rule', () => {
    // An explicit `set.start`: no adoption, so the guard is `reps.length > 0`
    // exactly as before — tracks the unit with zero reps, frozen after rep 1.
    h.live.startSet({
      setId: 'set-explicit',
      sessionId: 'sess-1',
      startedAt: new Date().toISOString(),
      reps: [],
      status: 'active',
    });
    h.live.applySettings({ connected: true, weightLbs: 170, trainingMode: 'Weight Training' });
    h.state.setStartDeviceSnapshots.set('set-explicit', { connected: true, weightLbs: 170 });
    expect(h.live.set!.adoptedRepCount).toBeUndefined();

    h.live.applySettings({ connected: true, weightLbs: 185, trainingMode: 'Weight Training' });
    h.client.fire.settingsUpdate({ weight: 185 });
    expect(headerWeight()).toBe(185);

    const next = feedShapedRep(h.client, 1, WORKING_SHAPE);
    feedFrame(h.client, next, 1, 0, WORKING_SHAPE.velocityMms);
    h.live.applySettings({ connected: true, weightLbs: 200, trainingMode: 'Weight Training' });
    h.client.fire.settingsUpdate({ weight: 200 });

    expect(headerWeight()).toBe(185);
  });
});

describe('a rope-positioning pull does not arm the set (VW-181)', () => {
  let h: ReturnType<typeof makeHarness>;

  beforeEach(() => {
    h = makeHarness();
    startSession(h.live);
    h.live.applySettings({ connected: true, weightLbs: 40, trainingMode: 'Weight Training' });
  });

  /** The 2026-09-07 shape: a positioning pull, then the lifter's first rep. */
  function feedPullThenWorkingRep(): void {
    const next = feedShapedRep(h.client, 1, PULL_SHAPE);
    const after = feedShapedRep(h.client, next, WORKING_SHAPE);
    feedFrame(h.client, after, 1, 0, WORKING_SHAPE.velocityMms);
  }

  it('arms on the working rep and leaves the pull out of the set', () => {
    feedPullThenWorkingRep();

    expect(h.live.set).toBeDefined();
    // The working rep and the in-progress rep behind it — not the pull.
    expect(h.live.set!.reps).toHaveLength(2);
    const firstRom = h.live.set!.reps[0].concentric.endPosition;
    expect(firstRom).toBeCloseTo(WORKING_SHAPE.romMm / 1000, 3);
  });

  it('still reports the pull as an idle rep, so nothing is lost', () => {
    feedPullThenWorkingRep();

    expect(h.live.idleRepCount).toBe(1);
    expect(h.live.idleReps).toHaveLength(1);
  });

  it('does not cancel the rest timer on the pull', () => {
    const cancel = vi.spyOn(h.state.restTimers, 'cancel');

    const next = feedShapedRep(h.client, 1, PULL_SHAPE);
    feedFrame(h.client, next, 1, 0, WORKING_SHAPE.velocityMms); // closes the pull

    expect(cancel).not.toHaveBeenCalled();

    // The rest timer is cancelled only once a real rep actually arms the set.
    const after = feedShapedRep(h.client, next + 1, WORKING_SHAPE);
    feedFrame(h.client, after, 1, 0, WORKING_SHAPE.velocityMms);

    expect(h.live.set).toBeDefined();
    expect(cancel).toHaveBeenCalledWith('primary', 'next_set');
  });
});

describe('inactivity safety net honours the requested timeout (VW-164)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  function armSet(live: LiveStateT, inactivityTimeoutMs?: number): void {
    startSession(live);
    live.startSet({
      setId: 'set-1',
      sessionId: 'sess-1',
      startedAt: new Date().toISOString(),
      reps: [],
      status: 'active',
      ...(inactivityTimeoutMs === undefined
        ? {}
        : { watch: { notifyOn: [], inactivityTimeoutMs } }),
    });
  }

  it('keeps a 300s set alive past the 90s default', () => {
    const h = makeHarness({ autoArm: 'off' });
    armSet(h.live, 300_000);

    vi.advanceTimersByTime(120_000);

    expect(h.live.set).toBeDefined();
    vi.useRealTimers();
  });

  it('still force-closes a set with no requested timeout at the 90s default', () => {
    const h = makeHarness({ autoArm: 'off' });
    armSet(h.live);

    vi.advanceTimersByTime(120_000);

    expect(h.live.set).toBeUndefined();
    vi.useRealTimers();
  });

  it('keeps a long set in one piece while its reps are all that is heard of it', () => {
    const h = makeHarness({ autoArm: 'off' });
    armSet(h.live);

    for (let rep = 0, seq = 0; rep < 12; rep += 1) {
      seq = feedShapedRep(h.client, seq, WORKING_SHAPE);
      vi.advanceTimersByTime(10_000);
    }

    expect(h.live.set).toMatchObject({ setId: 'set-1' });
    expect(h.live.set!.reps).toHaveLength(12);
    vi.useRealTimers();
  });
});

describe("auto-armed sets take the plan row's watch (VW-718)", () => {
  let h: ReturnType<typeof makeHarness>;

  const STRENGTH_ROW = {
    id: 'pe-1',
    workoutTemplateId: 'tpl-1',
    exerciseId: 'ex-press',
    orderIndex: 0,
    targetSets: 3,
    trainingIntent: 'strength',
  };

  function usePlanStore(
    row: Record<string, unknown>,
    assignments: () => Promise<unknown[]> = async () => [{ id: 'a1', plannedExerciseId: 'pe-1' }],
  ): void {
    Object.assign(h.state, {
      store: {
        getAssignmentsForSession: assignments,
        getAssignmentsForTemplate: async () => [],
        listAdvisoryDecisions: async () => [],
        getPlannedExercisesForTemplate: async () => [],
        getPlannedExercise: async () => row,
        getRirVelocityModel: async () => undefined,
      },
    });
  }

  function armOn(exerciseId: string): void {
    h.live.startSession({
      sessionId: 'sess-1',
      startedAt: new Date().toISOString(),
      setIds: [],
      status: 'active',
      exerciseId,
    });
    h.live.applySettings({ connected: true, weightLbs: 170, trainingMode: 'Weight Training' });
    const next = feedShapedRep(h.client, 1, WORKING_SHAPE);
    const after = feedShapedRep(h.client, next, WORKING_SHAPE);
    feedFrame(h.client, after, 1, 0, WORKING_SHAPE.velocityMms);
  }

  function eventTypes(): string[] {
    return h.channels.publish.mock.calls.map((c) => c[0].meta.event_type);
  }

  /** Register `set.start` on the harness state and return a caller for it. */
  function setStartTool(): (args: unknown) => Promise<{ content: { text: string }[] }> {
    const tools = new Map<string, { callback?: (args: unknown) => Promise<unknown> }>();
    for (const name of ['set.start', 'set.end', 'set.live_metrics', 'set.update', 'set.get']) {
      const tool: { callback?: (args: unknown) => Promise<unknown> } = {};
      Object.assign(tool, {
        update: (u: { callback: (args: unknown) => Promise<unknown> }) => {
          tool.callback = u.callback;
        },
        remove: () => undefined,
      });
      tools.set(name, tool);
    }
    registerSetTools({} as never, h.state as never, tools as never);
    return (args) =>
      tools.get('set.start')!.callback!(args) as Promise<{ content: { text: string }[] }>;
  }

  beforeEach(() => {
    h = makeHarness();
  });

  it('a set auto-armed against a strength plan row with no agent carries a 20% plan_intent watch', async () => {
    usePlanStore(STRENGTH_ROW);

    armOn('ex-press');

    await vi.waitFor(() => expect(h.live.set?.armDefaultsSource).toBe('plan_row'));
    expect(h.live.set?.watch?.notifyOn).toEqual([
      {
        type: 'velocity_loss_exceeded',
        pct: 20,
        intent: 'strength',
        thresholdSource: 'plan_intent',
      },
    ]);
    expect(h.live.set?.upgradedAt).toBeUndefined();
    expect(eventTypes()).toContain('set_updated');
  });

  it("a plan row's targetVelocityLossPct wins over its intent", async () => {
    usePlanStore({ ...STRENGTH_ROW, goalKind: 'velocity_loss', targetVelocityLossPct: 25 });

    armOn('ex-press');

    await vi.waitFor(() => expect(h.live.set?.armDefaultsSource).toBe('plan_row'));
    expect(h.live.set?.watch?.notifyOn).toEqual([
      { type: 'velocity_loss_exceeded', pct: 25, intent: 'strength', thresholdSource: 'explicit' },
    ]);
  });

  it("set.start after the server's defaults still upgrades once and replaces the watch", async () => {
    usePlanStore(STRENGTH_ROW);
    const setStart = setStartTool();
    armOn('ex-press');
    await vi.waitFor(() => expect(h.live.set?.armDefaultsSource).toBe('plan_row'));

    const first = await setStart({
      watch: { notifyOn: [{ type: 'velocity_loss_exceeded', pct: 15 }] },
    });
    const second = await setStart({});

    expect(JSON.parse(first.content[0].text)).toMatchObject({ upgraded: true });
    expect(h.live.set?.watch?.notifyOn).toEqual([
      { type: 'velocity_loss_exceeded', pct: 15, thresholdSource: 'explicit' },
    ]);
    expect(h.live.set?.upgradedAt).toBeDefined();
    expect(h.live.set?.armDefaultsSource).toBeUndefined();
    expect(second.content[0].text).toContain('SET_ALREADY_ACTIVE');
  });

  it('a pull set with a plan-row watch publishes one suppression event', async () => {
    // The catalog is module-global state the server seeds at bootstrap.
    (analytics as unknown as { setCatalog: (e: unknown[]) => void }).setCatalog(
      SEED_CABLE_EXERCISES,
    );
    usePlanStore({ ...STRENGTH_ROW, exerciseId: 'cable-row' });

    armOn('cable-row');

    await vi.waitFor(() => expect(h.live.set?.armDefaultsSource).toBe('plan_row'));
    expect(h.live.set?.movementClass).toBe('pull');
    expect(eventTypes().filter((t) => t === 'velocity_loss_watch_suppressed')).toHaveLength(1);
  });

  it('a set closed before the plan read returns is left untouched', async () => {
    let releaseRead: (rows: unknown[]) => void = () => undefined;
    const pendingRead = new Promise<unknown[]>((resolve) => {
      releaseRead = resolve;
    });
    usePlanStore(STRENGTH_ROW, () => pendingRead);
    armOn('ex-press');
    const closed = h.live.endSet();

    releaseRead([{ id: 'a1', plannedExerciseId: 'pe-1' }]);
    await pendingRead;
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(closed?.watch).toBeUndefined();
    expect(closed?.armDefaultsSource).toBeUndefined();
    expect(h.live.set).toBeUndefined();
    expect(eventTypes()).not.toContain('set_updated');
  });

  it('a set auto-armed by guided load is left untouched', async () => {
    usePlanStore(STRENGTH_ROW);
    h.live.startSession({
      sessionId: 'sess-1',
      startedAt: new Date().toISOString(),
      setIds: [],
      status: 'active',
      exerciseId: 'ex-press',
    });
    h.live.startSet({
      setId: 'set-guided',
      sessionId: 'sess-1',
      startedAt: '2026-09-07T00:00:01.000Z',
      reps: [],
      status: 'active',
      autoCreatedBy: 'guided_load',
      exerciseId: 'ex-press',
    });
    h.state.setStartDeviceSnapshots.set('set-guided', h.live.snapshotDevice());

    await onSetStarted(h.state as never, { slotId: 'primary', setId: 'set-guided' });

    expect(h.live.set?.watch).toBeUndefined();
    expect(h.live.set?.armDefaultsSource).toBeUndefined();
    expect(eventTypes()).not.toContain('set_updated');
  });

  it('a set that replaced the armed one before the plan read returns is left untouched', async () => {
    let releaseRead: (rows: unknown[]) => void = () => undefined;
    const pendingRead = new Promise<unknown[]>((resolve) => {
      releaseRead = resolve;
    });
    usePlanStore(STRENGTH_ROW, () => pendingRead);
    armOn('ex-press');
    h.live.endSet();
    h.live.startSet({
      setId: 'set-next',
      sessionId: 'sess-1',
      startedAt: '2026-09-07T00:01:00.000Z',
      reps: [],
      status: 'active',
      autoCreatedBy: 'idle_rep',
      exerciseId: 'ex-press',
    });

    releaseRead([{ id: 'a1', plannedExerciseId: 'pe-1' }]);
    await pendingRead;
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(h.live.set?.setId).toBe('set-next');
    expect(h.live.set?.watch).toBeUndefined();
    expect(h.live.set?.armDefaultsSource).toBeUndefined();
    expect(eventTypes()).not.toContain('set_updated');
  });
});

describe('auto-armed sets with no plan row take the labelled default watch (VW-719)', () => {
  let h: ReturnType<typeof makeHarness>;

  const ASSUMED_WATCH = [{ type: 'velocity_loss_exceeded', pct: 30, thresholdSource: 'default' }];

  function useEmptyPlanStore(): void {
    Object.assign(h.state, {
      store: {
        getAssignmentsForSession: async () => [],
        getAssignmentsForTemplate: async () => [],
        listAdvisoryDecisions: async () => [],
        getPlannedExercisesForTemplate: async () => [],
        getPlannedExercise: async () => undefined,
        getRirVelocityModel: async () => undefined,
      },
    });
  }

  function armOn(exerciseId: string | undefined): void {
    h.live.startSession({
      sessionId: 'sess-1',
      startedAt: new Date().toISOString(),
      setIds: [],
      status: 'active',
      ...(exerciseId === undefined ? {} : { exerciseId }),
    });
    h.live.applySettings({ connected: true, weightLbs: 170, trainingMode: 'Weight Training' });
    const next = feedShapedRep(h.client, 1, WORKING_SHAPE);
    const after = feedShapedRep(h.client, next, WORKING_SHAPE);
    feedFrame(h.client, after, 1, 0, WORKING_SHAPE.velocityMms);
  }

  function setStartTool(): (args: unknown) => Promise<{ content: { text: string }[] }> {
    const tools = new Map<string, { callback?: (args: unknown) => Promise<unknown> }>();
    for (const name of ['set.start', 'set.end', 'set.live_metrics', 'set.update', 'set.get']) {
      const tool: { callback?: (args: unknown) => Promise<unknown> } = {};
      Object.assign(tool, {
        update: (u: { callback: (args: unknown) => Promise<unknown> }) => {
          tool.callback = u.callback;
        },
        remove: () => undefined,
      });
      tools.set(name, tool);
    }
    registerSetTools({} as never, h.state as never, tools as never);
    return (args) =>
      tools.get('set.start')!.callback!(args) as Promise<{ content: { text: string }[] }>;
  }

  beforeEach(() => {
    h = makeHarness();
    useEmptyPlanStore();
  });

  it('a set auto-armed with no plan and no agent carries a 30% watch with thresholdSource default', async () => {
    armOn('ex-press');

    await vi.waitFor(() => expect(h.live.set?.armDefaultsSource).toBe('default'));
    expect(h.live.set?.watch?.notifyOn).toEqual(ASSUMED_WATCH);
    expect(h.live.set?.upgradedAt).toBeUndefined();
    const published = h.channels.publish.mock.calls.map((c) => c[0].meta.event_type);
    expect(published).toContain('set_updated');
  });

  it('a set auto-armed with no exercise named takes the default watch too', async () => {
    armOn(undefined);

    await vi.waitFor(() => expect(h.live.set?.armDefaultsSource).toBe('default'));
    expect(h.live.set?.watch?.notifyOn).toEqual(ASSUMED_WATCH);
  });

  it('the effort context re-pinned after the default reads no goal and no guard from it', async () => {
    armOn('ex-press');

    await vi.waitFor(() => expect(h.live.set?.armDefaultsSource).toBe('default'));
    await vi.waitFor(() => expect(h.live.set?.effortContext).toBeDefined());
    expect(h.live.set?.effortContext).toMatchObject({
      goal: null,
      guard: { lossPct: null, lossSource: null },
    });
  });

  it("an agent's set.start threshold replaces the default", async () => {
    const setStart = setStartTool();
    armOn('ex-press');
    await vi.waitFor(() => expect(h.live.set?.armDefaultsSource).toBe('default'));

    const result = await setStart({
      watch: { notifyOn: [{ type: 'velocity_loss_exceeded', pct: 15 }] },
    });

    expect(JSON.parse(result.content[0].text)).toMatchObject({ upgraded: true });
    expect(h.live.set?.watch?.notifyOn).toEqual([
      { type: 'velocity_loss_exceeded', pct: 15, thresholdSource: 'explicit' },
    ]);
    expect(h.live.set?.armDefaultsSource).toBeUndefined();
  });

  it('a set that is not auto-armed gets no default', async () => {
    h.live.startSession({
      sessionId: 'sess-1',
      startedAt: new Date().toISOString(),
      setIds: [],
      status: 'active',
    });
    h.live.startSet({
      setId: 'set-agent',
      sessionId: 'sess-1',
      startedAt: '2026-09-07T00:00:01.000Z',
      reps: [],
      status: 'active',
    });
    h.state.setStartDeviceSnapshots.set('set-agent', h.live.snapshotDevice());

    await onSetStarted(h.state as never, { slotId: 'primary', setId: 'set-agent' });

    expect(h.live.set?.watch).toBeUndefined();
    expect(h.live.set?.armDefaultsSource).toBeUndefined();
  });
});
