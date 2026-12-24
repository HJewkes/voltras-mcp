// Tests for `metrics.compute` dispatcher — Wave 3C (Task 12).
//
// Verifies R20 / AC-20 / EC-07:
//   * Each pipeline dispatches to a DISTINCT `@voltras/workout-analytics`
//     function (asserted via spies on the module).
//   * `textResult` payload is the spy's return value — no transformation.
//   * Missing target id (`store.getSet` returns undefined) → `NOT_FOUND`
//     and the analytics function is NOT called.
//   * Pipelines whose backing function requires data not derivable from
//     the schema (`quality.rep` baseline, `session.readiness` scalar
//     inputs) return `NOT_IMPLEMENTED` until the schema/WA evolves.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Phase } from '@voltras/workout-analytics';
import * as analytics from '@voltras/workout-analytics';
import { detectBounce, detectHesitation } from '../../analytics/rep-faults.js';
import { readRomIntegrity } from '../../analytics/rom-integrity.js';
import { RIR_VELOCITY_MODEL_VERSION } from '../../analytics/rir-velocity.js';
import { MUSCLE_MAP_VERSION } from '../../exercises/muscle-map.js';

// Stub the SDK so the static import chain (helpers -> errors -> SDK)
// does not pull in optional native peers.
class FakeVoltraSDKError extends Error {
  readonly code: string;
  constructor(message: string, code: string) {
    super(message);
    this.name = 'VoltraSDKError';
    this.code = code;
  }
}
vi.mock('@voltras/node-sdk', () => ({ VoltraSDKError: FakeVoltraSDKError }));

const { registerMetricsTools } = await import('../metrics-tools.js');
const { textResult } = await import('../helpers.js');

import type { McpServer, RegisteredTool } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ServerState } from '../../state/server-state.js';
import type {
  BaselineState,
  StoredExerciseBaseline,
  StoredRep,
  StoredSet,
  StoredSession,
} from '../../store/types.js';
import type { FeatureGateVerdict } from '../../store/baseline-gate.js';
import {
  makeShapedRep,
  makeWorkingSet,
  POSITIONING_PULL,
  WORKING_REP,
} from '../../state/__tests__/fixtures/rep-shapes.js';
import type { ToolResult } from '../helpers.js';

// ─── Test fixtures ────────────────────────────────────────────────────────

const EMPTY_PHASE: Phase = {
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

function makeRep(setId: string, index: number): StoredRep {
  return {
    id: `${setId}-rep-${index}`,
    setId,
    index,
    repNumber: index + 1,
    concentric: { ...EMPTY_PHASE, peakVelocity: 0.5 + index * 0.01 },
    eccentric: { ...EMPTY_PHASE, peakVelocity: 0.3 + index * 0.01 },
  };
}

function makeSet(id: string, sessionId = 'sess-1', weight = 100): StoredSet {
  return {
    id,
    sessionId,
    startedAt: '2025-01-01T00:00:00.000Z',
    endedAt: '2025-01-01T00:00:30.000Z',
    partial: false,
    trainingMode: 'WeightTraining',
    weightLbs: weight,
    reps: [makeRep(id, 0), makeRep(id, 1), makeRep(id, 2)],
  };
}

/**
 * A set whose FIRST rep carries an exact, real (unmocked) mean concentric
 * velocity — `getRepMeanVelocity` reads `_totalVelocity / _movementSampleCount`
 * off the phase, which `makeRep`'s bare `peakVelocity` override leaves at 0.
 * Used to pin `session.readiness`'s actual numeric output (VW-269) without
 * mocking `getSetFirstRepVelocity`/`computeReadiness`.
 */
function makeSetWithFirstRepVelocity(
  id: string,
  sessionId: string,
  weight: number,
  meanConcentricVelocity: number,
): StoredSet {
  const set = makeSet(id, sessionId, weight);
  const [first, ...rest] = set.reps;
  return {
    ...set,
    reps: [
      {
        ...first!,
        concentric: {
          ...first!.concentric,
          _totalVelocity: meanConcentricVelocity,
          _movementSampleCount: 1,
        },
      },
      ...rest,
    ],
  };
}

/** A set with no `weightLbs` — e.g. Damper/Band mode, which has no headline weight. */
function makeWeightlessSet(id: string, sessionId = 'sess-1'): StoredSet {
  return {
    id,
    sessionId,
    startedAt: '2025-01-01T00:00:00.000Z',
    endedAt: '2025-01-01T00:00:30.000Z',
    partial: false,
    trainingMode: 'Damper',
    reps: [makeRep(id, 0), makeRep(id, 1), makeRep(id, 2)],
  };
}

/** `null` means a session that names NO exercise — not the same as omitting
 *  the argument, which yields the ordinary named-exercise session. */
function makeSession(id: string, exerciseId: string | null = 'bench-press'): StoredSession {
  return {
    id,
    startedAt: '2025-01-01T00:00:00.000Z',
    ...(exerciseId !== null ? { exerciseId } : {}),
  };
}

function makeBaselineRow(
  state: BaselineState,
  confidence: number,
  exerciseId = 'bench-press',
): StoredExerciseBaseline {
  return {
    id: `local|${exerciseId}`,
    userId: 'local',
    exerciseId,
    state,
    confidence,
    observedSessions: 4,
    anchorCount: state === 'CALIBRATED' ? 3 : 0,
    updatedAt: '2025-01-01T00:00:00.000Z',
    algorithmVersion: 'baseline@1.0.0',
  };
}

// ─── Test doubles ─────────────────────────────────────────────────────────

interface RegisteredHandler {
  name: string;
  callback: (args: unknown, extra?: unknown) => Promise<ToolResult>;
}

function makeFakeServer(): { server: McpServer; tools: Map<string, RegisteredHandler> } {
  const tools = new Map<string, RegisteredHandler>();
  const server = {
    tool: (name: string, _schema: unknown, callback: RegisteredHandler['callback']) => {
      const reg: RegisteredTool = {
        update: ({ callback: cb }: { callback: RegisteredHandler['callback'] }) => {
          tools.set(name, { name, callback: cb });
        },
      } as unknown as RegisteredTool;
      tools.set(name, { name, callback });
      return reg;
    },
  } as unknown as McpServer;
  return { server, tools };
}

function makePlaceholders(server: McpServer): Map<string, RegisteredTool> {
  const m = new Map<string, RegisteredTool>();
  const cb = (): ToolResult => ({ content: [{ type: 'text', text: '{}' }], isError: true });
  m.set('metrics.compute', server.tool('metrics.compute', cb));
  return m;
}

interface StoreStub {
  getSet: ReturnType<typeof vi.fn>;
  getSetsForSession: ReturnType<typeof vi.fn>;
  getSession: ReturnType<typeof vi.fn>;
  getBaseline: ReturnType<typeof vi.fn>;
  listSessions: ReturnType<typeof vi.fn>;
  getSetsForExercise: ReturnType<typeof vi.fn>;
  getSessionDateSpan: ReturnType<typeof vi.fn>;
  getSessionDietPhase: ReturnType<typeof vi.fn>;
  getDietPhaseCovering: ReturnType<typeof vi.fn>;
  putSession: ReturnType<typeof vi.fn>;
  putSet: ReturnType<typeof vi.fn>;
  getRirVelocityModel: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
}

function makeStateWithStore(overrides: Partial<StoreStub> = {}): ServerState {
  const store: StoreStub = {
    getSet: vi.fn(async () => undefined),
    getSetsForSession: vi.fn(async () => []),
    // A session that names its exercise is the ordinary case. `session.readiness`'s
    // B57 gate needs one to build a baseline key at all, so a blanket `undefined`
    // here would silently withhold on every readiness test.
    getSession: vi.fn(async (id: string) => makeSession(id)),
    // No baseline row by default — the gate withholds, which is the honest
    // answer for a store that was never recalculated.
    getBaseline: vi.fn(async () => undefined),
    listSessions: vi.fn(async () => []),
    // VW-211: the comparability v2 subject writers read these two for
    // `exerciseIntroducedAt`/`trackedTrainingMonths`. Empty/null are the
    // honest defaults for a fixture that names no history.
    getSetsForExercise: vi.fn(async () => []),
    getSessionDateSpan: vi.fn(async () => ({ first: null, last: null })),
    // VW-150: no declared phase, so the phase clause stays unchecked here.
    getSessionDietPhase: vi.fn(async () => undefined),
    // VW-277: with nothing declared the tolerance table runs unmodified, which
    // is what keeps every pinned number in this file at its pre-VW-277 value.
    getDietPhaseCovering: vi.fn(async () => undefined),
    putSession: vi.fn(async () => undefined),
    putSet: vi.fn(async () => undefined),
    // VW-310: no fitted RIR-velocity curve by default, so `vbt.rir` falls
    // back to the profile estimate unless a test overrides this.
    getRirVelocityModel: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
    ...overrides,
  };
  // `session.volume`'s B47 set count reads the catalog. An empty catalog is the
  // honest default here: these fixtures use ids no seeded exercise carries.
  const exercises = { getById: vi.fn(() => undefined) };
  return { store, exercises } as unknown as ServerState;
}

async function callTool(tools: Map<string, RegisteredHandler>, args: unknown): Promise<ToolResult> {
  const reg = tools.get('metrics.compute');
  if (!reg) throw new Error('metrics.compute not registered');
  return reg.callback(args);
}

function parsePayload(result: ToolResult): unknown {
  return JSON.parse(result.content[0].text);
}

// ─── Spy registry: each pipeline maps to a UNIQUE analytics function ──────
//
// AC-20 demands every pipeline target a distinct function symbol. Listing
// the symbols here in one place lets a single test assert the
// distinct-symbol invariant up front.

// Local detectors (`src/analytics/`) have no `@voltras/workout-analytics`
// symbol of their own — LOCAL_ANALYTICS_FNS lets the map name them by the
// same by-name convention as a WA-bound pipeline.
const LOCAL_ANALYTICS_FNS = { detectHesitation, detectBounce, readRomIntegrity };

const PIPELINE_TO_ANALYTICS_FN: Record<
  string,
  keyof typeof analytics | keyof typeof LOCAL_ANALYTICS_FNS | null
> = {
  'vbt.set': 'getSetVelocitySummary',
  'vbt.profile': 'buildProfile',
  'fatigue.set': 'getSetFatigueIndex',
  'fatigue.verdict': 'getSetFatigueVerdict',
  'vbt.rir': 'estimateRIRWithProfile',
  'session.volume': 'computeVolume',
  'session.fatigue': 'computeSessionFatigue',
  'session.strength': 'computeStrengthEstimate',
  // `quality.rep` and `session.readiness` are NOT_IMPLEMENTED in this wave.
  'quality.rep': null,
  'session.readiness': null,
  'quality.hesitation': 'detectHesitation',
  'quality.bounce': 'detectBounce',
  'quality.rom': 'readRomIntegrity',
  'history.trend': 'analyzeTrend',
  'history.weekly_volume': 'getWeeklySummaries',
  'strength.e1rm': 'estimateE1RMFromReps',
};

describe('AC-20 — distinct analytics function per pipeline', () => {
  it('every dispatched pipeline targets a unique analytics function symbol', () => {
    const symbols = Object.values(PIPELINE_TO_ANALYTICS_FN).filter(
      (s): s is keyof typeof analytics | keyof typeof LOCAL_ANALYTICS_FNS => s !== null,
    );
    expect(new Set(symbols).size).toBe(symbols.length);
    const allAnalyticsFns: Record<string, unknown> = { ...analytics, ...LOCAL_ANALYTICS_FNS };
    for (const sym of symbols) {
      expect(typeof allAnalyticsFns[sym]).toBe('function');
    }
  });
});

// ─── Per-pipeline dispatch tests ──────────────────────────────────────────

describe('metrics.compute — vbt.set', () => {
  let spy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    spy = vi.spyOn(analytics, 'getSetVelocitySummary').mockReturnValue({
      first: 0.6,
      last: 0.4,
      best: 0.7,
      mean: 0.5,
      peak: 0.7,
      lossPct: 0.3,
      repCount: 3,
    });
  });
  afterEach(() => spy.mockRestore());

  it('fetches the set, dispatches to getSetVelocitySummary, returns textResult of the spy value', async () => {
    const set = makeSet('set-1');
    const state = makeStateWithStore({
      getSet: vi.fn(async (id: string) => (id === 'set-1' ? set : undefined)),
    });
    const { server, tools } = makeFakeServer();
    const placeholders = makePlaceholders(server);
    registerMetricsTools(server, state, placeholders);

    const result = await callTool(tools, { pipeline: 'vbt.set', setId: 'set-1' });

    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith({ reps: set.reps });
    expect(result.isError).toBeUndefined();
    expect(parsePayload(result)).toEqual({
      first: 0.6,
      last: 0.4,
      best: 0.7,
      mean: 0.5,
      peak: 0.7,
      lossPct: 0.3,
      repCount: 3,
    });
  });

  it('EC-07: returns NOT_FOUND and does NOT call analytics when set is missing', async () => {
    const state = makeStateWithStore();
    const { server, tools } = makeFakeServer();
    const placeholders = makePlaceholders(server);
    registerMetricsTools(server, state, placeholders);

    const result = await callTool(tools, { pipeline: 'vbt.set', setId: 'does-not-exist' });

    expect(spy).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    expect((parsePayload(result) as { code: string }).code).toBe('NOT_FOUND');
  });
});

