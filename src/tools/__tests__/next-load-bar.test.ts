// The next load on a bar two units share (VW-1176): 4 lb up and 6 lb down in the total, half on
// each unit. The tool, the session summary and the weekly report must all say it the same way: a
// total's step taken on one unit doubles it. Every load here is invented.
//
// MUTATION CONTROL: see the sibling `.mutations.json`.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { estimateE1RMFromReps } from '@voltras/workout-analytics';

import { UNIT_LADDER } from '../../analytics/bar-target.js';
import { buildSessionSummary } from '../../dashboard/read-models/session-summary.js';
import type { SessionSummaryExercise } from '../../dashboard/read-models/session-summary-view.js';
import {
  e1rmBySet,
  nextLoadText,
  nextTimeChip,
  setLoadText,
} from '../../dashboard/spa/planner/session-summary-model.js';
import type { ServerState } from '../../state/server-state.js';
import { openTestStore, type SessionStore } from '../../store/__tests__/open-test-store.js';
import { LOCAL_USER_ID } from '../../store/types.js';
import { PLANNED, seedPlan, suggestProgressionOn, toppedOutSet } from './fixtures/stale-basis.js';

vi.mock('@voltras/node-sdk', () => ({
  VoltraSDKError: class extends Error {},
  TrainingMode: {},
  TrainingModeNames: {},
}));

const { buildWeeklyReport } = await import('../report-tools.js');

const BAR = 'vts-squat';
const PLAIN = 'bench-press';
/** Reps in the planned 8 to 12: topped out, in the band, and missed. */
const UP = 12;
const HOLD = 10;
const DOWN = 6;

let store: SessionStore;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-03-20T18:00:00.000Z'));
  store = openTestStore();
  await seedPlan(store);
  await store.putPlannedExercise({ ...PLANNED, id: 'pe-bar', exerciseId: BAR, orderIndex: 1 });
});

afterEach(async () => {
  vi.useRealTimers();
  await store.close();
});

interface Trained {
  day?: string;
  reps?: number;
  /** One unit's setting on each unit that recorded the set; `null` records none. */
  units: readonly (number | null)[];
  exerciseId?: string;
}

/** One working set, logged as one session per unit the way two connected units are. */
async function trained({ day = '2026-03-18', reps = UP, units, exerciseId = BAR }: Trained) {
  const startedAt = `${day}T12:00:00.000Z`;
  const ids = units.map((_, unit) => `${day}-${exerciseId}-${unit}`);
  for (const [unit, weightLbs] of units.entries()) {
    const id = ids[unit]!;
    await store.putSession({ kind: 'training', id, startedAt, endedAt: startedAt, exerciseId });
    const set = toppedOutSet(1, { startedAt, weightLbs });
    const own = set.reps
      .slice(0, reps)
      .map((rep, index) => ({ ...rep, id: `${id}-${index}`, setId: id }));
    const row = { ...set, id, sessionId: id, exerciseId, reps: own, userId: LOCAL_USER_ID };
    await store.putSet({ ...row, bilateralGroupId: `${day}-${exerciseId}` });
  }
}

interface Suggestion {
  delta: number;
  perUnitDelta?: number;
  nextLoad?: { totalLbs: number; perUnitLbs: number };
  reEntry?: { loadLbs: number };
  returnRamp?: { loadLbs: number };
  reasoning: string;
  basedOnSessionId: string;
}

const tool = async (exerciseId = BAR): Promise<Suggestion> =>
  (await suggestProgressionOn(store, {
    programId: 'prog-1',
    exerciseId,
  })()) as unknown as Suggestion;

async function onSummary(exerciseId = BAR): Promise<SessionSummaryExercise> {
  const { basedOnSessionId } = await tool(exerciseId);
  const units = { store, exercises: { getById: () => undefined } };
  const deps = { store, units, nameOf: () => undefined };
  return (await buildSessionSummary(deps, basedOnSessionId))!.exercises[0]!;
}

async function reportLine(exerciseId = BAR): Promise<{ delta: number; text: string } | undefined> {
  const exercises = { getById: () => undefined };
  const config = { adapter: 'node' };
  const state = { store, exercises, config, slots: new Map() } as unknown as ServerState;
  const report = await buildWeeklyReport(state, { format: 'json' } as never);
  return report.progression.find((line) => line.exerciseId === exerciseId);
}

