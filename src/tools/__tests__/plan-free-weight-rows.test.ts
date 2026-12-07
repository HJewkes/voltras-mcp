// Free-weight rows in a plan (VW-1041): `plan.next_workout` marks them "log, do not arm" and never
// puts one in the day-1 baseline session, plan lint warns on one in a week that starts inside
// the return window, and the planning brief carries the no-release safety line. Every lift,
// load and date here is invented.

import { setCatalog } from '@voltras/workout-analytics';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { seedTrainingDay } from '../../__tests__/fixtures/training-day.js';
import { ExerciseService } from '../../exercises/exercise-service.js';
import { HISTORY_SEED_EXERCISES } from '../../exercises/history-seed-catalog.js';
import { SEED_CABLE_EXERCISES } from '../../exercises/seed-catalog.js';
import type { ServerState } from '../../state/server-state.js';
import { openTestStore, type SessionStore } from '../../store/__tests__/open-test-store.js';
import { LOCAL_USER_ID } from '../../store/types.js';
import { CORE_TOOL_NAMES } from '../../tool-registry.js';
import { FREE_WEIGHT_SAFETY, LOG_DO_NOT_ARM } from '../plan-free-weight.js';

vi.mock('@voltras/node-sdk', () => {
  class FakeVoltraSDKError extends Error {
    readonly code: string;
    constructor(message: string, code: string) {
      super(message);
      this.code = code;
    }
  }
  return { VoltraSDKError: FakeVoltraSDKError };
});

const { registerPlanTools } = await import('../plan-tools.js');

type Callback = (args: unknown) => Promise<{ content: { text: string }[]; isError?: boolean }>;
type Row = { exerciseId: string; capture?: string };
type Warning = { code: string; exerciseId?: string; message: string };

const CABLE = 'cable-chest-press';
const BARBELL = 'barbell-bench-press';
/** A Monday; the block below starts on it. */
const TODAY = '2026-11-16T12:00:00.000Z';
/** The last training day before an invented two-month break. */
const BEFORE_THE_BREAK = '2026-09-14T10:00:00.000Z';

let store: SessionStore;
let callbacks: Map<string, Callback>;

beforeAll(() => {
  setCatalog([...SEED_CABLE_EXERCISES, ...HISTORY_SEED_EXERCISES]);
});

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(TODAY));
  store = openTestStore();
  await seedBlock();
  const state = {
    config: { adapter: 'node' },
    store,
    exercises: new ExerciseService(),
  } as unknown as ServerState;
  callbacks = new Map();
  const placeholders = new Map(
    CORE_TOOL_NAMES.filter((name) => name.startsWith('plan.')).map((name) => [
      name,
      { update: (u: { callback: Callback }) => callbacks.set(name, u.callback), remove: () => {} },
    ]),
  );
  registerPlanTools({} as never, state, placeholders as never);
});

afterEach(async () => {
  vi.useRealTimers();
  await store.close();
});

/**
 * One program, one six-week block dated from today, one template per week. With the break
 * below, the return window ends on 2026-11-29: weeks 1 and 2 start inside it, week 3 after.
 */
async function seedBlock(): Promise<void> {
  await store.putTrainingProgram({ id: 'prog', name: 'Strength', createdAt: TODAY });
  await store.putTrainingBlock({
    id: 'blk',
    programId: 'prog',
    orderIndex: 0,
    name: 'Block 1',
    weeksCount: 6,
  });
  for (let index = 0; index < 6; index++) {
    const weekId = `w${index + 1}`;
    await store.putTrainingWeek({ id: weekId, blockId: 'blk', orderIndex: index, isDeload: false });
    await store.putWorkoutTemplate({ id: `t${index + 1}`, weekId, orderIndex: 0, name: 'Day A' });
  }
  await store.appendBlockSchedule({
    blockId: 'blk',
    startsOn: '2026-11-16',
    weeksCount: 6,
    skips: [],
    kind: 'planned',
    changedBy: 'user',
    declaredAt: TODAY,
  });
}

async function call<T>(name: string, args: unknown): Promise<T> {
  const result = await callbacks.get(name)!(args);
  expect(result.isError, result.content[0].text).not.toBe(true);
  return JSON.parse(result.content[0].text) as T;
}

async function addRow(templateId: string, exerciseId: string, orderIndex = 0) {
  return call<{ warnings: Warning[] }>('plan.exercise.create', {
    workoutTemplateId: templateId,
    exerciseId,
    orderIndex,
    targetSets: 3,
    targetRepsLow: 5,
    targetRepsHigh: 8,
  });
}

