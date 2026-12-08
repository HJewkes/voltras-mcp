// `metrics.compute history.weekly_volume` (VW-144/VW-145/VW-201).
//
// Pins the tool-layer plumbing: listSessions -> getSetsForSession -> mapper
// -> getWeeklySummaries/getVolumeByMuscleGroup, using WA's REAL analytics
// functions (unmocked). Review focus per the brief:
//   1. muscle-group attribution matches `session.volume`'s B47 target-only
//      rule on the VW-561 table — pinned by running both over the same sets.
//   2. guest, warmup/probe/technique, mock-adapter and zero-rep sets are all
//      excluded, one test per exclusion.
//   3. `verdict` is always `null` — no landmark, no threshold anywhere.

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCatalog, type Phase } from '@voltras/workout-analytics';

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
const { ExerciseService } = await import('../../exercises/exercise-service.js');
const { MUSCLE_MAP_VERSION } = await import('../../exercises/muscle-map.js');

import type { McpServer, RegisteredTool } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ServerState } from '../../state/server-state.js';
import type { StoredRep, StoredSession, StoredSet } from '../../store/types.js';
import { HISTORY_SEED_EXERCISES } from '../../exercises/history-seed-catalog.js';
import { SEED_CABLE_EXERCISES } from '../../exercises/seed-catalog.js';
import type { ToolResult } from '../helpers.js';

const EMPTY_PHASE: Phase = {
  samples: [],
  startTime: 0,
  endTime: 0,
  startPosition: 0,
  endPosition: 1,
  _totalVelocity: 0,
  _totalForce: 0,
  _totalLoad: 0,
  _movementSampleCount: 0,
  _totalHoldDuration: 0,
  peakVelocity: 0.5,
  peakForce: 0,
  peakLoad: 0,
};

function makeRep(setId: string, index: number): StoredRep {
  return {
    id: `${setId}-rep-${index}`,
    setId,
    index,
    repNumber: index + 1,
    concentric: { ...EMPTY_PHASE },
    eccentric: { ...EMPTY_PHASE },
  };
}

/** Monday-anchored ISO timestamp, `n` weeks after 2026-07-06 (a Monday). */
function weekStart(n: number): string {
  const ms = Date.parse('2026-07-06T12:00:00.000Z') + n * 7 * 24 * 60 * 60 * 1000;
  return new Date(ms).toISOString();
}

function makeSet(id: string, overrides: Partial<StoredSet> = {}): StoredSet {
  const startedAt = overrides.startedAt ?? weekStart(0);
  return {
    id,
    sessionId: `sess-${id}`,
    startedAt,
    endedAt: startedAt,
    partial: false,
    weightLbs: 100,
    exerciseId: 'back-squat',
    reps: [makeRep(id, 0), makeRep(id, 1)],
    ...overrides,
  };
}

function makeSession(id: string, startedAt: string, exerciseId?: string): StoredSession {
  return { id, startedAt, ...(exerciseId !== undefined ? { exerciseId } : {}) };
}

interface RegisteredHandler {
  callback: (args: unknown, extra?: unknown) => Promise<ToolResult>;
}