describe('metrics.compute — a set logged with no device (VW-1038)', () => {
  it.each(['vbt.set', 'fatigue.set', 'fatigue.verdict', 'quality.rom'])(
    '%s refuses it as unmeasured instead of reading zeros',
    async (pipeline) => {
      const logged = { ...makeSet('set-logged'), reps: [], capture: 'logged', loggedReps: 8 };
      const state = makeStateWithStore({ getSet: vi.fn(async () => logged) });
      const { server, tools } = makeFakeServer();
      registerMetricsTools(server, state, makePlaceholders(server));

      const result = await callTool(tools, { pipeline, setId: 'set-logged' });

      expect(result.isError).toBe(true);
      expect((parsePayload(result) as { message: string }).message).toMatch(
        /logged with no device/,
      );
    },
  );
});

describe('metrics.compute — vbt.profile', () => {
  let buildSpy: ReturnType<typeof vi.spyOn>;
  let velSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    buildSpy = vi.spyOn(analytics, 'buildProfile').mockReturnValue({
      dataPoints: [],
      slope: -0.01,
      intercept: 1.2,
      rSquared: 0.95,
      estimated1RM: 200,
      confidence: 'high',
      mvt: 0.17,
    });
    velSpy = vi.spyOn(analytics, 'getSetMeanVelocity').mockImplementation(() => 0.5);
  });
  afterEach(() => {
    buildSpy.mockRestore();
    velSpy.mockRestore();
  });

  it('builds load-velocity points from the requested sets and dispatches to buildProfile', async () => {
    const setA = makeSet('s-a', 'sess-1', 100);
    const setB = makeSet('s-b', 'sess-1', 150);
    const state = makeStateWithStore({
      getSet: vi.fn(async (id: string) => (id === 's-a' ? setA : id === 's-b' ? setB : undefined)),
    });
    const { server, tools } = makeFakeServer();
    const placeholders = makePlaceholders(server);
    registerMetricsTools(server, state, placeholders);

    const result = await callTool(tools, {
      pipeline: 'vbt.profile',
      setIds: ['s-a', 's-b'],
    });

    expect(buildSpy).toHaveBeenCalledTimes(1);
    const args = buildSpy.mock.calls[0]?.[0] as Array<{ load: number; velocity: number }>;
    expect(args).toHaveLength(2);
    expect(args[0]).toMatchObject({ load: 100, velocity: 0.5 });
    expect(args[1]).toMatchObject({ load: 150, velocity: 0.5 });
    expect(result.isError).toBeUndefined();
    expect((parsePayload(result) as { estimated1RM: number }).estimated1RM).toBe(200);
  });

  it('drops weightless sets (Damper/Band, no weightLbs) from the profile input rather than defaulting to 0', async () => {
    const setA = makeSet('s-a', 'sess-1', 100);
    const setB = makeSet('s-b', 'sess-1', 150);
    const setC = makeWeightlessSet('s-c', 'sess-1');
    const state = makeStateWithStore({
      getSet: vi.fn(
        async (id: string) => ({ 's-a': setA, 's-b': setB, 's-c': setC })[id] ?? undefined,
      ),
    });
    const { server, tools } = makeFakeServer();
    const placeholders = makePlaceholders(server);
    registerMetricsTools(server, state, placeholders);

    const result = await callTool(tools, {
      pipeline: 'vbt.profile',
      setIds: ['s-a', 's-b', 's-c'],
    });

    expect(buildSpy).toHaveBeenCalledTimes(1);
    const args = buildSpy.mock.calls[0]?.[0] as Array<{ load: number; velocity: number }>;
    expect(args).toHaveLength(2);
    expect(args[0]).toMatchObject({ load: 100, velocity: 0.5 });
    expect(args[1]).toMatchObject({ load: 150, velocity: 0.5 });
    expect(result.isError).toBeUndefined();
  });

  it('EC-07: any missing set id → NOT_FOUND, buildProfile NOT called', async () => {
    const setA = makeSet('s-a');
    const state = makeStateWithStore({
      getSet: vi.fn(async (id: string) => (id === 's-a' ? setA : undefined)),
    });
    const { server, tools } = makeFakeServer();
    const placeholders = makePlaceholders(server);
    registerMetricsTools(server, state, placeholders);

    const result = await callTool(tools, {
      pipeline: 'vbt.profile',
      setIds: ['s-a', 'missing'],
    });

    expect(buildSpy).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    expect((parsePayload(result) as { code: string }).code).toBe('NOT_FOUND');
  });

  it('targetVelocity → dispatches estimateLoad and attaches a recommendation', async () => {
    const loadSpy = vi.spyOn(analytics, 'estimateLoad').mockReturnValue(135);
    const setA = makeSet('s-a', 'sess-1', 100);
    const setB = makeSet('s-b', 'sess-1', 150);
    const state = makeStateWithStore({
      getSet: vi.fn(async (id: string) => (id === 's-a' ? setA : id === 's-b' ? setB : undefined)),
    });
    const { server, tools } = makeFakeServer();
    const placeholders = makePlaceholders(server);
    registerMetricsTools(server, state, placeholders);

    const result = await callTool(tools, {
      pipeline: 'vbt.profile',
      setIds: ['s-a', 's-b'],
      targetVelocity: 0.75,
    });

    expect(loadSpy).toHaveBeenCalledTimes(1);
    expect(loadSpy.mock.calls[0]?.[1]).toBe(0.75);
    expect(result.isError).toBeUndefined();
    const payload = parsePayload(result) as {
      estimated1RM: number;
      recommendation: { targetVelocity: number; recommendedLoad: number; confidence: string };
    };
    expect(payload.estimated1RM).toBe(200); // bare profile still present
    expect(payload.recommendation).toEqual({
      targetVelocity: 0.75,
      recommendedLoad: 135,
      confidence: 'high',
    });
    loadSpy.mockRestore();
  });

  it('omitting targetVelocity leaves the response as the bare profile', async () => {
    const loadSpy = vi.spyOn(analytics, 'estimateLoad');
    const setA = makeSet('s-a', 'sess-1', 100);
    const setB = makeSet('s-b', 'sess-1', 150);
    const state = makeStateWithStore({
      getSet: vi.fn(async (id: string) => (id === 's-a' ? setA : id === 's-b' ? setB : undefined)),
    });
    const { server, tools } = makeFakeServer();
    const placeholders = makePlaceholders(server);
    registerMetricsTools(server, state, placeholders);

    const result = await callTool(tools, { pipeline: 'vbt.profile', setIds: ['s-a', 's-b'] });

    expect(loadSpy).not.toHaveBeenCalled();
    expect(parsePayload(result)).not.toHaveProperty('recommendation');
    loadSpy.mockRestore();
  });

  it('degenerate flat profile (slope 0) → honest null recommendation, estimateLoad NOT called', async () => {
    buildSpy.mockReturnValue({
      dataPoints: [],
      slope: 0,
      intercept: 0.5,
      rSquared: 0,
      estimated1RM: 0,
      confidence: 'low',
      mvt: 0.17,
    });
    const loadSpy = vi.spyOn(analytics, 'estimateLoad').mockReturnValue(0);
    const setA = makeSet('s-a', 'sess-1', 100);
    const setB = makeSet('s-b', 'sess-1', 100);
    const state = makeStateWithStore({
      getSet: vi.fn(async (id: string) => (id === 's-a' ? setA : id === 's-b' ? setB : undefined)),
    });
    const { server, tools } = makeFakeServer();
    const placeholders = makePlaceholders(server);
    registerMetricsTools(server, state, placeholders);

    const result = await callTool(tools, {
      pipeline: 'vbt.profile',
      setIds: ['s-a', 's-b'],
      targetVelocity: 0.75,
    });

    expect(loadSpy).not.toHaveBeenCalled();
    expect(result.isError).toBeUndefined();
    expect((parsePayload(result) as { recommendation: unknown }).recommendation).toBeNull();
    loadSpy.mockRestore();
  });
});

