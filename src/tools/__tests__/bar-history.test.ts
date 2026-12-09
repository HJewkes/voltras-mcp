// VW-1106: history reads a bar two units share as one effort at the total of both
// settings, older pairs with no coupling recorded included, so the series does not step
// from one unit's load to the total. The readers that set or suggest a unit's load stay at
// one unit's load. A real store on a temp file; every id, time and load is synthetic.
//
// MUTATION CONTROL: see the sibling `.mutations.json`.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { relativeIntensityOf } from '../../state/relative-intensity.js';
import type { ServerState } from '../../state/server-state.js';
import { pairRows, putRows, unitRow } from '../../store/__tests__/fixtures/bar-pairs.js';
import { openTestStore, type SessionStore } from '../../store/__tests__/open-test-store.js';
import { LOCAL_USER_ID, type StoredSet } from '../../store/types.js';

vi.mock('@voltras/node-sdk', () => {
  class FakeVoltraSDKError extends Error {
    readonly code: string;
    constructor(message: string, code: string) {
      super(message);
      this.code = code;
    }
  }
  return { VoltraSDKError: FakeVoltraSDKError, TrainingMode: {}, TrainingModeNames: {} };
});

const { computeHistoryTrend, registerMetricsTools } = await import('../metrics-tools.js');
const { registerProgressionTools } = await import('../progression-tools.js');
const { fetchMuscleStrength } = await import('../../dashboard/muscle-strength-api.js');

const NOW = new Date('2026-03-02T12:00:00.000Z');

/** The Monday of week `n` (1-based) of a five-week run ending before NOW. */
function week(n: number): string {
  return new Date(Date.parse('2026-01-26T10:00:00.000Z') + (n - 1) * 7 * 86_400_000).toISOString();
}

interface FakeTool {
  callback?: (args: unknown) => Promise<{ content: { text: string }[]; isError?: boolean }>;
  update(u: { callback: FakeTool['callback'] }): void;
  remove(): void;
}