describe('the step on a shared bar (VW-1176)', () => {
  it.each([
    ['up from 80', UP, 40, 4, 84],
    ['a hold at 80', HOLD, 40, 0, 80],
    ['down from 80', DOWN, 40, -6, 74],
    ['down from 2 above the lightest', DOWN, UNIT_LADDER.minLbs + 2, -4, UNIT_LADDER.minLbs * 2],
    ['down from the lightest', DOWN, UNIT_LADDER.minLbs, 0, UNIT_LADDER.minLbs * 2],
  ])('is %s in the total', async (_, reps, each, delta, totalLbs) => {
    await trained({ reps, units: [each, each] });

    const suggestion = await tool();

    expect(suggestion.delta).toBe(delta);
    expect(suggestion.perUnitDelta).toBe(delta / 2);
    expect(suggestion.nextLoad).toEqual({ totalLbs, perUnitLbs: totalLbs / 2 });
    expect(suggestion.reasoning).toContain(`${totalLbs} lb total (${totalLbs / 2} each)`);
  });

  it('is the same on the tool, the summary and the report', async () => {
    await trained({ units: [40, 40] });

    const exercise = await onSummary();

    expect((await tool()).delta).toBe(4);
    expect(exercise.progression).toMatchObject({ delta: 4, nextLoadLbs: 84, nextPerUnitLbs: 42 });
    expect(nextLoadText(exercise, 'lbs')).toEqual({ load: '84 lb total', each: '42 lb each' });
    expect(nextTimeChip(exercise, 'lbs')).toContain('4');
    expect(await reportLine()).toMatchObject({ delta: 4 });
    expect((await reportLine())?.text).toContain('+4 lb total (+2 each)');
  });

  it("keeps the total when only one unit's row was given to another lifter", async () => {
    await trained({ units: [40, 40] });
    await store.patchSetLifter(`2026-03-18-${BAR}-1`, 'guest');

    expect(await tool()).toMatchObject({ delta: 4, nextLoad: { totalLbs: 84, perUnitLbs: 42 } });
    expect((await onSummary()).sets[0]?.barLoad).toMatchObject({ otherUnitLbs: 40 });
  });

  it('starts from the planned total when neither unit recorded a load', async () => {
    const row = { ...PLANNED, id: 'pe-bar', exerciseId: BAR, orderIndex: 1 };
    await store.putPlannedExercise({ ...row, targetWeightLbs: 80, targetWeightScale: 'bar_total' });
    await trained({ units: [null, null] });

    expect(await tool()).toMatchObject({ delta: 4, nextLoad: { totalLbs: 84, perUnitLbs: 42 } });
    expect((await onSummary()).progression).toMatchObject({ nextLoadLbs: 84 });
  });

  it('steps down from a light planned total to the lightest setting at most, on all three', async () => {
    const light = UNIT_LADDER.minLbs + 1;
    const row = { ...PLANNED, id: 'pe-bar', exerciseId: BAR, orderIndex: 1 };
    const planned = { targetWeightLbs: light * 2, targetWeightScale: 'bar_total' as const };
    await store.putPlannedExercise({ ...row, ...planned });
    await trained({ reps: DOWN, units: [null, null] });

    const { nextLoad, delta } = await tool();

    expect(nextLoad?.perUnitLbs).toBe(UNIT_LADDER.minLbs);
    expect(delta).toBe(-2);
    expect((await onSummary()).progression).toMatchObject({ delta: -2 });
    expect(await reportLine()).toMatchObject({ delta: -2, perUnitDelta: -1 });
  });

  it('names no load, and says so, when the plan never said what its number counts', async () => {
    const row = { ...PLANNED, id: 'pe-bar', exerciseId: BAR, orderIndex: 1 };
    await store.putPlannedExercise({ ...row, targetWeightLbs: 80 });
    await trained({ units: [null, null] });

    const suggestion = await tool();

    expect(suggestion).not.toHaveProperty('nextLoad');
    expect(suggestion.reasoning).toContain('No load is on record to step from.');
    expect((await onSummary()).progression).toMatchObject({ nextLoadLbs: null });
  });
});

describe('two units that give no total (VW-1176)', () => {
  it.each([
    ['set differently', [40, 45], 'not set the same (40 and 45 lb)'],
    ['with one not recorded', [40], "the other unit's set is not on record"],
    ['with one load missing', [40, null], 'not set the same'],
  ])('holds with units %s, and says why', async (_, units, why) => {
    await trained({ units });

    const suggestion = await tool();

    expect(suggestion).toMatchObject({ delta: 0, perUnitDelta: 0 });
    expect(suggestion).not.toHaveProperty('nextLoad');
    expect(suggestion.reasoning).toContain(why);
    expect(nextLoadText(await onSummary(), 'lbs')).toBeNull();
  });
});