describe('metrics.compute — fatigue.set', () => {
  let spy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    spy = vi.spyOn(analytics, 'getSetFatigueIndex').mockReturnValue({
      rpe: 8,
      rir: 2,
      confidence: 'medium',
    } as unknown as ReturnType<typeof analytics.getSetFatigueIndex>);
  });
  afterEach(() => spy.mockRestore());

  it('fetches the set and dispatches to getSetFatigueIndex', async () => {
    const set = makeSet('set-x', 'sess-1', 200);
    const state = makeStateWithStore({
      getSet: vi.fn(async (id: string) => (id === 'set-x' ? set : undefined)),
    });
    const { server, tools } = makeFakeServer();
    const placeholders = makePlaceholders(server);
    registerMetricsTools(server, state, placeholders);

    const result = await callTool(tools, { pipeline: 'fatigue.set', setId: 'set-x' });

    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith({ reps: set.reps });
    expect(result.isError).toBeUndefined();
    expect((parsePayload(result) as { rpe: number }).rpe).toBe(8);
  });

  it('EC-07: missing set → NOT_FOUND', async () => {
    const state = makeStateWithStore();
    const { server, tools } = makeFakeServer();
    const placeholders = makePlaceholders(server);
    registerMetricsTools(server, state, placeholders);

    const result = await callTool(tools, { pipeline: 'fatigue.set', setId: 'nope' });

    expect(spy).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    expect((parsePayload(result) as { code: string }).code).toBe('NOT_FOUND');
  });
});

describe('metrics.compute — fatigue.verdict', () => {
  let spy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    spy = vi.spyOn(analytics, 'getSetFatigueVerdict').mockReturnValue({
      state: 'good',
      tone: 'ok',
      dimensions: { velocityLoss: 'ok', rom: 'ok', tempo: 'ok' },
    });
  });
  afterEach(() => spy.mockRestore());

  it('fetches the set and dispatches to getSetFatigueVerdict', async () => {
    const set = makeSet('set-x', 'sess-1', 200);
    const state = makeStateWithStore({
      getSet: vi.fn(async (id: string) => (id === 'set-x' ? set : undefined)),
    });
    const { server, tools } = makeFakeServer();
    const placeholders = makePlaceholders(server);
    registerMetricsTools(server, state, placeholders);

    const result = await callTool(tools, { pipeline: 'fatigue.verdict', setId: 'set-x' });

    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith({ reps: set.reps });
    expect(result.isError).toBeUndefined();
    expect(parsePayload(result)).toEqual({
      state: 'good',
      tone: 'ok',
      dimensions: { velocityLoss: 'ok', rom: 'ok', tempo: 'ok' },
    });
  });

  it('EC-07: missing set → NOT_FOUND', async () => {
    const state = makeStateWithStore();
    const { server, tools } = makeFakeServer();
    const placeholders = makePlaceholders(server);
    registerMetricsTools(server, state, placeholders);

    const result = await callTool(tools, { pipeline: 'fatigue.verdict', setId: 'nope' });

    expect(spy).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    expect((parsePayload(result) as { code: string }).code).toBe('NOT_FOUND');
  });
});

describe('metrics.compute — session.volume', () => {
  let spy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    spy = vi.spyOn(analytics, 'computeVolume').mockReturnValue(1234);
  });
  afterEach(() => spy.mockRestore());

  it('reads sets via getSetsForSession and dispatches to computeVolume with weights derived from weightLbs', async () => {
    const sets = [makeSet('s1', 'session-A', 100), makeSet('s2', 'session-A', 120)];
    const state = makeStateWithStore({
      getSetsForSession: vi.fn(async (id: string) => (id === 'session-A' ? sets : [])),
    });
    const { server, tools } = makeFakeServer();
    const placeholders = makePlaceholders(server);
    registerMetricsTools(server, state, placeholders);

    const result = await callTool(tools, {
      pipeline: 'session.volume',
      sessionId: 'session-A',
    });

    expect(spy).toHaveBeenCalledTimes(1);
    const [analyticsSets, weights] = spy.mock.calls[0] ?? [];
    expect(analyticsSets).toHaveLength(2);
    expect(weights).toEqual([100, 120]);
    expect(result.isError).toBeUndefined();
    // B47 (VMCP-06.05) wrapped the bare number; `tonnageLbs` is still exactly
    // what `computeVolume` returned, untransformed.
    expect(parsePayload(result)).toMatchObject({ tonnageLbs: 1234, model: 'target-only' });
    // VW-661: an unknown exercise has no dose row, and the lighter set reads as a warm-up.
    expect(parsePayload(result)).toMatchObject({
      setsByMuscle: { unknown: 1 },
      doseSetsByMuscle: {},
      muscleMapVersion: MUSCLE_MAP_VERSION,
    });
  });

  it('adds a logged dumbbell pair at both hands to the device tonnage (VW-1039)', async () => {
    const device = makeSet('s1', 'session-A', 100);
    const pair: StoredSet = {
      ...makeSet('s2', 'session-A', 50),
      capture: 'logged',
      loggedReps: 10,
      loadBasis: 'dumbbell_each',
      reps: [],
    };
    const state = makeStateWithStore({ getSetsForSession: vi.fn(async () => [device, pair]) });
    const { server, tools } = makeFakeServer();
    registerMetricsTools(server, state, makePlaceholders(server));

    const result = await callTool(tools, { pipeline: 'session.volume', sessionId: 'session-A' });

    const [analyticsSets, weights] = spy.mock.calls[0] ?? [];
    expect(analyticsSets).toHaveLength(1);
    expect(weights).toEqual([100]);
    expect(parsePayload(result)).toMatchObject({ tonnageLbs: 1234 + 50 * 2 * 10 });
  });

  it('EC-07: empty session set list → NOT_FOUND, computeVolume NOT called', async () => {
    const state = makeStateWithStore({
      getSetsForSession: vi.fn(async () => []),
      getSession: vi.fn(async () => undefined),
    });
    const { server, tools } = makeFakeServer();
    const placeholders = makePlaceholders(server);
    registerMetricsTools(server, state, placeholders);

    const result = await callTool(tools, {
      pipeline: 'session.volume',
      sessionId: 'unknown-session',
    });

    expect(spy).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    expect((parsePayload(result) as { code: string }).code).toBe('NOT_FOUND');
  });
});