/** A lift's working set on the last training day before the break. */
async function trainedBeforeBreak(exerciseId: string, weightLbs: number): Promise<void> {
  await seedTrainingDay(store, {
    id: `before-${exerciseId}`,
    startedAt: BEFORE_THE_BREAK,
    endedAt: BEFORE_THE_BREAK,
  });
  await store.putSet({
    id: `before-${exerciseId}-set`,
    sessionId: `before-${exerciseId}`,
    userId: LOCAL_USER_ID,
    exerciseId,
    startedAt: BEFORE_THE_BREAK,
    endedAt: BEFORE_THE_BREAK,
    partial: false,
    reps: [],
    weightLbs,
  });
}

describe('plan.next_workout with a free-weight row', () => {
  it('returns the free-weight row as log, do not arm, beside an armable cable row', async () => {
    await addRow('t1', BARBELL, 0);
    await addRow('t1', CABLE, 1);

    const next = await call<{ plannedExercises: Row[]; freeWeightNote?: string }>(
      'plan.next_workout',
      {},
    );

    const byId = new Map(next.plannedExercises.map((row) => [row.exerciseId, row]));
    expect(byId.get(BARBELL)?.capture).toBe(LOG_DO_NOT_ARM);
    expect(byId.get(CABLE)).not.toHaveProperty('capture');
    expect(next.freeWeightNote).toContain('set.log');
    expect(next.freeWeightNote).toContain('Never run guided load, a cascade or set.start');
  });

  it('adds no note and marks nothing on a cable-only workout', async () => {
    await addRow('t1', CABLE);

    const next = await call<{ plannedExercises: Row[] }>('plan.next_workout', {});

    expect(next).not.toHaveProperty('freeWeightNote');
    expect(next.plannedExercises[0]).not.toHaveProperty('capture');
  });

  it('leaves the free-weight lift out of the baseline session, so no load is armed for it', async () => {
    await addRow('t1', BARBELL, 0);
    await addRow('t1', CABLE, 1);
    await trainedBeforeBreak(BARBELL, 135);
    await trainedBeforeBreak(CABLE, 100);

    const next = await call<{
      reEntry: { baselineSession: { sets: { exerciseId: string }[] } | null };
    }>('plan.next_workout', {});

    const lifts = new Set(next.reEntry.baselineSession?.sets.map((set) => set.exerciseId));
    expect(lifts).toEqual(new Set([CABLE]));
  });
});

describe('plan lint on a free-weight row and the return window', () => {
  it('warns on a free-weight row in a week that starts inside the window', async () => {
    await trainedBeforeBreak(CABLE, 100);

    const { warnings } = await addRow('t2', BARBELL);

    const window = warnings.filter((w) => w.code === 'free_weight_row_in_return_window');
    expect(window).toHaveLength(1);
    expect(window[0]).toMatchObject({ exerciseId: BARBELL });
    expect(window[0].message).toContain('week starting 2026-11-23');
    expect(window[0].message).toContain('window that ends 2026-11-29');
  });

  it('stays quiet for a free-weight row in the first week after the window', async () => {
    await trainedBeforeBreak(CABLE, 100);

    const { warnings } = await addRow('t3', BARBELL);

    expect(warnings.map((w) => w.code)).not.toContain('free_weight_row_in_return_window');
  });

  it('stays quiet for a cable row inside the window', async () => {
    await trainedBeforeBreak(CABLE, 100);

    const { warnings } = await addRow('t1', CABLE);

    expect(warnings.map((w) => w.code)).not.toContain('free_weight_row_in_return_window');
  });

  it('stays quiet when no return window is open', async () => {
    await seedTrainingDay(store, {
      id: 'recent',
      startedAt: '2026-11-13T10:00:00.000Z',
      endedAt: '2026-11-13T11:00:00.000Z',
    });

    const { warnings } = await addRow('t1', BARBELL);

    expect(warnings.map((w) => w.code)).not.toContain('free_weight_row_in_return_window');
  });
});

describe('plan.exercise.create with a reps-in-reserve target', () => {
  it('stores targetRir on the row (VW-1042)', async () => {
    const { plannedExercise } = await call<{ plannedExercise: { id: string } }>(
      'plan.exercise.create',
      {
        workoutTemplateId: 't1',
        exerciseId: BARBELL,
        orderIndex: 0,
        targetSets: 3,
        targetRepsLow: 5,
        targetRepsHigh: 8,
        targetRir: 2,
      },
    );

    expect((await store.getPlannedExercise(plannedExercise.id))?.targetRir).toBe(2);
  });
});

describe('plan.block.planning_brief', () => {
  it('carries the no-release safety line for free-weight lifts', async () => {
    const brief = await call<{ freeWeightSafety: string }>('plan.block.planning_brief', {});

    expect(brief.freeWeightSafety).toBe(FREE_WEIGHT_SAFETY);
    expect(brief.freeWeightSafety).toContain('stall release');
    expect(brief.freeWeightSafety).toContain('bench, squat or overhead press');
  });
});
