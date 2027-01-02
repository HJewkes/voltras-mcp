// What a planned dumbbell weight counts, through everything that reads one (VW-1298): a pair at 100
// against 50 lifted in each hand is no change, and a number nobody explained is no load at all.
// What a rest leads into has its own cases in `control/__tests__/rest-next.test.ts`. Every load
// here is invented.
//
// MUTATION CONTROL: see the sibling `.mutations.json`.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fetchPlanTree } from '../../dashboard/plan-api.js';
import { loadChange } from '../../dashboard/read-models/load-change.js';
import { buildSessionPlanView } from '../../dashboard/read-models/session-plan.js';
import type {
  SessionSummaryExercise,
  SessionSummaryPreviousSet,
} from '../../dashboard/read-models/session-summary-view.js';
import { buildSessionSummary } from '../../dashboard/read-models/session-summary.js';
import { readTodaysWorkout } from '../../dashboard/read-models/todays-workout.js';
import { prescriptionLine } from '../../dashboard/spa/planner/planner-model.js';
import { loadNote } from '../../dashboard/spa/start/start-model.js';
import { plannedLoadCells } from '../../dashboard/spa/planned-weight-text.js';
import type { Exercise } from '../../exercises/exercise-service.js';
import type { ServerState } from '../../state/server-state.js';
import { openTestStore, type SessionStore } from '../../store/__tests__/open-test-store.js';
import { LOCAL_USER_ID, type StoredPlannedExercise } from '../../store/types.js';
import { PLANNED, seedPlan, toppedOutSet } from '../../tools/__tests__/fixtures/stale-basis.js';
import { readLiftUnits } from '../lift-units.js';
import { withPlannedLoad } from '../planned-load-read.js';
import { plannedUnitSetting } from '../planned-load.js';
import { coachedWeight, readPlannedWeight, statedPlannedLoad } from '../planned-weight-view.js';
import { UNIT_LADDER } from '../../analytics/bar-target.js';

vi.mock('@voltras/node-sdk', () => ({
  VoltraSDKError: class extends Error {},
  TrainingMode: {},
  TrainingModeNames: {},
}));

const { buildWeeklyReport } = await import('../../tools/report-tools.js');
const { describeAccountabilityPreview } = await import('../../tools/accountability-tools.js');
const { suggestProgressionOn } = await import('../../tools/__tests__/fixtures/stale-basis.js');

const LIFT = 'dumbbell-bench-press';
const NOW = new Date('2026-03-20T18:00:00.000Z');
const DONE_AT = '2026-03-18T12:00:00.000Z';

const catalog: Record<
  string,
  Pick<Exercise, 'id' | 'name' | 'cableEquivalent' | 'equipment'>
> = Object.fromEntries(
  [
    [LIFT, 'dumbbell'],
    ['dumbbell-goblet-squat', 'dumbbell'],
    ['barbell-row', 'barbell'],
  ].map(([id, category]) => [
    id!,
    { id: id!, name: id!, cableEquivalent: false, equipment: [{ category }] } as never,
  ]),
);
const exercises = { getById: (id: string) => catalog[id] };

const row = (over: Partial<StoredPlannedExercise>): StoredPlannedExercise => ({
  ...PLANNED,
  exerciseId: LIFT,
  ...over,
});
const PAIR = row({ targetWeightLbs: 100, targetLoadBasis: 'dumbbell_pair' });
const EACH = row({ targetWeightLbs: 50, targetLoadBasis: 'dumbbell_each' });
const UNSAID = row({ targetWeightLbs: 100 });

const KINDS = [
  ['a pair at 100', PAIR],
  ['50 in each hand', EACH],
] as const;

let store: SessionStore;
let state: ServerState;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  store = openTestStore();
  await seedPlan(store);
  const config = { adapter: 'node' };
  state = { store, exercises, config, slots: new Map() } as unknown as ServerState;
});

afterEach(async () => {
  vi.useRealTimers();
  await store.close();
});

/** One working set inside the planned reps, 50 in each hand unless it says otherwise. */
async function lifted(weightLbs: number | null = 50, isPerHand = true): Promise<void> {
  const session = { id: 's', startedAt: DONE_AT, endedAt: DONE_AT, kind: 'training' as const };
  await store.putSession({ ...session, exerciseId: LIFT });
  const set = toppedOutSet(1, { startedAt: DONE_AT, weightLbs });
  await store.putSet({
    ...set,
    ...{ sessionId: 's', exerciseId: LIFT, userId: LOCAL_USER_ID, reps: set.reps.slice(0, 10) },
    ...(isPerHand ? { loadBasis: 'dumbbell_each' as const } : {}),
  });
}

