// Load drift on a planned bar total (VW-1176): the set close and the session summary read the same
// stored set against the same plan row, so each case asserts both. Every number is invented.
//
// MUTATION CONTROL: see the sibling `.mutations.json`.

import {
  addSampleToSet,
  createSet,
  MovementPhase,
  setCatalog,
  type Rep,
} from '@voltras/workout-analytics';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { startDashboardServer, type DashboardServerState } from '../../dashboard/server.js';
import type { SessionSummaryView } from '../../dashboard/read-models/session-summary-view.js';
import { ExerciseService } from '../../exercises/exercise-service.js';
import { HISTORY_SEED_EXERCISES } from '../../exercises/history-seed-catalog.js';
import { SEED_CABLE_EXERCISES } from '../../exercises/seed-catalog.js';
import type { ServerState } from '../../state/server-state.js';
import { openTestStore, type SessionStore } from '../../store/__tests__/open-test-store.js';
import {
  LOCAL_USER_ID,
  type SetupCard,
  type StoredPlannedExercise,
  type StoredSet,
} from '../../store/types.js';

vi.mock('@voltras/node-sdk', () => ({
  VoltraSDKError: class extends Error {},
  TrainingMode: { WeightTraining: 1 },
  TrainingModeNames: { 1: 'Weight Training' },
}));

const { LiveState } = await import('../../state/live-state.js');
const { SetWatchdog } = await import('../../state/set-watchdog.js');
const { RestTimerRegistry } = await import('../../state/rest-timer.js');
const { BilateralReconciler } = await import('../../state/bilateral-reconciler.js');
const { ModeRevertGuard } = await import('../../state/mode-revert-guard.js');
const { finalizeSet } = await import('../set-tools.js');

const BAR = 'vts-squat';
const CABLE = 'cable-chest-press';
const PAST = '2026-03-02T12:00:00.000Z';
const NOW = '2026-03-09T12:00:00.000Z';
/** Seeded sets move at `1 - load / 100` m/s, so the best single is 83 lb at the 0.17 m/s floor. */
const E1RM = 83;
/** Far faster than any planned load here should move: always a drift once a set is judged. */
const FAST = 0.92;

type Slot = 'left' | 'right';
interface Case {
  row: Partial<StoredPlannedExercise>;
  card?: Partial<SetupCard>;
  setLbs: number;
  units?: readonly Slot[];
}

let store: SessionStore;
let exercises: ExerciseService;

beforeAll(() => {
  setCatalog([...SEED_CABLE_EXERCISES, ...HISTORY_SEED_EXERCISES]);
});

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date(NOW), toFake: ['Date'] });
  exercises = new ExerciseService();
  store = openTestStore();
  await store.putTrainingProgram({ id: 'p', name: 'p', createdAt: PAST });
  const block = { id: 'b', programId: 'p', name: 'b', orderIndex: 0, weeksCount: 1 };
  await store.putTrainingBlock(block);
  await store.putTrainingWeek({ id: 'w', blockId: 'b', orderIndex: 0, isDeload: false });
  await store.putWorkoutTemplate({ id: 't', weekId: 'w', name: 't', orderIndex: 0 });
});

afterEach(async () => {
  vi.useRealTimers();
  await store.close();
});

function repAt(velocity: number): Rep {
  let set = createSet();
  const phases = [MovementPhase.CONCENTRIC, MovementPhase.ECCENTRIC];
  phases.forEach((phase, p) => {
    for (const step of [0, 1]) {
      const timestamp = 1000 * p + 500 * step;
      const position = p === step ? 0 : 0.5;
      const sample = { sequence: 2 * p + step, timestamp, phase, position, velocity, force: 50 };
      set = addSampleToSet(set, sample);
    }
  });
  return set.reps[0]!;
}

async function seedHistory(exerciseId: string): Promise<void> {
  await store.putSession({
    id: 'past',
    startedAt: PAST,
    status: 'ended',
    exerciseId,
    kind: 'training',
  } as never);
  for (const [index, weightLbs] of [15, 30, 60].entries()) {
    const id = `past-${index}`;
    const startedAt = new Date(Date.parse(PAST) + index * 300_000).toISOString();
    const endedAt = new Date(Date.parse(startedAt) + 60_000).toISOString();
    const reps = [{ ...repAt(1 - weightLbs / 100), id: `${id}-r`, setId: id, index: 0 }];
    const row = { id, sessionId: 'past', exerciseId, userId: LOCAL_USER_ID, startedAt, endedAt };
    await store.putSet({ ...row, weightLbs, partial: false, reps } as unknown as StoredSet);
  }
}

async function seedPlan(scenario: Case): Promise<string> {
  const exerciseId = scenario.row.exerciseId ?? BAR;
  const row = { id: 'pe', workoutTemplateId: 't', exerciseId, orderIndex: 0, targetSets: 3 };
  await store.putPlannedExercise({ ...row, ...scenario.row });
  if (scenario.card !== undefined) {
    const seen = { detectedAt: PAST, confirmedAt: PAST, clusterVersion: 'setup@1.0.0' };
    const card = { anchor: 'high', ...scenario.card } as SetupCard;
    const key = { id: 'card', userId: LOCAL_USER_ID, exerciseId, label: 'synthetic' };
    await store.putExerciseSetup({ ...key, ...seen, card });
  }
  await seedHistory(exerciseId);
  return exerciseId;
}