function makeFakeServer(): { server: McpServer; tools: Map<string, RegisteredHandler> } {
  const tools = new Map<string, RegisteredHandler>();
  const server = {
    tool: (name: string, _schema: unknown, callback: RegisteredHandler['callback']) => {
      const reg: RegisteredTool = {
        update: ({ callback: cb }: { callback: RegisteredHandler['callback'] }) => {
          tools.set(name, { callback: cb });
        },
      } as unknown as RegisteredTool;
      tools.set(name, { callback });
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

interface MuscleCatalogEntry {
  muscleGroups: string[];
}

function makeState(
  sessions: StoredSession[],
  setsBySession: ReadonlyMap<string, StoredSet[]>,
  opts: {
    adapter?: string;
    catalog?: Record<string, MuscleCatalogEntry>;
    exercises?: ServerState['exercises'];
  } = {},
): ServerState {
  const store = {
    listSessions: vi.fn(async () => sessions),
    getSetsForSession: vi.fn(async (id: string) => setsBySession.get(id) ?? []),
  };
  const catalog = opts.catalog ?? {};
  const exercises = opts.exercises ?? { getById: vi.fn((id: string) => catalog[id]) };
  const config = { adapter: opts.adapter ?? 'node' };
  return { store, exercises, config } as unknown as ServerState;
}

async function callTool(tools: Map<string, RegisteredHandler>, args: unknown): Promise<ToolResult> {
  const reg = tools.get('metrics.compute');
  if (!reg) throw new Error('metrics.compute not registered');
  return reg.callback(args);
}

function parsePayload(result: ToolResult): unknown {
  return JSON.parse(result.content[0].text);
}

interface WeeklyVolumeBody {
  weekly: { weekStart: string; sessionCount: number; totalVolumeLbs: number }[];
  byMuscleGroup: { byMuscleGroup: Record<string, number>; totalVolumeLbs: number };
  setsByMuscle: Record<string, number>;
  doseSetsByMuscle: Record<string, number>;
  muscleMapVersion: string;
  verdict: null;
}

describe('metrics.compute — history.weekly_volume', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-08T12:00:00.000Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('rolls up weekly totals across sessions', async () => {
    const s1 = makeSet('s1', { startedAt: weekStart(0), weightLbs: 100 });
    const s2 = makeSet('s2', { startedAt: weekStart(1), weightLbs: 150 });
    const sessions = [makeSession('sess-s1', weekStart(0)), makeSession('sess-s2', weekStart(1))];
    const setsBySession = new Map([
      ['sess-s1', [s1]],
      ['sess-s2', [s2]],
    ]);
    const state = makeState(sessions, setsBySession);
    const { server, tools } = makeFakeServer();
    registerMetricsTools(server, state, makePlaceholders(server));

    const result = await callTool(tools, { pipeline: 'history.weekly_volume' });

    expect(result.isError).toBeUndefined();
    const body = parsePayload(result) as WeeklyVolumeBody;
    expect(body.weekly).toHaveLength(2);
    expect(body.verdict).toBeNull();
    const totalAcrossWeeks = body.weekly.reduce((sum, w) => sum + w.totalVolumeLbs, 0);
    // weight × reps, summed: 100×2 + 150×2.
    expect(totalAcrossWeeks).toBe(500);
  });

  it('no sessions in the lookback window -> NOT_FOUND', async () => {
    const state = makeState([], new Map());
    const { server, tools } = makeFakeServer();
    registerMetricsTools(server, state, makePlaceholders(server));

    const result = await callTool(tools, { pipeline: 'history.weekly_volume' });

    expect(result.isError).toBe(true);
    expect((parsePayload(result) as { code: string }).code).toBe('NOT_FOUND');
  });

  it("B47 agreement: weekly_volume's muscle attribution matches session.volume's target-only counting", async () => {
    // Unit sets (weight=1lb, 1 rep) make a SET COUNT and a weight×reps
    // VOLUME the same number for any count — the only way to compare
    // `session.volume`'s `setsByMuscle` (a count) against `weekly_volume`'s
    // `byMuscleGroup` (a volume) for literal equality without hardcoding
    // either pipeline's expected output. The exercise carries a SECONDARY
    // muscle group too, so a fraction-across-all-groups bug or a
    // wrong-index bug on EITHER side shows up as a mismatch.
    const set1 = makeSet('s1', {
      exerciseId: 'bench-press',
      weightLbs: 1,
      reps: [makeRep('s1', 0)],
    });
    const set2 = makeSet('s2', {
      exerciseId: 'bench-press',
      weightLbs: 1,
      reps: [makeRep('s2', 0)],
    });
    const session = makeSession('sess-a', weekStart(0), 'bench-press');
    const state = makeState([session], new Map([['sess-a', [set1, set2]]]), {
      catalog: { 'bench-press': { muscleGroups: ['chest', 'triceps'] } },
    });
    const { server, tools } = makeFakeServer();
    registerMetricsTools(server, state, makePlaceholders(server));

    const weeklyResult = await callTool(tools, { pipeline: 'history.weekly_volume' });
    const volumeResult = await callTool(tools, {
      pipeline: 'session.volume',
      sessionId: 'sess-a',
    });

    const weeklyBody = parsePayload(weeklyResult) as WeeklyVolumeBody;
    const volumeBody = parsePayload(volumeResult) as { setsByMuscle: Record<string, number> };

    expect(weeklyBody.byMuscleGroup.byMuscleGroup).toEqual(volumeBody.setsByMuscle);
    // Confirms the comparison actually exercises something rather than two
    // empty objects trivially equalling each other.
    expect(Object.keys(volumeBody.setsByMuscle)).toEqual(['chest']);
  });

  it('counts a set done on two units once in the set reads, and both rows in tonnage (VW-1091)', async () => {
    const left = makeSet('l1', { sessionId: 'sess-a', side: 'left', bilateralGroupId: 'g1' });
    const right = makeSet('r1', { sessionId: 'sess-a', side: 'right', bilateralGroupId: 'g1' });
    const solo = makeSet('s1', { sessionId: 'sess-a' });
    const session = makeSession('sess-a', weekStart(0), 'back-squat');
    const state = makeState([session], new Map([['sess-a', [left, right, solo]]]), {
      catalog: { 'back-squat': { muscleGroups: ['quads'] } },
    });
    const { server, tools } = makeFakeServer();
    registerMetricsTools(server, state, makePlaceholders(server));

    const body = parsePayload(
      await callTool(tools, { pipeline: 'history.weekly_volume' }),
    ) as WeeklyVolumeBody;

    expect(body.setsByMuscle).toEqual({ quads: 2 });
    expect(body.byMuscleGroup.totalVolumeLbs).toBe(600);
  });

  it('sums two same-muscle exercises within one session without double-counting or inflating sessionCount', async () => {
    // ONE physical session training two DIFFERENT exercises whose primary
    // muscle is the SAME — guards the per-(session, exercise) split from
    // silently double-counting if it were ever collapsed back to one
    // `ProcessedSession` per session.
    const press = makeSet('s-press', { exerciseId: 'chest-press', weightLbs: 100 });
    const fly = makeSet('s-fly', { exerciseId: 'cable-fly', weightLbs: 50 });
    const session = makeSession('sess-chest-day', weekStart(0), 'chest-press');
    const state = makeState([session], new Map([['sess-chest-day', [press, fly]]]), {
      catalog: {
        'chest-press': { muscleGroups: ['chest'] },
        'cable-fly': { muscleGroups: ['chest'] },
      },
    });
    const { server, tools } = makeFakeServer();
    registerMetricsTools(server, state, makePlaceholders(server));

    const result = await callTool(tools, { pipeline: 'history.weekly_volume' });

    const body = parsePayload(result) as WeeklyVolumeBody;
    // 100×2 (press) + 50×2 (fly) = 300 — summed, not double-counted.
    expect(body.byMuscleGroup.byMuscleGroup).toEqual({ chest: 300 });
    expect(body.weekly).toHaveLength(1);
    expect(body.weekly[0]?.sessionCount).toBe(1);
  });

  it("excludes a guest lifter's set worked in during the owner's own session", async () => {
    const owner = makeSet('s-owner', { weightLbs: 100 });
    const guest: StoredSet = makeSet('s-guest', { weightLbs: 999, lifter: 'Jordan' });
    const session = makeSession('sess-shared', weekStart(0));
    const state = makeState([session], new Map([['sess-shared', [owner, guest]]]));
    const { server, tools } = makeFakeServer();
    registerMetricsTools(server, state, makePlaceholders(server));

    const result = await callTool(tools, { pipeline: 'history.weekly_volume' });

    const body = parsePayload(result) as WeeklyVolumeBody;
    expect(body.byMuscleGroup.totalVolumeLbs).toBe(200);
  });

  it('excludes warm-up, probe and technique sets', async () => {
    const working = makeSet('s-work', { weightLbs: 100 });
    const warmup: StoredSet = makeSet('s-warm', { weightLbs: 45, setPurpose: 'warmup' });
    const probe: StoredSet = makeSet('s-probe', { weightLbs: 60, setPurpose: 'probe' });
    const technique: StoredSet = makeSet('s-tech', { weightLbs: 20, setPurpose: 'technique' });
    const session = makeSession('sess-s-work', weekStart(0));
    const state = makeState(
      [session],
      new Map([['sess-s-work', [working, warmup, probe, technique]]]),
    );
    const { server, tools } = makeFakeServer();
    registerMetricsTools(server, state, makePlaceholders(server));

    const result = await callTool(tools, { pipeline: 'history.weekly_volume' });

    const body = parsePayload(result) as WeeklyVolumeBody;
    expect(body.byMuscleGroup.totalVolumeLbs).toBe(200);
  });

  it('excludes mock-adapter sets when the server itself runs on the node adapter', async () => {
    const real = makeSet('s-real', { weightLbs: 100 });
    const mock: StoredSet = makeSet('s-mock', { weightLbs: 999, source: 'mock' });
    const session = makeSession('sess-s-real', weekStart(0));
    const state = makeState([session], new Map([['sess-s-real', [real, mock]]]), {
      adapter: 'node',
    });
    const { server, tools } = makeFakeServer();
    registerMetricsTools(server, state, makePlaceholders(server));

    const result = await callTool(tools, { pipeline: 'history.weekly_volume' });

    const body = parsePayload(result) as WeeklyVolumeBody;
    expect(body.byMuscleGroup.totalVolumeLbs).toBe(200);
  });

  it('keeps mock-adapter sets when the whole process runs on the mock adapter', async () => {
    const mock: StoredSet = makeSet('s-mock', { weightLbs: 100, source: 'mock' });
    const session = makeSession('sess-s-mock', weekStart(0));
    const state = makeState([session], new Map([['sess-s-mock', [mock]]]), { adapter: 'mock' });
    const { server, tools } = makeFakeServer();
    registerMetricsTools(server, state, makePlaceholders(server));

    const result = await callTool(tools, { pipeline: 'history.weekly_volume' });

    const body = parsePayload(result) as WeeklyVolumeBody;
    expect(body.byMuscleGroup.totalVolumeLbs).toBe(200);
  });

  it('excludes zero-rep sets', async () => {
    const real = makeSet('s-real', { weightLbs: 100 });
    const zeroRep: StoredSet = makeSet('s-zero', { weightLbs: 999, reps: [] });
    const session = makeSession('sess-s-real', weekStart(0));
    const state = makeState([session], new Map([['sess-s-real', [real, zeroRep]]]));
    const { server, tools } = makeFakeServer();
    registerMetricsTools(server, state, makePlaceholders(server));

    const result = await callTool(tools, { pipeline: 'history.weekly_volume' });

    const body = parsePayload(result) as WeeklyVolumeBody;
    expect(body.byMuscleGroup.totalVolumeLbs).toBe(200);
    // The zero-rep set's 999lbs must never surface as a week's top weight.
    expect(body.weekly[0]?.totalVolumeLbs).toBe(200);
  });

  it('counts a set logged with no device as one chest set (VW-1038)', async () => {
    const logged = makeSet('s-logged', {
      exerciseId: 'bench-press',
      weightLbs: 95,
      reps: [],
      capture: 'logged',
      loggedReps: 8,
    });
    const session = makeSession('sess-s-logged', weekStart(0), 'bench-press');
    const state = makeState([session], new Map([['sess-s-logged', [logged]]]), {
      catalog: { 'bench-press': { muscleGroups: ['chest'] } },
    });
    const { server, tools } = makeFakeServer();
    registerMetricsTools(server, state, makePlaceholders(server));

    const result = await callTool(tools, { pipeline: 'history.weekly_volume' });

    const body = parsePayload(result) as WeeklyVolumeBody;
    expect(body.setsByMuscle).toEqual({ chest: 1 });
  });

  it('splits a multi-exercise session across muscle groups by set, not by session', async () => {
    // One physical session, two exercises — chest press then rows, e.g. a
    // real upper-body day. weekly_volume must not attribute the rows' volume
    // to the chest-press exercise just because they share a session id.
    const press = makeSet('s-press', { exerciseId: 'chest-press', weightLbs: 100 });
    const row = makeSet('s-row', { exerciseId: 'seated-row', weightLbs: 150 });
    const session = makeSession('sess-multi', weekStart(0), 'chest-press');
    const state = makeState([session], new Map([['sess-multi', [press, row]]]), {
      catalog: {
        'chest-press': { muscleGroups: ['chest'] },
        'seated-row': { muscleGroups: ['back'] },
      },
    });
    const { server, tools } = makeFakeServer();
    registerMetricsTools(server, state, makePlaceholders(server));

    const result = await callTool(tools, { pipeline: 'history.weekly_volume' });

    const body = parsePayload(result) as WeeklyVolumeBody;
    expect(body.byMuscleGroup.byMuscleGroup).toEqual({ chest: 200, lats: 150, upper_back: 150 });
    // One physical session either way — sessionCount is not inflated by the
    // per-exercise split used for the muscle-group breakdown.
    expect(body.weekly[0]?.sessionCount).toBe(1);
  });
});

describe('metrics.compute — history.weekly_volume on the muscle weight table', () => {
  beforeAll(() => setCatalog([...SEED_CABLE_EXERCISES, ...HISTORY_SEED_EXERCISES]));
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-08T12:00:00.000Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** One session per set, each set a different exercise, all in week 0. */
  async function weeklyVolumeOf(sets: StoredSet[]): Promise<WeeklyVolumeBody> {
    const sessions = sets.map((set) => makeSession(set.sessionId, set.startedAt, set.exerciseId));
    const setsBySession = new Map(sets.map((set) => [set.sessionId, [set]]));
    const state = makeState(sessions, setsBySession, { exercises: new ExerciseService() });
    const { server, tools } = makeFakeServer();
    registerMetricsTools(server, state, makePlaceholders(server));

    const result = await callTool(tools, { pipeline: 'history.weekly_volume' });

    expect(result.isError, JSON.stringify(result.content)).toBeUndefined();
    return parsePayload(result) as WeeklyVolumeBody;
  }

  it('keeps front and side delts apart for a week of overhead press, lateral raise and RDL', async () => {
    const body = await weeklyVolumeOf([
      makeSet('ohp', { exerciseId: 'cable-shoulder-press' }),
      makeSet('raise', { exerciseId: 'cable-lateral-raise', weightLbs: 20 }),
      makeSet('rdl', { exerciseId: 'cable-romanian-deadlift' }),
    ]);

    expect(body.byMuscleGroup.byMuscleGroup).toEqual({
      front_delts: 200,
      side_delts: 40,
      hamstrings: 200,
    });
    expect(body.setsByMuscle).toEqual({ front_delts: 1, side_delts: 1, hamstrings: 1 });
    expect(body.byMuscleGroup.byMuscleGroup).not.toHaveProperty('shoulders');
    expect(body.setsByMuscle).not.toHaveProperty('shoulders');
    expect(body.muscleMapVersion).toBe(MUSCLE_MAP_VERSION);
  });

  it('splits a row evenly between lats and upper back, and the parts sum to the total', async () => {
    const body = await weeklyVolumeOf([
      makeSet('row', { exerciseId: 'cable-row', weightLbs: 150 }),
      makeSet('press', { exerciseId: 'cable-chest-press' }),
    ]);

    expect(body.byMuscleGroup.byMuscleGroup).toEqual({ lats: 150, upper_back: 150, chest: 200 });
    const perMuscleSum = Object.values(body.byMuscleGroup.byMuscleGroup).reduce((a, b) => a + b);
    expect(perMuscleSum).toBe(body.byMuscleGroup.totalVolumeLbs);
    expect(body.setsByMuscle).toEqual({ lats: 1, upper_back: 1, chest: 1 });
  });

  it('includes a session exactly on either edge of the window and excludes one just outside, in all three reads', async () => {
    const now = Date.parse('2026-09-08T12:00:00.000Z');
    const from = now - 12 * 7 * 24 * 60 * 60 * 1000;
    const at = (ms: number): string => new Date(ms).toISOString();
    const body = await weeklyVolumeOf([
      makeSet('before-from', { exerciseId: 'cable-crunch', startedAt: at(from - 1) }),
      makeSet('at-from', { exerciseId: 'cable-lateral-raise', startedAt: at(from) }),
      makeSet('at-to', { exerciseId: 'cable-bicep-curl', startedAt: at(now) }),
      makeSet('after-to', { exerciseId: 'cable-tricep-pushdown', startedAt: at(now + 1) }),
    ]);

    expect(body.setsByMuscle).toEqual({ side_delts: 1, biceps: 1 });
    expect(body.doseSetsByMuscle).toEqual({ side_delts: 1, biceps: 1 });
    expect(body.byMuscleGroup.byMuscleGroup).toEqual({ side_delts: 200, biceps: 200 });
    expect(body.byMuscleGroup.totalVolumeLbs).toBe(400);
  });

  it('files an exercise the catalog does not know under unknown, so the tonnage parts still sum to the total', async () => {
    const body = await weeklyVolumeOf([
      makeSet('known', { exerciseId: 'cable-chest-press' }),
      makeSet('mystery', { exerciseId: 'not-in-catalog', weightLbs: 50 }),
    ]);

    expect(body.byMuscleGroup.byMuscleGroup).toEqual({ chest: 200, unknown: 100 });
    expect(body.byMuscleGroup.totalVolumeLbs).toBe(300);
    expect(body.setsByMuscle).toEqual({ chest: 1, unknown: 1 });
    expect(body.doseSetsByMuscle).not.toHaveProperty('unknown');
  });

  it('counts a barbell deadlift set on hamstrings, with half a lat set in the dose read', async () => {
    const body = await weeklyVolumeOf([makeSet('dl', { exerciseId: 'barbell-deadlift' })]);

    expect(body.setsByMuscle).toEqual({ hamstrings: 1 });
    expect(body.doseSetsByMuscle.hamstrings).toBe(1);
    expect(body.doseSetsByMuscle.lats).toBe(0.5);
  });
});