function invoker(names: readonly string[]): {
  placeholders: Map<string, FakeTool>;
  invoke: (name: string, args: unknown) => Promise<Record<string, unknown>>;
} {
  const placeholders = new Map<string, FakeTool>();
  for (const name of names) {
    const tool: FakeTool = {
      update(u) {
        tool.callback = u.callback;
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
      const result = await placeholders.get(name)!.callback!(args);
      return JSON.parse(result.content[0]!.text) as Record<string, unknown>;
    },
  };
}

function stateWith(store: SessionStore): ServerState {
  return { store, slots: new Map(), exercises: { getById: () => undefined } } as never;
}

/** Weeks 1-2 stored before coupling was recorded, weeks 3-4 rigid; every unit at 40 lb. */
function squatRun(): StoredSet[] {
  return [1, 2, 3, 4].flatMap((n) =>
    pairRows({
      key: `w${n}`,
      startedAt: week(n),
      ...(n >= 3 ? { coupling: 'rigid' as const } : {}),
    }),
  );
}

async function topLoads(store: SessionStore, exerciseId: string, perUnit = false) {
  const trend = await computeHistoryTrend(
    { store },
    { exerciseId, metric: 'topLoad', weeks: 12, asOf: NOW.toISOString(), perUnit },
  );
  return trend.series.map((point: { value: number }) => point.value);
}

let store: SessionStore;

beforeEach(() => {
  store = openTestStore();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

afterEach(async () => {
  vi.useRealTimers();
  await store.close();
});

describe('history of a shared bar (VW-1106)', () => {
  it('reads one point per week at the total, old pairs and rigid ones alike', async () => {
    await putRows(store, squatRun());

    expect(await topLoads(store, 'vts-squat')).toEqual([80, 80, 80, 80]);
  });

  it('reads the per-unit history only when a caller asks for it', async () => {
    await putRows(store, squatRun());

    expect(await topLoads(store, 'vts-squat', true)).toEqual([40, 40, 40, 40]);
  });

  it('adds two unequal settings rather than doubling one', async () => {
    await putRows(
      store,
      pairRows({ key: 'u', startedAt: week(1), loads: [40, 45], coupling: 'rigid' }),
    );

    expect(await topLoads(store, 'vts-squat')).toEqual([85]);
  });

  it('leaves two units on their own handles at their own loads', async () => {
    await putRows(
      store,
      [1, 2].flatMap((n) =>
        pairRows({
          key: `h${n}`,
          startedAt: week(n),
          exerciseId: 'synthetic-cable-press',
          coupling: 'independent',
        }),
      ),
    );

    expect(await topLoads(store, 'synthetic-cable-press')).toEqual([40, 40]);
  });

  it('keeps an older row with no partner out of the series rather than doubling it', async () => {
    const lone = unitRow({ id: 'lone', side: 'left', startedAt: week(5), weightLbs: 40, reps: 8 });
    await putRows(store, [...squatRun(), lone]);

    expect(await topLoads(store, 'vts-squat')).toEqual([80, 80, 80, 80]);
  });

  it('announces no new best when the same bar load is lifted again', async () => {
    await putRows(store, squatRun());
    const { placeholders, invoke } = invoker(['metrics.compute']);
    registerMetricsTools({ tool: () => undefined } as never, stateWith(store), placeholders);

    const result = await invoke('metrics.compute', {
      pipeline: 'strength.e1rm',
      exerciseId: 'vts-squat',
      load: 80,
      reps: 8,
    });

    expect(result.priorBest).toBeCloseTo(80 * (1 + 8 / 30), 1);
    expect(result.isPR).toBe(false);
  });

  it('shows the bar on the muscle page as one unsided lift at the total', async () => {
    await putRows(store, squatRun());

    const view = await fetchMuscleStrength({
      store: store as never,
      catalog: (id) =>
        id === 'vts-squat' ? { name: 'VTS Squat', muscleGroups: ['quadriceps'] } : undefined,
      now: NOW,
    });

    const quads = view.muscles.find((muscle) => muscle.muscle === 'quads');
    expect(quads?.exercises).toHaveLength(1);
    expect(quads?.exercises[0]).toMatchObject({ exerciseId: 'vts-squat', side: null });
    expect(quads?.exercises[0]?.bestE1rm?.value).toBeCloseTo(80 * (1 + 8 / 30), 5);
  });
});

describe('what a unit is set to stays per unit on a shared bar (VW-1106)', () => {
  it('reports the last top weight as one unit load in progression', async () => {
    await putRows(store, squatRun());
    const { placeholders, invoke } = invoker(['progression.get_for_exercise']);
    registerProgressionTools({} as never, stateWith(store), placeholders);

    const result = (await invoke('progression.get_for_exercise', { exerciseId: 'vts-squat' })) as {
      sessions: { topWeightLbs: number }[];
    };

    expect(result.sessions.map((session) => session.topWeightLbs)).not.toContain(80);
    expect(new Set(result.sessions.map((session) => session.topWeightLbs))).toEqual(new Set([40]));
  });

  it('reads a unit setting against a per-unit reference for relative intensity', async () => {
    await putRows(store, squatRun());

    const intensity = await relativeIntensityOf(store, 'vts-squat', 40);
    const doubled = await relativeIntensityOf(store, 'vts-squat', 80);

    expect(intensity).not.toBeNull();
    expect(doubled! / intensity!).toBeCloseTo(2, 5);
    expect(intensity!).toBeGreaterThan(0.5);
  });
});

describe('stored rows are left as they were (VW-1106)', () => {
  it('reads the same raw rows from the store after a history read', async () => {
    await putRows(store, squatRun());
    const before = await store.getSetsForExercise({
      userId: LOCAL_USER_ID,
      exerciseId: 'vts-squat',
    });

    await topLoads(store, 'vts-squat');

    expect(
      await store.getSetsForExercise({ userId: LOCAL_USER_ID, exerciseId: 'vts-squat' }),
    ).toEqual(before);
  });
});