async function openSlot(slotId: Slot, exerciseId: string, weightLbs: number): Promise<unknown> {
  const sessionId = `s-${slotId}`;
  await store.putSession({ id: sessionId, startedAt: NOW, status: 'active', exerciseId } as never);
  const assignment = { id: `a-${slotId}`, sessionId, workoutTemplateId: 't', assignedAt: NOW };
  await store.putProgramAssignment(assignment);
  const live = new LiveState();
  live.startSession({ sessionId, startedAt: NOW, setIds: [], status: 'active', exerciseId });
  live.applySettings({ connected: true, weightLbs, trainingMode: 'WeightTraining' });
  const set = { setId: `set-${slotId}`, sessionId, startedAt: NOW, reps: [], exerciseId };
  live.startSet({ ...set, status: 'active' });
  live.appendRep(repAt(FAST));
  const client = { connectedDeviceId: `unit-${slotId}`, isConnected: true, isRowingActive: false };
  return { slotId, client, live, modeRevertGuard: new ModeRevertGuard() };
}

function serverState(slots: Map<string, unknown>, publish: (e: unknown) => void): ServerState {
  const channels = { publish, forSlot: () => channels };
  return {
    config: { restTimer: 'off', effortCue: 'off' },
    slots,
    store,
    exercises,
    channels,
    setStartDeviceSnapshots: new Map(),
    lastSetEndedAtMs: new Map(),
    setWatchdog: new SetWatchdog(),
    restTimers: new RestTimerRegistry(),
    bilateralReconciler: new BilateralReconciler(),
    slotBindings: { getSide: () => undefined, get: () => undefined },
  } as unknown as ServerState;
}

/** What each caller says the load was programmed as, in % of the best single; `null` for no flag. */
async function programmedPct(scenario: Case): Promise<{ close: unknown[]; summary: unknown[] }> {
  const exerciseId = await seedPlan(scenario);
  const units = scenario.units ?? ['left'];
  const slots = new Map<string, unknown>();
  for (const id of units) slots.set(id, await openSlot(id, exerciseId, scenario.setLbs));
  const close: unknown[] = [];
  const state = serverState(slots, (event) => {
    const { content, meta } = event as { content: string; meta: { event_type: string } };
    if (meta.event_type !== 'set_ended') return;
    close.push(JSON.parse(content).load_drift?.programmed_pct ?? null);
  });
  vi.setSystemTime(Date.parse(NOW) + 40_000);
  for (const id of units) await finalizeSet(state, id, { cause: 'tool', disengageMotor: false });
  return { close, summary: await summaryPct(units) };
}

async function summaryPct(units: readonly Slot[]): Promise<unknown[]> {
  const state = { slots: new Map(), store, exercises } as unknown as DashboardServerState;
  const server = await startDashboardServer({ port: 0, state });
  try {
    const found: unknown[] = [];
    for (const id of units) {
      const reply = await fetch(`http://127.0.0.1:${server.port}/api/session-summary/s-${id}`);
      const view = (await reply.json()) as SessionSummaryView;
      found.push(view.exercises[0]?.loadDrift?.programmedPct ?? null);
    }
    return found;
  } finally {
    await server.close();
  }
}

const pctOf = (perUnitLbs: number): number => Math.round((perUnitLbs / E1RM) * 1000) / 10;
const PAIR = ['left', 'right'] as const;
const total = (targetWeightLbs: number) => ({
  targetWeightLbs,
  targetWeightScale: 'bar_total' as const,
});

async function expectBoth(scenario: Case, expected: (number | null)[]): Promise<void> {
  const { close, summary } = await programmedPct(scenario);
  expect({ close, summary }).toEqual({ close: expected, summary: expected });
}

describe('load drift at set close and on the summary (VW-1176)', () => {
  it('matches 80 planned on a bar with 40 on each unit', async () => {
    await expectBoth({ row: total(80), setLbs: 40, units: PAIR }, [pctOf(40), pctOf(40)]);
  });

  it('matches an odd total with the rounded-down setting', async () => {
    await expectBoth({ row: total(45), setLbs: 22 }, [pctOf(22)]);
  });

  it('does not match 40 planned on a bar with 40 on each unit', async () => {
    await expectBoth({ row: total(40), setLbs: 40, units: PAIR }, [null, null]);
  });

  it.each([
    ['an unmarked row on a bar', { targetWeightLbs: 40 }, undefined],
    [
      'a card changed since',
      { ...total(40), exerciseId: CABLE },
      { units: 2, coupling: 'independent' },
    ],
    ['a card that contradicts the row', { ...total(40), exerciseId: CABLE }, { units: 1 }],
  ] as const)('flags nothing for %s', async (_name, row, card) => {
    await expectBoth({ row, card, setLbs: 40 }, [null]);
  });

  it('judges a lift off the bar at the planned number, as before', async () => {
    const row = { exerciseId: CABLE, targetWeightLbs: 40 };
    await expectBoth({ row, setLbs: 40 }, [pctOf(40)]);
  });

  it('takes a set cut off in another session as no second unit', async () => {
    const cut = { id: 'cut', startedAt: PAST, partial: true, reps: [], exerciseId: CABLE };
    await store.putSession({ id: 'cut-session', startedAt: PAST, status: 'active' } as never);
    await store.putSet({ ...cut, sessionId: 'cut-session', userId: LOCAL_USER_ID });
    const row = { exerciseId: CABLE, targetWeightLbs: 40 };
    await expectBoth({ row, setLbs: 40 }, [pctOf(40)]);
  });

  it('judges each unit on separate handles when the row says each unit', async () => {
    const row = { exerciseId: CABLE, targetWeightLbs: 40, targetWeightScale: 'each_unit' as const };
    const card = { units: 2, coupling: 'independent' } as const;
    await expectBoth({ row, card, setLbs: 40, units: PAIR }, [pctOf(40), pctOf(40)]);
  });

  it('flags nothing on either unit for an unmarked row used on two units', async () => {
    const row = { exerciseId: CABLE, targetWeightLbs: 40 };
    await expectBoth({ row, setLbs: 40, units: PAIR }, [null, null]);
  });
});