describe('a shared bar on the way back from a break (VW-1176)', () => {
  it('doubles the window load for the total, on all three', async () => {
    await trained({ day: '2025-12-15', units: [150, 150] });
    await trained({ day: '2026-03-16', units: [50, 50] });

    const suggestion = await tool();

    expect(suggestion).toMatchObject({ delta: 0, nextLoad: { totalLbs: 100, perUnitLbs: 50 } });
    expect(suggestion.reasoning).toContain('The loads below are for one unit.');
    expect((await onSummary()).progression).toMatchObject({ nextLoadLbs: 100 });
    expect((await reportLine())?.delta).toBe(0);
  });

  it('steps down after a long gap by the same amount on each unit', async () => {
    await trained({ day: '2026-02-10', units: [100, 100] });

    const { delta, perUnitDelta, nextLoad } = await tool();

    expect(perUnitDelta).toBeLessThan(0);
    expect(delta).toBe(perUnitDelta! * 2);
    expect(nextLoad?.perUnitLbs).toBe(100 + perUnitDelta!);
    expect(nextLoad?.totalLbs).toBe(nextLoad!.perUnitLbs * 2);
  });

  it('gives no total after more than six months away', async () => {
    await trained({ day: '2025-09-18', units: [40, 40] });

    const suggestion = await tool();

    expect(suggestion).toMatchObject({ delta: 0, perUnitDelta: 0 });
    expect(suggestion.nextLoad).toBeUndefined();
    expect(suggestion.reasoning).not.toContain('Next:');
    expect((await onSummary()).progression).toBeNull();
  });

  it('never goes above the lighter unit when the two were set differently', async () => {
    await trained({ day: '2025-12-15', units: [150, 150] });
    await trained({ day: '2026-03-16', units: [50, 45] });

    const { nextLoad, reEntry } = await tool();

    expect(nextLoad!.perUnitLbs).toBeLessThanOrEqual(45);
    expect(reEntry?.loadLbs).toBe(nextLoad!.perUnitLbs);
  });

  it('gives the climb back at the lighter unit too when the two were set differently', async () => {
    await trained({ day: '2025-12-01', units: [150, 150] });
    for (const day of ['2026-02-28', '2026-03-05', '2026-03-10']) {
      await trained({ day, units: [50, 50] });
    }
    await trained({ day: '2026-03-17', units: [65, 60] });

    const { nextLoad, returnRamp } = await tool();

    expect(nextLoad!.perUnitLbs).toBe(60);
    expect(returnRamp?.loadLbs).toBe(60);
  });
});

describe('the sets above the next load (VW-1176)', () => {
  const shown = async (exerciseId = BAR): Promise<string> =>
    setLoadText((await onSummary(exerciseId)).sets[0]!, 'lbs');

  it.each([
    ['the total when both units match', [40, 40], '80 lb total'],
    ['one unit, named, when the other is not on record', [40], '40 lb, one unit'],
  ])('show %s', async (_, units, text) => {
    await trained({ units });

    expect(await shown()).toBe(text);
  });

  it('show both settings when they differ', async () => {
    await trained({ units: [40, 45] });

    expect(['40 + 45 lb', '45 + 40 lb']).toContain(await shown());
  });

  it("estimate the bar's max, not one unit's", async () => {
    await trained({ units: [40, 45] });
    const uneven = e1rmBySet(await onSummary())[0]!.e1rm!;

    expect(uneven).toBeCloseTo(estimateE1RMFromReps(85, UP).e1RM, 0);
  });

  it('estimate no max when the other unit is not on record', async () => {
    await trained({ units: [40] });

    expect(e1rmBySet(await onSummary())[0]!.e1rm).toBeNull();
  });

  it('show the plain load off the bar', async () => {
    await trained({ units: [40, 40], exerciseId: PLAIN });

    expect(await shown(PLAIN)).toBe('40 lb');
  });
});

describe('a lift off the bar (VW-1176)', () => {
  it.each([
    ['up', UP, 5],
    ['down', DOWN, -5],
  ])('keeps its 5 lb step %s and gains no bar fields', async (_, reps, delta) => {
    await trained({ reps, units: [40, 40], exerciseId: PLAIN });

    const suggestion = await tool(PLAIN);

    expect(suggestion.delta).toBe(delta);
    expect(suggestion).not.toHaveProperty('perUnitDelta');
    expect(suggestion).not.toHaveProperty('nextLoad');
    expect(suggestion.reasoning).not.toContain('total');
    expect(nextLoadText(await onSummary(PLAIN), 'lbs')).toEqual({
      load: `${40 + delta} lb`,
      each: null,
    });
  });

  it('does not step up when the setup card cannot be read, since it may be a bar', async () => {
    await trained({ units: [40, 40], exerciseId: PLAIN });
    vi.spyOn(store, 'listExerciseSetups').mockRejectedValue(new Error('unreadable'));

    const suggestion = await tool(PLAIN);

    expect(suggestion.delta).toBe(0);
    expect(suggestion.reasoning).toContain('the setup card cannot be read');
  });
});