describe('metrics.compute — session.fatigue', () => {
  let spy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    spy = vi.spyOn(analytics, 'computeSessionFatigue').mockReturnValue({
      level: 0.4,
      velocityRecoveryPct: 0.85,
      repDropPct: 0.1,
      isJunkVolume: false,
    });
  });
  afterEach(() => spy.mockRestore());

  it('dispatches all session sets to computeSessionFatigue', async () => {
    const sets = [makeSet('s1', 'sess-F', 100), makeSet('s2', 'sess-F', 100)];
    const state = makeStateWithStore({
      getSetsForSession: vi.fn(async () => sets),
    });
    const { server, tools } = makeFakeServer();
    const placeholders = makePlaceholders(server);
    registerMetricsTools(server, state, placeholders);

    const result = await callTool(tools, {
      pipeline: 'session.fatigue',
      sessionId: 'sess-F',
    });

    expect(spy).toHaveBeenCalledTimes(1);
    const [, weights] = spy.mock.calls[0] ?? [];
    expect(weights).toEqual([100, 100]);
    expect(result.isError).toBeUndefined();
    expect((parsePayload(result) as { level: number }).level).toBe(0.4);
  });

  it('VMCP-02.26: surfaces within-set fatigue for a single near-failure set (level not 0)', async () => {
    // Single set, concentric velocity decays 1.0 -> 0.5 (50% loss). The
    // cross-set estimate has nothing to compare against, so it returns level 0
    // (the bug). The handler must fold in the within-set fatigue index.
    spy.mockReturnValue({ level: 0, velocityRecoveryPct: 0, repDropPct: 0, isJunkVolume: false });
    // Mean concentric velocity is read from _totalVelocity / _movementSampleCount
    // (getRepMeanVelocity), so set those to make the per-rep mean equal `vel`.
    const decliningRep = (i: number, vel: number): StoredRep => ({
      id: `d-rep-${i}`,
      setId: 'd1',
      index: i,
      repNumber: i + 1,
      concentric: {
        ...EMPTY_PHASE,
        peakVelocity: vel,
        _totalVelocity: vel * 4,
        _movementSampleCount: 4,
      },
      eccentric: { ...EMPTY_PHASE, peakVelocity: vel * 0.6 },
    });
    const set: StoredSet = {
      id: 'd1',
      sessionId: 'sess-nf',
      startedAt: '2025-01-01T00:00:00.000Z',
      endedAt: '2025-01-01T00:00:30.000Z',
      partial: false,
      trainingMode: 'WeightTraining',
      weightLbs: 60,
      reps: [decliningRep(0, 1.0), decliningRep(1, 0.75), decliningRep(2, 0.5)],
    };
    const state = makeStateWithStore({ getSetsForSession: vi.fn(async () => [set]) });
    const { server, tools } = makeFakeServer();
    const placeholders = makePlaceholders(server);
    registerMetricsTools(server, state, placeholders);

    const result = await callTool(tools, { pipeline: 'session.fatigue', sessionId: 'sess-nf' });
    expect(result.isError).toBeUndefined();
    const payload = parsePayload(result) as {
      level: number;
      withinSetFatigue: { max: number; perSet: number[] };
    };
    expect(payload.level).toBeGreaterThan(0);
    expect(payload.withinSetFatigue.max).toBeGreaterThan(0);
    expect(payload.withinSetFatigue.perSet).toHaveLength(1);
  });
});

describe('metrics.compute — session.strength', () => {
  let spy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    spy = vi.spyOn(analytics, 'computeStrengthEstimate').mockReturnValue({
      estimated1RM: 250,
      confidence: 0.8,
      source: 'reps',
    });
  });
  afterEach(() => spy.mockRestore());

  it('dispatches session sets + weights to computeStrengthEstimate', async () => {
    const sets = [makeSet('s1', 'sess-S', 200), makeSet('s2', 'sess-S', 220)];
    const state = makeStateWithStore({
      getSetsForSession: vi.fn(async () => sets),
    });
    const { server, tools } = makeFakeServer();
    const placeholders = makePlaceholders(server);
    registerMetricsTools(server, state, placeholders);

    const result = await callTool(tools, {
      pipeline: 'session.strength',
      sessionId: 'sess-S',
    });

    expect(spy).toHaveBeenCalledTimes(1);
    const [, weights] = spy.mock.calls[0] ?? [];
    expect(weights).toEqual([200, 220]);
    expect(result.isError).toBeUndefined();
    expect((parsePayload(result) as { estimated1RM: number }).estimated1RM).toBe(250);
  });
});

describe('metrics.compute — quality.rep and session.readiness', () => {
  it('quality.rep dispatches to assessRepQuality with a baseline built from baselineSetId', async () => {
    const target = makeSet('target-set');
    const baseline = makeSet('baseline-set');
    const assessSpy = vi.spyOn(analytics, 'assessRepQuality').mockReturnValue({} as never);
    const buildSpy = vi.spyOn(analytics, 'createTechniqueBaseline');
    const state = makeStateWithStore({
      getSet: vi.fn(async (id: string) => (id === 'target-set' ? target : baseline)),
    });
    const { server, tools } = makeFakeServer();
    const placeholders = makePlaceholders(server);
    registerMetricsTools(server, state, placeholders);

    const result = await callTool(tools, {
      pipeline: 'quality.rep',
      setId: 'target-set',
      baselineSetId: 'baseline-set',
    });

    expect(buildSpy).toHaveBeenCalledOnce();
    expect(assessSpy).toHaveBeenCalled();
    expect(result.isError).toBeUndefined();
    assessSpy.mockRestore();
    buildSpy.mockRestore();
  });

  it('session.readiness dispatches to computeReadiness with first-rep velocities from each session', async () => {
    const target = makeSet('s1', 'sess-target');
    const baseline = makeSet('s1', 'sess-baseline');
    const readinessSpy = vi
      .spyOn(analytics, 'computeReadiness')
      .mockReturnValue({ zone: 'green' } as never);
    const state = makeStateWithStore({
      getSetsForSession: vi.fn(async (id: string) => [id === 'sess-target' ? target : baseline]),
      getBaseline: vi.fn(async () => makeBaselineRow('CALIBRATED', 0.9)),
    });
    const { server, tools } = makeFakeServer();
    const placeholders = makePlaceholders(server);
    registerMetricsTools(server, state, placeholders);

    const result = await callTool(tools, {
      pipeline: 'session.readiness',
      sessionId: 'sess-target',
      baselineSessionId: 'sess-baseline',
    });

    expect(readinessSpy).toHaveBeenCalledOnce();
    expect(result.isError).toBeUndefined();
    // B57 wraps the estimate; the estimate itself is still passed through raw.
    expect((parsePayload(result) as GatedReadiness).readiness).toEqual({ zone: 'green' });
    readinessSpy.mockRestore();
  });
});

// ─── B57: baseline-gated readiness ────────────────────────────────────────

interface GatedReadiness {
  readiness: unknown;
  observed: { actualVelocityMps: number; baselineVelocityMps: number };
  gate: FeatureGateVerdict;
  basis?: string;
  note?: string;
  zoneVerdict?: 'as-read' | 'tolerated';
  dietPhaseContext?: { phase: string; weeksInPhase: number | null; toleranceApplied: boolean };
}