async function onSummary(): Promise<SessionSummaryExercise> {
  const units = { store, exercises };
  return (await buildSessionSummary({ store, units, nameOf: () => undefined }, 's'))!.exercises[0]!;
}

describe('how a lift with two dumbbells is known', () => {
  it.each([
    [LIFT, 'two_dumbbells'],
    ['dumbbell-goblet-squat', 'no_unit'],
    ['barbell-row', 'no_unit'],
  ])('%s is %s', async (id, units) => {
    expect(await readLiftUnits({ store, exercises }, id)).toBe(units);
  });
});

describe('the one reading of the number', () => {
  it.each([
    ['a pair at 100', PAIR, { counts: 'pair', eachLbs: 50 }, { perUnitLbs: 50, perHand: true }],
    ['50 in each hand', EACH, { counts: 'each_dumbbell' }, { perUnitLbs: 50, perHand: true }],
    ['a number nobody explained', UNSAID, { counts: 'each_or_pair' }, undefined],
  ])('is %s', (_name, planned, reading, load) => {
    expect(readPlannedWeight(planned, 'two_dumbbells')).toEqual(reading);
    expect(statedPlannedLoad(planned, 'two_dumbbells')).toEqual(load);
  });

  it('is plain on a barbell or one dumbbell, where one meaning fits', () => {
    expect(statedPlannedLoad(UNSAID, 'no_unit')).toEqual({ perUnitLbs: 100 });
  });

  it("gives no unit a dumbbell's weight, even on a lift that is now done on units", () => {
    const noLoad = { kind: 'no_load', reason: 'scale_mismatch' };

    expect(plannedUnitSetting(PAIR, 'one_unit', UNIT_LADDER)).toEqual(noLoad);
    expect(statedPlannedLoad(PAIR, 'one_unit')).toBeUndefined();
  });

  it('gives the coaching rules one dumbbell, or no scale to step from', () => {
    expect(coachedWeight(PAIR, 'two_dumbbells')).toEqual({ lbs: 50, scale: 'free_weight' });
    expect(coachedWeight(UNSAID, 'two_dumbbells')).toEqual({ lbs: 100, scale: null });
  });
});

describe('the change since last time', () => {
  const last: SessionSummaryPreviousSet[] = [
    { weightLbs: 50, loadLabel: '', repCount: 8, side: null, isBarTotal: false, isPerHand: true },
  ];

  it.each(KINDS)('is none for %s against 50 lifted in each hand', (_name, planned) => {
    expect(loadChange(planned, 'two_dumbbells', last)).toBe(0);
  });

  it('is not known while nobody said what the plan counts, or the log does not say', () => {
    const { isPerHand: _, ...unsaid } = last[0]!;

    expect(loadChange(UNSAID, 'two_dumbbells', last)).toBeUndefined();
    expect(loadChange(PAIR, 'two_dumbbells', [unsaid])).toBeUndefined();
  });
});

describe("today's workout and the plan page", () => {
  const readToday = async () => (await readTodaysWorkout(state, NOW))!.exercises[0]!;
  const readLine = async (): Promise<string> => {
    const tree = await fetchPlanTree(store, { store, exercises }, () => undefined);
    return prescriptionLine(tree.program!.blocks[0]!.weeks[0]!.templates[0]!.exercises[0]!);
  };

  it.each([
    ['a pair at 100', PAIR, 100, 'lb pair (50 each)'],
    ['50 in each hand', EACH, 50, 'lb each'],
  ])('say %s in words, with no change', async (_name, planned, load, unit) => {
    await store.putPlannedExercise(planned);
    await lifted();

    const today = await readToday();

    expect(today.changeLbs).toBe(0);
    expect(plannedLoadCells(today.weightLbs, today.weightReading)).toEqual({ load, unit });
    expect(await readLine()).toContain(`@ ${load} ${unit}`);
  });

  it('name a change for each dumbbell', async () => {
    await store.putPlannedExercise({ ...PAIR, targetWeightLbs: 110 });
    await lifted();

    const today = await readToday();

    expect(today.changeLbs).toBe(5);
    expect(loadNote(today, 'lbs')).toContain('5 lb each');
  });

  it('ask what a number nobody explained counts, and name no change', async () => {
    await store.putPlannedExercise(UNSAID);
    await lifted();

    expect(await readToday()).not.toHaveProperty('changeLbs');
    expect(await readLine()).toContain('100 lb, each or pair?');
  });
});

