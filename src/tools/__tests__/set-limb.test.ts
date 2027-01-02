// The limb on a set (VW-1055): which arm or leg did it, apart from the unit it ran on.
// Both arms of a one-arm curl can work the same unit, whose bound side is all `side`
// records, so per-side reads have to prefer a stated limb.
//
// A real in-memory store, because the per-side split is the store's own SQL filter plus
// the progression tool's in-memory one; a fake would answer either way. Every id, lift
// and load here is invented.
//
// MUTATION CONTROL. `bodySideOf` returning `set.side` alone, or the store's side filter
// reading `side = ?`, fails "splits per-side volume one and one"; see the sibling
// `.mutations.json`.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Rep } from '@voltras/workout-analytics';

import type { LiveState as LiveStateType } from '../../state/live-state.js';
import type { ServerState } from '../../state/server-state.js';
import type { Exercise, ExerciseService } from '../../exercises/exercise-service.js';
import { openTestStore, type SessionStore } from '../../store/__tests__/open-test-store.js';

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
    TrainingMode: { Idle: 0, WeightTraining: 1 },
    TrainingModeNames: { 0: 'Idle', 1: 'WeightTraining' },
  };
});

const { LiveState } = await import('../../state/live-state.js');
const { ModeRevertGuard } = await import('../../state/mode-revert-guard.js');
const { SetWatchdog } = await import('../../state/set-watchdog.js');
const { RestTimerRegistry } = await import('../../state/rest-timer.js');
const { SlotBindingsStore } = await import('../../state/slot-bindings.js');
const { registerSessionTools } = await import('../session-tools.js');
const { registerSetTools } = await import('../set-tools.js');
const { registerProgressionTools } = await import('../progression-tools.js');
const { buildSessionResults } = await import('../report-tools.js');
const { assertLimbOnOneUnit } = await import('../set-limb.js');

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
  'set.start',
  'set.end',
  'set.live_metrics',
  'set.update',
  'set.get',
  'progression.get_for_exercise',
];

const CURL: Exercise = {
  id: 'synthetic-one-arm-curl',
  name: 'Synthetic One-Arm Curl',
  muscleGroups: ['biceps'],
  movementPattern: 'pull',
  exerciseType: 'isolation',
  equipment: [{ name: 'cable', category: 'cable' }],
  cableEquivalent: true,
  qualityScore: 100,
};

const RIGHT_UNIT = 'synthetic-unit-r';

type ToolResult = { content: { text: string }[]; isError?: boolean };

interface FakeRegisteredTool {
  callback?: (args: unknown, extra?: unknown) => Promise<unknown>;
  update(updates: { callback: (args: unknown, extra?: unknown) => Promise<unknown> }): void;
  remove(): void;
}