describe('metrics.compute — session.readiness baseline gating (B57)', () => {
  let readinessSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    readinessSpy = vi
      .spyOn(analytics, 'computeReadiness')
      .mockReturnValue({ zone: 'green' } as never);
  });
  afterEach(() => {
    readinessSpy.mockRestore();
  });

  function stateFor(overrides: Parameters<typeof makeStateWithStore>[0] = {}): ServerState {
    const target = makeSet('s1', 'sess-target');
    const baseline = makeSet('s2', 'sess-baseline');
    return makeStateWithStore({
      getSetsForSession: vi.fn(async (id: string) => [id === 'sess-target' ? target : baseline]),
      ...overrides,
    });
  }

  async function run(state: ServerState): Promise<ToolResult> {
    const { server, tools } = makeFakeServer();
    registerMetricsTools(server, state, makePlaceholders(server));
    return callTool(tools, {
      pipeline: 'session.readiness',
      sessionId: 'sess-target',
      baselineSessionId: 'sess-baseline',
    });
  }

  it('activates fully against a CALIBRATED baseline', async () => {
    // Arrange
    const state = stateFor({ getBaseline: vi.fn(async () => makeBaselineRow('CALIBRATED', 0.9)) });

    // Act
    const body = parsePayload(await run(state)) as GatedReadiness;

    // Assert
    expect(body.gate.activation).toBe('full');
    expect(body.gate.observedState).toBe('CALIBRATED');
    expect(body.readiness).toEqual({ zone: 'green' });
  });

  it('still answers, flagged degraded, when the baseline only knows the movement shape', async () => {
    // Arrange
    const state = stateFor({ getBaseline: vi.fn(async () => makeBaselineRow('SHAPE_ONLY', 0.3)) });

    // Act
    const body = parsePayload(await run(state)) as GatedReadiness;

    // Assert: degraded means hedged, NOT missing
    expect(body.gate.activation).toBe('degraded');
    expect(body.readiness).toEqual({ zone: 'green' });
    expect(body.gate.userMessage.length).toBeGreaterThan(0);
  });

  it('withholds the estimate but still reports both observed velocities with no baseline row', async () => {
    // Arrange
    const state = stateFor({ getBaseline: vi.fn(async () => undefined) });

    // Act
    const result = await run(state);
    const body = parsePayload(result) as GatedReadiness;

    // Assert: inconclusive, not an error
    expect(result.isError).toBeUndefined();
    expect(body.readiness).toBeNull();
    expect(body.gate.evaluable).toBe(false);
    expect(typeof body.observed.actualVelocityMps).toBe('number');
    expect(typeof body.observed.baselineVelocityMps).toBe('number');
  });

  it('does not compute a readiness estimate at all when the gate withholds', async () => {
    // Arrange
    const state = stateFor({ getBaseline: vi.fn(async () => makeBaselineRow('COLD', 0)) });

    // Act
    const body = parsePayload(await run(state)) as GatedReadiness;

    // Assert
    expect(body.gate.activation).toBe('withheld');
    expect(body.readiness).toBeNull();
    expect(readinessSpy).not.toHaveBeenCalled();
  });

  it('withholds rather than throwing when the baseline session names no exercise', async () => {
    // Arrange: no exerciseId means no key to look a baseline up under
    const state = stateFor({
      getSession: vi.fn(async (id: string) =>
        id === 'sess-baseline' ? makeSession(id, null) : makeSession(id),
      ),
      getBaseline: vi.fn(async () => makeBaselineRow('CALIBRATED', 0.9)),
    });

    // Act
    const result = await run(state);
    const body = parsePayload(result) as GatedReadiness;

    // Assert
    expect(result.isError).toBeUndefined();
    expect(body.gate.evaluable).toBe(false);
    expect(body.gate.activation).toBe('withheld');
    expect(body.readiness).toBeNull();
    expect(readinessSpy).not.toHaveBeenCalled();
  });
});

// ─── VW-269: readiness has no primary-literature validation; heavy probe ──

describe('metrics.compute — session.readiness probe selection (VW-269)', () => {
  let readinessSpy: ReturnType<typeof vi.spyOn>;
  let velocitySpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    readinessSpy = vi
      .spyOn(analytics, 'computeReadiness')
      .mockReturnValue({ zone: 'green' } as never);
    velocitySpy = vi.spyOn(analytics, 'getSetFirstRepVelocity');
  });
  afterEach(() => {
    readinessSpy.mockRestore();
    velocitySpy.mockRestore();
  });

  /** The `setId` of the FIRST set `getSetFirstRepVelocity` was called on. */
  function firstReadSetId(spy: ReturnType<typeof vi.spyOn>): string | undefined {
    const call = spy.mock.calls[0] as [{ reps: { setId: string }[] }] | undefined;
    return call?.[0]?.reps[0]?.setId;
  }

  it('always reports basis "heuristic" and a non-empty validation note', async () => {
    // Arrange
    const target = makeSet('s1', 'sess-target');
    const baseline = makeSet('s1', 'sess-baseline');
    const state = makeStateWithStore({
      getSetsForSession: vi.fn(async (id: string) => [id === 'sess-target' ? target : baseline]),
      getBaseline: vi.fn(async () => makeBaselineRow('CALIBRATED', 0.9)),
    });
    const { server, tools } = makeFakeServer();
    registerMetricsTools(server, state, makePlaceholders(server));

    // Act
    const body = parsePayload(
      await callTool(tools, {
        pipeline: 'session.readiness',
        sessionId: 'sess-target',
        baselineSessionId: 'sess-baseline',
      }),
    ) as GatedReadiness;

    // Assert: unconditional, even against a fully CALIBRATED baseline
    expect(body.basis).toBe('heuristic');
    expect(body.note?.length).toBeGreaterThan(0);
    expect(body.note).toContain('no published study');
  });

  it("defaults to the heaviest pre-working-load warm-up set, not the session's first rep", async () => {
    // Arrange: performed in order light warm-up -> heavy warm-up -> working set.
    // Old behaviour would read the light warm-up (index 0); reading the
    // working set itself would also be wrong — the probe stays PRE-working.
    const lightWarmup = { ...makeSet('light', 'sess-target', 60), setPurpose: 'warmup' as const };
    const heavyWarmup = { ...makeSet('heavy', 'sess-target', 88), setPurpose: 'warmup' as const };
    const working = { ...makeSet('work', 'sess-target', 100), setPurpose: 'working' as const };
    const baseline = makeSet('s1', 'sess-baseline');
    const state = makeStateWithStore({
      getSetsForSession: vi.fn(async (id: string) =>
        id === 'sess-target' ? [lightWarmup, heavyWarmup, working] : [baseline],
      ),
      getBaseline: vi.fn(async () => makeBaselineRow('CALIBRATED', 0.9)),
    });
    const { server, tools } = makeFakeServer();
    registerMetricsTools(server, state, makePlaceholders(server));

    // Act
    await callTool(tools, {
      pipeline: 'session.readiness',
      sessionId: 'sess-target',
      baselineSessionId: 'sess-baseline',
    });

    // Assert
    expect(firstReadSetId(velocitySpy)).toBe('heavy');
  });

  it('falls back to the legacy first-rep-of-session probe when probeLoad is "legacyFirstRep"', async () => {
    // Arrange: same ramp as above.
    const lightWarmup = { ...makeSet('light', 'sess-target', 60), setPurpose: 'warmup' as const };
    const heavyWarmup = { ...makeSet('heavy', 'sess-target', 88), setPurpose: 'warmup' as const };
    const baseline = makeSet('s1', 'sess-baseline');
    const state = makeStateWithStore({
      getSetsForSession: vi.fn(async (id: string) =>
        id === 'sess-target' ? [lightWarmup, heavyWarmup] : [baseline],
      ),
      getBaseline: vi.fn(async () => makeBaselineRow('CALIBRATED', 0.9)),
    });
    const { server, tools } = makeFakeServer();
    registerMetricsTools(server, state, makePlaceholders(server));

    // Act
    await callTool(tools, {
      pipeline: 'session.readiness',
      sessionId: 'sess-target',
      baselineSessionId: 'sess-baseline',
      probeLoad: 'legacyFirstRep',
    });

    // Assert
    expect(firstReadSetId(velocitySpy)).toBe('light');
  });
});

// ─── VW-269 review: pin the legacy path against a real, unmocked computation
// so `probeLoad: "legacyFirstRep"` is proven equal to the pre-PR reading on
// the same fixture the new default reads differently from — NEITHER
// `computeReadiness` NOR `getSetFirstRepVelocity` is mocked here.