describe('the live page', () => {
  const view = (planned: StoredPlannedExercise) =>
    buildSessionPlanView(
      {
        ...{ match: planned, planned: [planned], activeExerciseId: LIFT, title: null },
        liftUnits: new Map([[LIFT, 'two_dumbbells']]),
      },
      undefined,
    );

  it("gives a set the weight of one dumbbell, and the list the pair's in words", () => {
    expect(view(PAIR)).toMatchObject({
      weightLbs: 50,
      exercises: [{ weightLbs: 100, weightReading: { counts: 'pair', eachLbs: 50 } }],
    });
  });

  it('marks a number nobody explained', () => {
    expect(view(UNSAID).exercises).toMatchObject([{ weightReading: { counts: 'each_or_pair' } }]);
  });
});

describe('the session summary, the plan tool and the weekly report', () => {
  const suggest = suggestOnState;

  it.each(KINDS)('hold at 50 in each hand for %s', async (_name, planned) => {
    await store.putPlannedExercise(planned);
    await lifted();

    expect((await onSummary()).progression).toMatchObject({
      ...{ delta: 0, nextLoadLbs: 50, targetWeightLbs: 50 },
    });
    expect(await suggest()).toMatchObject({ delta: 0 });
    const report = await buildWeeklyReport(state, { format: 'json' } as never);
    expect(report.progression).toMatchObject([{ exerciseId: LIFT, delta: 0 }]);
  });

  it.each(KINDS)('step from one dumbbell when the log has no load, for %s', async (_, planned) => {
    await store.putPlannedExercise(planned);
    await lifted(null);

    expect((await onSummary()).progression).toMatchObject({ delta: 0, nextLoadLbs: 50 });
  });

  it('name no load to step from while nobody said what the number counts', async () => {
    await store.putPlannedExercise(UNSAID);
    await lifted(null);

    expect((await onSummary()).progression).toMatchObject({
      ...{ nextLoadLbs: null, targetWeightLbs: null },
    });
  });

  it.each([
    [PAIR, '50 lb each dumbbell.'],
    [EACH, '50 lb each dumbbell.'],
    [UNSAID, 'Nobody said if this is one dumbbell or the pair.'],
  ])('tell the coach what the row counts', async (planned, note) => {
    const { plannedLoad } = await withPlannedLoad({ store, exercises }, planned);

    expect(plannedLoad).toMatchObject({ kind: 'no_load' });
    expect(plannedLoad!.note).toContain(note);
  });
});

/** `plan.suggest_progression` for the lift, on the catalog above. */
async function suggestOnState(): Promise<Record<string, unknown>> {
  return suggestProgressionOn(store, { programId: 'prog-1', exerciseId: LIFT }, state)();
}

describe('a message about a missed day', () => {
  const nextLift = async () => {
    await store.putAccountabilityState({
      ...{ userId: LOCAL_USER_ID, state: 'missed', enteredAt: '2026-03-16T12:00:00' },
      ...{ consecutiveMisses: 1, ghostSends: [], lastInboundAt: null },
      ...{ proactiveSends: [], holdingUntil: null },
    });
    const at = '2026-03-19T12:00:00';
    const { text, inputsUsed } = await describeAccountabilityPreview(state, { at });
    return { text, lift: inputsUsed!.nextWorkout!.exercises[0]! };
  };

  it.each(KINDS)('names one dumbbell for %s', async (_name, planned) => {
    await store.putPlannedExercise(planned);

    const { text, lift } = await nextLift();

    expect(lift.load).toEqual({ perUnitLbs: 50, perHand: true });
    expect(text).toContain('50 lb each');
  });

  it('names no load while nobody said what the number counts', async () => {
    await store.putPlannedExercise(UNSAID);

    const { text, lift } = await nextLift();

    expect(lift).not.toHaveProperty('load');
    expect(text).not.toContain('100');
  });
});