function makeFakePlaceholders(): {
  placeholders: Map<string, FakeRegisteredTool>;
  invoke: (name: string, args: unknown) => Promise<ToolResult>;
} {
  const placeholders = new Map<string, FakeRegisteredTool>();
  for (const name of TOOL_NAMES) {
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
  return {
    placeholders,
    invoke: async (name, args) => {
      const cb = placeholders.get(name)?.callback;
      if (!cb) throw new Error(`no callback installed for ${name}`);
      return cb(args) as Promise<ToolResult>;
    },
  };
}

function makeRep(n: number): Rep {
  const phase = {
    samples: [],
    startTime: n * 3000,
    endTime: n * 3000 + 1500,
    startPosition: 0,
    endPosition: 0.4,
    _totalVelocity: 0.6,
    _totalForce: 40,
    _totalLoad: 40,
    _movementSampleCount: 1,
    _totalHoldDuration: 0,
    peakVelocity: 0.6,
    peakForce: 40,
    peakLoad: 40,
  };
  return { repNumber: n, concentric: { ...phase }, eccentric: { ...phase } };
}

interface Harness {
  state: ServerState;
  invoke: (name: string, args: unknown) => Promise<ToolResult>;
  store: SessionStore;
  live: LiveStateType;
  cleanup: () => void;
}

/** One unit, bound to the right side, at 20 lb. */
function setup(): Harness {
  const live = new LiveState();
  live.applySettings({ weightLbs: 20 });
  const store = openTestStore();
  const client = {
    recordingState: 'ready',
    startRecording: vi.fn().mockResolvedValue(undefined),
    endSet: vi.fn().mockResolvedValue(undefined),
    isRowingActive: false,
    connectedDeviceId: RIGHT_UNIT,
  };
  const channels = { publish: () => undefined, forSlot: () => channels };
  const slots = new Map();
  slots.set('primary', { slotId: 'primary', client, live, modeRevertGuard: new ModeRevertGuard() });
  const bindingDir = mkdtempSync(join(tmpdir(), 'vmcp-limb-bindings-'));
  const slotBindings = SlotBindingsStore.open(join(bindingDir, 'slot-bindings.json'));
  slotBindings.bind(RIGHT_UNIT, 'right');
  const exercises = {
    search: vi.fn(() => [CURL]),
    getById: vi.fn((id: string) => (id === CURL.id ? CURL : undefined)),
  } as unknown as ExerciseService;
  const state = {
    config: { restTimer: 'off' } as never,
    lease: { isLoanOver: () => false },
    manager: {} as never,
    slots,
    store,
    exercises,
    channels,
    setStartDeviceSnapshots: new Map(),
    lastSetEndedAtMs: new Map(),
    setWatchdog: new SetWatchdog(),
    restTimers: new RestTimerRegistry(),
    slotBindings,
  } as unknown as ServerState;

  const { placeholders, invoke } = makeFakePlaceholders();
  const server = { tool: vi.fn() } as never;
  const cast = placeholders as unknown as Parameters<typeof registerSessionTools>[2];
  registerSessionTools(server, state, cast);
  registerSetTools(server, state, cast);
  registerProgressionTools(server, state, cast);
  return {
    state,
    invoke,
    store,
    live,
    cleanup: () => {
      rmSync(bindingDir, { recursive: true, force: true });
      void store.close();
    },
  };
}

function parse(r: ToolResult): Record<string, unknown> {
  if (r.isError === true) throw new Error(r.content[0]!.text);
  return JSON.parse(r.content[0]!.text) as Record<string, unknown>;
}

/** Start a set with `args`, feed it four reps, close it, and return its id. */
async function curlSet(h: Harness, args: Record<string, unknown> = {}): Promise<string> {
  const { setId } = parse(await h.invoke('set.start', args)) as { setId: string };
  for (let i = 1; i <= 4; i++) h.live.appendRep(makeRep(i));
  await h.invoke('set.end', {});
  return setId;
}

interface SideRead {
  totalReps: number;
  volume: number;
  topWeightLbs: number;
}

async function readSide(h: Harness, side?: 'left' | 'right'): Promise<SideRead> {
  const r = parse(
    await h.invoke('progression.get_for_exercise', {
      exerciseId: CURL.id,
      ...(side !== undefined ? { side } : {}),
    }),
  ) as {
    sessions: { totalReps: number; estimatedTotalVolumeLbs: number; topWeightLbs: number }[];
  };
  const [only] = r.sessions;
  return {
    totalReps: only?.totalReps ?? 0,
    volume: only?.estimatedTotalVolumeLbs ?? 0,
    topWeightLbs: only?.topWeightLbs ?? 0,
  };
}

describe('the limb on a set (VW-1055)', () => {
  let h: Harness;
  beforeEach(async () => {
    h = setup();
    await h.invoke('session.start', { exerciseId: CURL.id });
  });
  afterEach(() => {
    h.cleanup();
  });

  it('splits per-side volume one and one for two curls on the right unit, one tagged left', async () => {
    const leftId = await curlSet(h, { limb: 'left' });
    const rightId = await curlSet(h);

    const left = await readSide(h, 'left');
    const right = await readSide(h, 'right');
    const both = await readSide(h);

    expect(await h.store.getSet(leftId)).toMatchObject({ side: 'right', limb: 'left' });
    expect(await h.store.getSet(rightId)).not.toHaveProperty('limb');
    expect(left.totalReps).toBe(4);
    expect(right.totalReps).toBe(4);
    expect(left.volume).toBeGreaterThan(0);
    expect(left.volume).toBe(right.volume);
    expect(left.volume + right.volume).toBe(both.volume);
  });

  it('counts the stated limb in the side split of the unfiltered read', async () => {
    await curlSet(h, { limb: 'left' });
    await curlSet(h);

    const r = parse(await h.invoke('progression.get_for_exercise', { exerciseId: CURL.id })) as {
      sideSplit: { left: { setCount: number }; right: { setCount: number } };
    };

    expect(r.sideSplit.left.setCount).toBe(1);
    expect(r.sideSplit.right.setCount).toBe(1);
  });

  it('moves a stored set’s volume to the side set.update names', async () => {
    const firstId = await curlSet(h);
    await curlSet(h);
    const before = await readSide(h, 'left');
    const recalc = vi.spyOn(h.store, 'recalcBaseline');

    const result = parse(await h.invoke('set.update', { setId: firstId, limb: 'left' }));

    expect(before.totalReps).toBe(0);
    expect(result.limb).toBe('left');
    expect((await readSide(h, 'left')).totalReps).toBe(4);
    expect((await readSide(h, 'right')).totalReps).toBe(4);
    expect(recalc.mock.calls.map(([key]) => key.side).sort()).toEqual(['left', 'right']);
  });

  it('reads the unit’s side again once set.update clears the limb', async () => {
    const setId = await curlSet(h, { limb: 'left' });

    await h.invoke('set.update', { setId, limb: null });

    expect(await h.store.getSet(setId)).not.toHaveProperty('limb');
    expect((await readSide(h, 'right')).totalReps).toBe(4);
    expect((await readSide(h, 'left')).totalReps).toBe(0);
  });

  it('names the arm in the report only when it was stated', async () => {
    await curlSet(h, { limb: 'left' });
    await curlSet(h);
    const sessionId = h.live.session!.sessionId;
    await h.invoke('session.end', {});

    const results = await buildSessionResults(h.state, sessionId);

    expect(results.exercises[0]?.result).toBe('L 20 lb x 4\n20 lb x 4');
  });

  it('refuses a limb on one side of a two-unit pair', async () => {
    const setId = await curlSet(h);
    await h.store.patchSetBilateralGroup(setId, 'synthetic-pair', 'live');

    const r = await h.invoke('set.update', { setId, limb: 'left' });

    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toContain('two-unit pair');
    expect(await h.store.getSet(setId)).not.toHaveProperty('limb');
  });

  it('refuses a set.update that names nothing to change', async () => {
    const setId = await curlSet(h);

    const r = await h.invoke('set.update', { setId });

    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toContain('INVALID_INPUT');
  });
});

describe('a two-hand row on one unit, limb both (VW-1055)', () => {
  let h: Harness;
  beforeEach(async () => {
    h = setup();
    await h.invoke('session.start', { exerciseId: CURL.id });
  });
  afterEach(() => {
    h.cleanup();
  });

  it('credits half its volume to each side, and none of its load to a side’s top weight', async () => {
    h.live.applySettings({ weightLbs: 30 });
    const bothId = await curlSet(h, { limb: 'both' });
    h.live.applySettings({ weightLbs: 20 });
    await curlSet(h);

    const total = await readSide(h);
    const left = await readSide(h, 'left');
    const right = await readSide(h, 'right');

    expect(await h.store.getSet(bothId)).toMatchObject({ side: 'right', limb: 'both' });
    expect(total.volume).toBe(30 * 4 + 20 * 4);
    expect(left.volume).toBe((30 * 4) / 2);
    expect(right.volume).toBe(20 * 4 + (30 * 4) / 2);
    expect(left.volume + right.volume).toBe(total.volume);
    expect(left.totalReps).toBe(4);
    expect(right.topWeightLbs).toBe(20);
  });

  it('is left out of the left/right side split and keyed to the pooled baseline', async () => {
    const recalc = vi.spyOn(h.store, 'recalcBaseline');
    await curlSet(h, { limb: 'both' });
    const bothKeys = recalc.mock.calls.map(([key]) => key);
    await curlSet(h);

    const r = parse(await h.invoke('progression.get_for_exercise', { exerciseId: CURL.id })) as {
      sideSplit: { left: { setCount: number }; right: { setCount: number } };
    };

    expect(bothKeys).toHaveLength(1);
    expect(bothKeys[0]).not.toHaveProperty('side');
    expect(r.sideSplit.left.setCount).toBe(0);
    expect(r.sideSplit.right.setCount).toBe(1);
  });

  it('reads as L+R in the report', async () => {
    await curlSet(h, { limb: 'both' });
    const sessionId = h.live.session!.sessionId;
    await h.invoke('session.end', {});

    const results = await buildSessionResults(h.state, sessionId);

    expect(results.exercises[0]?.result).toBe('L+R 20 lb x 4');
  });
});

describe('a limb with two units armed (VW-1055)', () => {
  it('is refused, since each unit already works its own side', () => {
    expect(() => assertLimbOnOneUnit('left', 2)).toThrow(/two units armed/);
    expect(() => assertLimbOnOneUnit('both', 2)).toThrow(/two units armed/);
  });

  it('is allowed on one unit, and nothing is checked when no limb is stated', () => {
    expect(() => assertLimbOnOneUnit('left', 1)).not.toThrow();
    expect(() => assertLimbOnOneUnit(undefined, 2)).not.toThrow();
  });
});