describe('metrics.compute — session.readiness pinned values, legacy vs default (VW-269)', () => {
  // Same ramp shape as the selection tests above (light 60 lb / heavy 88 lb /
  // working 100 lb), but each first rep carries a REAL mean concentric
  // velocity instead of the zeroed-out phase `makeRep` produces, so
  // `computeReadiness` runs its actual zone/ratio/confidence math.
  const lightWarmup = {
    ...makeSetWithFirstRepVelocity('light', 'sess-target', 60, 1.2),
    setPurpose: 'warmup' as const,
  };
  const heavyWarmup = {
    ...makeSetWithFirstRepVelocity('heavy', 'sess-target', 88, 0.6),
    setPurpose: 'warmup' as const,
  };
  const baseline = makeSetWithFirstRepVelocity('base', 'sess-baseline', 100, 1.0);

  function stateFor(): ServerState {
    return makeStateWithStore({
      getSetsForSession: vi.fn(async (id: string) =>
        id === 'sess-target' ? [lightWarmup, heavyWarmup] : [baseline],
      ),
      getBaseline: vi.fn(async () => makeBaselineRow('CALIBRATED', 0.9)),
    });
  }

  async function run(args: Record<string, unknown>): Promise<GatedReadiness> {
    const { server, tools } = makeFakeServer();
    registerMetricsTools(server, stateFor(), makePlaceholders(server));
    return parsePayload(
      await callTool(tools, {
        pipeline: 'session.readiness',
        sessionId: 'sess-target',
        baselineSessionId: 'sess-baseline',
        ...args,
      }),
    ) as GatedReadiness;
  }

  it('legacyFirstRep reproduces the pre-PR first-rep-of-session reading exactly: 1.2/1.0 -> green', async () => {
    // Arrange / Act: pre-PR code always read the light warm-up (index 0).
    const body = await run({ probeLoad: 'legacyFirstRep' });

    // Assert: computeReadiness(1.2, 1.0) = ratio 1.2, zone green (>= 0.95),
    // confidence min(1, 0.6 + min(|1.2-0.95|,|1.2-0.85|)*4) = min(1, 1.6) = 1.
    expect(body.observed).toEqual({ actualVelocityMps: 1.2, baselineVelocityMps: 1.0 });
    expect(body.readiness).toEqual({ zone: 'green', velocityRatio: 1.2, confidence: 1 });
  });

  it('the new default reads the heavy warm-up instead and gets a DIFFERENT verdict: 0.6/1.0 -> red', async () => {
    // Arrange / Act: no probeLoad — the new default.
    const body = await run({});

    // Assert: computeReadiness(0.6, 1.0) = ratio 0.6, zone red (< 0.85),
    // confidence min(1, 0.6 + min(|0.6-0.95|,|0.6-0.85|)*4) = min(1, 1.6) = 1.
    expect(body.observed).toEqual({ actualVelocityMps: 0.6, baselineVelocityMps: 1.0 });
    expect(body.readiness).toEqual({ zone: 'red', velocityRatio: 0.6, confidence: 1 });
  });
});

// VW-277: a yellow zone in a long cut is the phase, not a stall. The fixture is
// a 7% velocity dip (0.93/1.0) — inside the 8.75% a week-6 cut earns, outside
// the unwidened 5%.
describe('metrics.compute — session.readiness diet-phase tolerance (VW-277)', () => {
  const probe = {
    ...makeSetWithFirstRepVelocity('probe', 'sess-target', 88, 0.93),
    setPurpose: 'warmup' as const,
  };
  const baseline = makeSetWithFirstRepVelocity('base', 'sess-baseline', 100, 1.0);

  function declared(phase: string, startedAt: string): Record<string, string> {
    return { id: 'dp-1', userId: 'local', phase, startedAt, declaredAt: startedAt };
  }

  async function run(phase?: Record<string, string>): Promise<GatedReadiness> {
    const state = makeStateWithStore({
      getSetsForSession: vi.fn(async (id: string) => (id === 'sess-target' ? [probe] : [baseline])),
      getBaseline: vi.fn(async () => makeBaselineRow('CALIBRATED', 0.9)),
      getDietPhaseCovering: vi.fn(async () => phase),
    });
    const { server, tools } = makeFakeServer();
    registerMetricsTools(server, state, makePlaceholders(server));
    return parsePayload(
      await callTool(tools, {
        pipeline: 'session.readiness',
        sessionId: 'sess-target',
        baselineSessionId: 'sess-baseline',
      }),
    ) as GatedReadiness;
  }

  it('relays the zone as read when no phase is declared', async () => {
    const body = await run();

    expect(body.readiness).toMatchObject({ zone: 'yellow', velocityRatio: 0.93 });
    expect(body.zoneVerdict).toBe('as-read');
    expect(body.dietPhaseContext).toEqual({
      phase: 'unknown',
      weeksInPhase: null,
      toleranceApplied: false,
    });
  });

  it('tolerates the same dip in week 6 of a cut, without rewriting the zone', async () => {
    // The probe set is dated 2025-01-01; the phase opened 38 days earlier.
    const body = await run(declared('fat-loss', '2024-11-24T00:00:00.000Z'));

    expect(body.readiness).toMatchObject({ zone: 'yellow', velocityRatio: 0.93 });
    expect(body.zoneVerdict).toBe('tolerated');
    expect(body.dietPhaseContext).toEqual({
      phase: 'fat-loss',
      weeksInPhase: 6,
      toleranceApplied: true,
    });
  });

  it('leaves the same dip as read in a gain phase', async () => {
    const body = await run(declared('gain', '2024-11-24T00:00:00.000Z'));

    expect(body.zoneVerdict).toBe('as-read');
    expect(body.dietPhaseContext?.phase).toBe('gain');
  });

  it('never tolerates a zone the B57 gate already withheld', async () => {
    const state = makeStateWithStore({
      getSetsForSession: vi.fn(async (id: string) => (id === 'sess-target' ? [probe] : [baseline])),
      getDietPhaseCovering: vi.fn(async () => declared('fat-loss', '2024-11-24T00:00:00.000Z')),
    });
    const { server, tools } = makeFakeServer();
    registerMetricsTools(server, state, makePlaceholders(server));

    const body = parsePayload(
      await callTool(tools, {
        pipeline: 'session.readiness',
        sessionId: 'sess-target',
        baselineSessionId: 'sess-baseline',
      }),
    ) as GatedReadiness;

    expect(body.readiness).toBeNull();
    expect(body.zoneVerdict).toBe('as-read');
    expect(body.dietPhaseContext?.phase).toBe('fat-loss');
  });
});

describe('metrics.compute — input validation', () => {
  it('returns INVALID_INPUT for an unknown pipeline literal', async () => {
    const state = makeStateWithStore();
    const { server, tools } = makeFakeServer();
    const placeholders = makePlaceholders(server);
    registerMetricsTools(server, state, placeholders);

    const result = await callTool(tools, { pipeline: 'nope', setId: 'x' });

    expect(result.isError).toBe(true);
    expect((parsePayload(result) as { code: string }).code).toBe('INVALID_INPUT');
  });
});

describe('metrics.compute — registration', () => {
  it('replaces the placeholder via update({ callback }) so the live handler is reachable', async () => {
    const updateSpy = vi.fn();
    const placeholderTool: RegisteredTool = {
      update: updateSpy,
    } as unknown as RegisteredTool;
    const placeholders = new Map<string, RegisteredTool>([['metrics.compute', placeholderTool]]);
    const server = { tool: vi.fn() } as unknown as McpServer;
    const state = makeStateWithStore();

    registerMetricsTools(server, state, placeholders);

    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(updateSpy.mock.calls[0]?.[0]).toHaveProperty('callback');
  });
});

// ─── vbt.rir (VW-134) ─────────────────────────────────────────────────────

/** The `vbt.rir` response, mirrored for assertions (the impl's type is private). */
interface RirAxis {
  axis: string;
  level: string;
  reasoning: string;
  userMessage: string;
  improvementPath: string;
}
interface RirRep {
  repIndex: number;
  rir: number;
  range: { low: number; high: number };
  confidence: string;
  peakVelocity: number;
  meanVelocity: number;
  inputDomain: string;
  velocityLossPct: number;
}
interface RirPayload {
  final: RirRep;
  perRep: RirRep[];
  baselineMaxVelocity: number;
  repsInSet: { value: number; source: string };
  basis: string;
  caveat: string | null;
  confidence: {
    modelCalibration: RirAxis;
    inputDomain: RirAxis;
    baselineMaturity: FeatureGateVerdict;
  };
}

describe('metrics.compute — vbt.rir', () => {
  /** Register the tool against a state and hand back the captured handlers. */
  function registerAndCapture(state: ServerState): Map<string, RegisteredHandler> {
    const { server, tools } = makeFakeServer();
    registerMetricsTools(server, state, makePlaceholders(server));
    return tools;
  }

  /** A set whose reps SLOW DOWN, so velocity loss is real rather than zero. */
  function decayingSet(id: string, peaks: number[], means: number[] = []): StoredSet {
    const base = makeSet(id);
    return {
      ...base,
      exerciseId: 'bench-press',
      reps: peaks.map((peak, i) => ({
        ...makeRep(id, i),
        concentric: {
          ...EMPTY_PHASE,
          peakVelocity: peak,
          _totalVelocity: means[i] ?? 0,
          _movementSampleCount: means[i] === undefined ? 0 : 1,
        },
      })),
    };
  }

  const PEAKS = [0.8, 0.7, 0.6, 0.45];
  // Each mean sits below its peak, as on any real rep.
  const MEANS = [0.65, 0.55, 0.45, 0.35];

  it('estimates every rep and reports the final rep as the headline', async () => {
    const set = decayingSet('set-rir', PEAKS);
    const state = makeStateWithStore({ getSet: vi.fn(async () => set) });
    const tools = registerAndCapture(state);

    const payload = await callTool(tools, { pipeline: 'vbt.rir', setId: 'set-rir' });
    const body = parsePayload(payload) as RirPayload;

    expect(body.perRep).toHaveLength(PEAKS.length);
    expect(body.perRep.map((r) => r.repIndex)).toEqual([1, 2, 3, 4]);
    expect(body.final).toEqual(body.perRep[PEAKS.length - 1]);
    // Baseline is the set's FASTEST rep, not rep 1's -- here they coincide, so
    // assert the value rather than the position.
    expect(body.baselineMaxVelocity).toBeCloseTo(0.8, 6);
  });

  it('derives velocity loss from the set peak, rising as the reps slow', async () => {
    const set = decayingSet('set-rir', PEAKS);
    const state = makeStateWithStore({ getSet: vi.fn(async () => set) });
    const tools = registerAndCapture(state);

    const body = parsePayload(
      await callTool(tools, { pipeline: 'vbt.rir', setId: 'set-rir' }),
    ) as RirPayload;

    const losses = body.perRep.map((r) => r.velocityLossPct);
    expect(losses[0]).toBeCloseTo(0, 6); // the fastest rep has lost nothing
    expect(losses[3]).toBeCloseTo(((0.8 - 0.45) / 0.8) * 100, 6);
    for (let i = 1; i < losses.length; i++) expect(losses[i]).toBeGreaterThan(losses[i - 1]);
  });

  it('uses the set peak as baseline even when rep 1 is a slow engagement artifact', async () => {
    // Rep 1 crawls (cable takeup); the real work starts at rep 2. Anchoring on
    // rep 1 would make every later rep look faster than baseline.
    const set = decayingSet('set-rir', [0.05, 0.9, 0.8, 0.6]);
    const state = makeStateWithStore({ getSet: vi.fn(async () => set) });
    const tools = registerAndCapture(state);

    const body = parsePayload(
      await callTool(tools, { pipeline: 'vbt.rir', setId: 'set-rir' }),
    ) as RirPayload;

    expect(body.baselineMaxVelocity).toBeCloseTo(0.9, 6);
    // Every loss stays non-negative -- nothing is "faster than the baseline".
    for (const r of body.perRep) expect(r.velocityLossPct).toBeGreaterThanOrEqual(0);
  });

  it('VW-168: takes the denominator from the eligible reps, not a positioning pull', async () => {
    // A rope-positioning pull opens the set: ~1 m of cable at ~1.6 m/s against
    // working reps of ~0.5 m at ~0.85 m/s. Left in, it becomes the baseline and
    // every real rep reads as a ~50% loss.
    const reps = [
      makeShapedRep(1, POSITIONING_PULL),
      ...makeWorkingSet(3).map((rep, i) => ({ ...rep, repNumber: i + 2 })),
    ];
    const set: StoredSet = {
      ...makeSet('set-rir'),
      exerciseId: 'bench-press',
      reps: reps.map((rep, i) => ({ ...rep, id: `rep-${i}`, setId: 'set-rir', index: i })),
    };
    const state = makeStateWithStore({ getSet: vi.fn(async () => set) });
    const tools = registerAndCapture(state);

    const body = parsePayload(
      await callTool(tools, { pipeline: 'vbt.rir', setId: 'set-rir' }),
    ) as RirPayload;

    expect(body.baselineMaxVelocity).toBeCloseTo(WORKING_REP.peakMps, 6);
    // The pull is still SCORED — excluded from setting the baseline, not from
    // the response.
    expect(body.perRep).toHaveLength(reps.length);
  });

  it('names all three confidence axes and never returns a bare number', async () => {
    const set = decayingSet('set-rir', PEAKS);
    const state = makeStateWithStore({ getSet: vi.fn(async () => set) });
    const tools = registerAndCapture(state);

    const body = parsePayload(
      await callTool(tools, { pipeline: 'vbt.rir', setId: 'set-rir' }),
    ) as RirPayload;

    expect(body.confidence.modelCalibration.axis).toBe('model-calibration');
    expect(body.confidence.inputDomain.axis).toBe('input-domain');
    expect(body.confidence.baselineMaturity.feature).toBe('rir-estimate');
    // The model axis is a property of the shipped coefficients, not the user.
    expect(body.confidence.modelCalibration.level).toBe('low');
    // Populated at every level, per VW-151 -- including the improvement path.
    for (const axis of [body.confidence.modelCalibration, body.confidence.inputDomain]) {
      expect(axis.userMessage.length).toBeGreaterThan(0);
      expect(axis.improvementPath.length).toBeGreaterThan(0);
    }
  });

  it('STILL SHIPS the estimate when the baseline gate withholds (B57 is advisory)', async () => {
    // No baseline row at all -> the gate withholds. The number must survive:
    // silence reads as breakage, a hedge reads as honesty.
    const set = decayingSet('set-rir', PEAKS);
    const state = makeStateWithStore({
      getSet: vi.fn(async () => set),
      getBaseline: vi.fn(async () => undefined),
    });
    const tools = registerAndCapture(state);

    const body = parsePayload(
      await callTool(tools, { pipeline: 'vbt.rir', setId: 'set-rir' }),
    ) as RirPayload;

    expect(body.confidence.baselineMaturity.activation).toBe('withheld');
    expect(body.confidence.baselineMaturity.evaluable).toBe(false);
    expect(typeof body.final.rir).toBe('number');
    expect(body.perRep).toHaveLength(PEAKS.length);
  });

  it('grades the gate off the set exercise when a calibrated baseline exists', async () => {
    const set = decayingSet('set-rir', PEAKS);
    const state = makeStateWithStore({
      getSet: vi.fn(async () => set),
      getBaseline: vi.fn(async () => makeBaselineRow('CALIBRATED', 0.9)),
    });
    const tools = registerAndCapture(state);

    const body = parsePayload(
      await callTool(tools, { pipeline: 'vbt.rir', setId: 'set-rir' }),
    ) as RirPayload;

    expect(body.confidence.baselineMaturity.evaluable).toBe(true);
    expect(body.confidence.baselineMaturity.activation).not.toBe('withheld');
  });

  it('reports the set as unevaluable when it names no exercise', async () => {
    const { exerciseId: _dropped, ...noExercise } = decayingSet('set-rir', PEAKS);
    const state = makeStateWithStore({ getSet: vi.fn(async () => noExercise as StoredSet) });
    const tools = registerAndCapture(state);

    const body = parsePayload(
      await callTool(tools, { pipeline: 'vbt.rir', setId: 'set-rir' }),
    ) as RirPayload;

    // "We never looked" -- not the same as a graded-and-thin baseline.
    expect(body.confidence.baselineMaturity.evaluable).toBe(false);
  });

  it('records where repsInSet came from, and honours a supplied targetReps', async () => {
    const set = decayingSet('set-rir', PEAKS);
    const state = makeStateWithStore({ getSet: vi.fn(async () => set) });
    const tools = registerAndCapture(state);

    const implied = parsePayload(
      await callTool(tools, { pipeline: 'vbt.rir', setId: 'set-rir' }),
    ) as RirPayload;
    expect(implied.repsInSet).toEqual({ value: 4, source: 'actualRepCount' });

    const targeted = parsePayload(
      await callTool(tools, { pipeline: 'vbt.rir', setId: 'set-rir', targetReps: 10 }),
    ) as RirPayload;
    expect(targeted.repsInSet).toEqual({ value: 10, source: 'targetReps' });
    // A set cut short of its target is not read as one taken to the end, so
    // the rep-progress term differs and the estimate moves.
    expect(targeted.final.rir).not.toBeCloseTo(implied.final.rir, 6);
  });

  // VW-310: the two `vbt.rir` cases pinned BEFORE the fitted-model routing
  // landed, so a regression here means the no-row path moved.
  it('pins the profile-estimate numbers for the no-fitted-row case (VW-310 baseline)', async () => {
    const set = decayingSet('set-rir', PEAKS);
    const state = makeStateWithStore({ getSet: vi.fn(async () => set) });
    const tools = registerAndCapture(state);

    const body = parsePayload(
      await callTool(tools, { pipeline: 'vbt.rir', setId: 'set-rir' }),
    ) as RirPayload;

    expect(body.basis).toBe('profile-estimate');
    expect(body.caveat).toContain('no fitted RIR-velocity curve');
    expect(body.final.rir).toBeCloseTo(1.09375, 6);
    expect(body.final.range).toEqual({ low: 0, high: 3 });
    // VW-485: placeholder coefficients never read 'high'; WA's own domain grade survives.
    expect(body.final.confidence).toBe('low');
    expect(body.final.inputDomain).toBe('high');
    expect(body.confidence.modelCalibration.level).toBe('low');
  });

  /** A `StoredRirVelocityModel`-shaped row, deliberately untyped like the store returns it. */
  function fittedRirRow(
    interceptMps: number,
    slopeMpsPerRir: number,
    rirErrorReps = 0.5,
  ): { model: Record<string, unknown> } {
    return {
      model: {
        form: 'linear',
        version: RIR_VELOCITY_MODEL_VERSION,
        resistanceFamily: 'constant',
        interceptMps,
        slopeMpsPerRir,
        r2: 0.9,
        seeMps: 0.05,
        rirErrorReps,
        pointCount: 12,
        setCount: 3,
        sessionCount: 2,
        rirRange: [0, 5],
        intensityRange: [0.7, 0.9],
        anchorSources: { failure: 2, selfReport: 1 },
        observedFrom: '2026-08-01T00:00:00.000Z',
        observedTo: '2026-09-01T00:00:00.000Z',
      },
    };
  }

  it('VW-310: routes through the fitted curve when one exists, and reports basis "fitted"', async () => {
    const set = decayingSet('set-rir', PEAKS, MEANS);
    const state = makeStateWithStore({
      getSet: vi.fn(async () => set),
      getRirVelocityModel: vi.fn(async () => fittedRirRow(0.3, 0.05)),
    });
    const tools = registerAndCapture(state);

    const body = parsePayload(
      await callTool(tools, { pipeline: 'vbt.rir', setId: 'set-rir' }),
    ) as RirPayload;

    expect(body.basis).toBe('fitted');
    expect(body.caveat).toBeNull();
    // Final rep's mean is 0.35 m/s: (0.35 - 0.3) / 0.05 = 1.
    expect(body.final.rir).toBeCloseTo(1, 6);
    expect(body.final.meanVelocity).toBeCloseTo(0.35, 6);
  });

  it('VW-485: grades a fitted reading by the curve own error, never high past the trust bound', async () => {
    const read = async (rirErrorReps: number): Promise<RirPayload> => {
      const state = makeStateWithStore({
        getSet: vi.fn(async () => decayingSet('set-rir', PEAKS, MEANS)),
        getRirVelocityModel: vi.fn(async () => fittedRirRow(0.3, 0.05, rirErrorReps)),
      });
      const payload = await callTool(registerAndCapture(state), {
        pipeline: 'vbt.rir',
        setId: 'set-rir',
      });
      return parsePayload(payload) as RirPayload;
    };

    const tight = await read(1.5);
    const wide = await read(1.51);

    // Both final reads sit inside the fitted RIR range, so only the fit error differs.
    expect(tight.final.inputDomain).toBe('high');
    expect(wide.final.inputDomain).toBe('high');
    expect(tight.final.confidence).toBe('high');
    expect(tight.confidence.modelCalibration.level).toBe('high');
    expect(wide.final.confidence).toBe('medium');
    expect(wide.confidence.modelCalibration.level).toBe('medium');
  });

  it('VW-483: reads the fitted curve with mean velocity, where the peak over-stated RIR', async () => {
    const set = decayingSet('set-rir', PEAKS, MEANS);
    const state = makeStateWithStore({
      getSet: vi.fn(async () => set),
      getRirVelocityModel: vi.fn(async () => fittedRirRow(0.3, 0.05)),
    });

    const body = parsePayload(
      await callTool(registerAndCapture(state), { pipeline: 'vbt.rir', setId: 'set-rir' }),
    ) as RirPayload;

    // The final rep's peak (0.45 m/s) would read (0.45 - 0.3) / 0.05 = 3 RIR.
    const peakRead = (PEAKS[3]! - 0.3) / 0.05;
    expect(body.perRep.map((r) => r.rir)).toEqual([7, 5, 3, 1]);
    expect(body.final.rir).toBeLessThan(peakRead);
  });

  it('VW-310: two lifters with different fitted curves get different RIR for the same velocity', async () => {
    const set = decayingSet('set-rir', PEAKS, MEANS);
    const lifterA = makeStateWithStore({
      getSet: vi.fn(async () => set),
      getRirVelocityModel: vi.fn(async () => fittedRirRow(0.3, 0.05)),
    });
    const lifterB = makeStateWithStore({
      getSet: vi.fn(async () => set),
      getRirVelocityModel: vi.fn(async () => fittedRirRow(0.2, 0.1)),
    });

    const bodyA = parsePayload(
      await callTool(registerAndCapture(lifterA), { pipeline: 'vbt.rir', setId: 'set-rir' }),
    ) as RirPayload;
    const bodyB = parsePayload(
      await callTool(registerAndCapture(lifterB), { pipeline: 'vbt.rir', setId: 'set-rir' }),
    ) as RirPayload;

    expect(bodyA.basis).toBe('fitted');
    expect(bodyB.basis).toBe('fitted');
    expect(bodyA.final.rir).not.toBeCloseTo(bodyB.final.rir, 6);
  });

  it('returns NOT_FOUND for a missing set, and for a set with no reps', async () => {
    const missing = makeStateWithStore();
    expect(
      await callTool(registerAndCapture(missing), { pipeline: 'vbt.rir', setId: 'nope' }),
    ).toMatchObject({ isError: true });

    const empty = { ...makeSet('set-empty'), reps: [] };
    const noReps = makeStateWithStore({ getSet: vi.fn(async () => empty) });
    expect(
      await callTool(registerAndCapture(noReps), { pipeline: 'vbt.rir', setId: 'set-empty' }),
    ).toMatchObject({ isError: true });
  });
});

// Reference textResult import to keep the dependency obvious for AC-20.
void textResult;
// Reference unused fixture types so removing them later breaks the build.
void (null as unknown as StoredSession);

// VW-160: sets recorded before the bridge started converting hold device-native
// mm/s on disk. `toAnalyticsSet` normalises them, so a legacy row answers
// `vbt.set` in the same m/s a row recorded today does. Runs the REAL
// `getSetVelocitySummary` — a spy would assert plumbing, and the point here is
// the number.
describe('metrics.compute — vbt.set on a device_native stored set (VW-160)', () => {
  function legacyRep(setId: string, index: number, peakMms: number): StoredRep {
    return {
      id: `${setId}-rep-${index}`,
      setId,
      index,
      repNumber: index + 1,
      concentric: {
        ...EMPTY_PHASE,
        peakVelocity: peakMms,
        _totalVelocity: peakMms,
        _movementSampleCount: 1,
      },
      eccentric: { ...EMPTY_PHASE },
    };
  }

  it('reports physically plausible m/s, not the ~1000x device-native figure', async () => {
    const set: StoredSet = {
      ...makeSet('legacy-set'),
      velocityUnits: 'device_native',
      reps: [
        legacyRep('legacy-set', 0, 900),
        legacyRep('legacy-set', 1, 800),
        legacyRep('legacy-set', 2, 600),
      ],
    };
    const state = makeStateWithStore({
      getSet: vi.fn(async (id: string) => (id === 'legacy-set' ? set : undefined)),
    });
    const { server, tools } = makeFakeServer();
    const placeholders = makePlaceholders(server);
    registerMetricsTools(server, state, placeholders);

    const result = await callTool(tools, { pipeline: 'vbt.set', setId: 'legacy-set' });
    const summary = parsePayload(result) as { best: number; first: number; last: number };

    // Cable speeds a human can produce. Read 900 / 600 "m/s" before the fix.
    expect(summary.best).toBeCloseTo(0.9, 6);
    expect(summary.first).toBeCloseTo(0.9, 6);
    expect(summary.last).toBeCloseTo(0.6, 6);
  });

  it('leaves a set recorded after the fix untouched', async () => {
    const set: StoredSet = {
      ...makeSet('current-set'),
      velocityUnits: 'meters_per_second',
      reps: [
        legacyRep('current-set', 0, 0.9),
        legacyRep('current-set', 1, 0.8),
        legacyRep('current-set', 2, 0.6),
      ],
    };
    const state = makeStateWithStore({
      getSet: vi.fn(async (id: string) => (id === 'current-set' ? set : undefined)),
    });
    const { server, tools } = makeFakeServer();
    const placeholders = makePlaceholders(server);
    registerMetricsTools(server, state, placeholders);

    const result = await callTool(tools, { pipeline: 'vbt.set', setId: 'current-set' });
    const summary = parsePayload(result) as { best: number; last: number };

    expect(summary.best).toBeCloseTo(0.9, 6);
    expect(summary.last).toBeCloseTo(0.6, 6);
  });
});
