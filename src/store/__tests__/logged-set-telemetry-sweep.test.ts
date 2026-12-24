// A set logged with no device carries no rep rows, no device count and no velocity
// (VW-1038). Every reader that measures telemetry must read it as unknown or skip it:
// never a 0 that reads as a measurement, and never a throw. One store holds only logged
// sets, and each telemetry reader runs over it. Every value here is synthetic.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildSessionSummary } from '../../dashboard/read-models/session-summary.js';
import { evaluateFailureCandidate } from '../failure-harvest.js';
import { inferExerciseSetups, setMedianRomM } from '../exercise-setups.js';
import { LOCAL_USER_ID } from '../sqlite-store.js';
import type { StoredPlannedExercise, StoredSet } from '../types.js';
import { openTestStore, type SessionStore } from './open-test-store.js';

vi.mock('@voltras/node-sdk', () => ({
  VoltraSDKError: class extends Error {},
  TrainingMode: {},
  TrainingModeNames: {},
}));

const { computeProgressionDelta } = await import('../../tools/plan-tools.js');

const EXERCISE_ID = 'bench-press';
const SESSION_ID = 'sess-logged';
const AT = '2026-11-02T18:00:00.000Z';
const KEY = { userId: LOCAL_USER_ID, exerciseId: EXERCISE_ID };

function loggedSet(n: number): StoredSet {
  return {
    id: `logged-${String(n)}`,
    sessionId: SESSION_ID,
    userId: LOCAL_USER_ID,
    exerciseId: EXERCISE_ID,
    startedAt: AT,
    endedAt: AT,
    partial: false,
    weightLbs: 95,
    setPurpose: 'working',
    capture: 'logged',
    loggedReps: 8,
    statedRir: 1,
    loadBasis: 'bar_and_plates',
    reps: [],
  };
}

const PLANNED: StoredPlannedExercise = {
  id: 'pe-1',
  workoutTemplateId: 'tpl-1',
  exerciseId: EXERCISE_ID,
  orderIndex: 0,
  targetSets: 3,
  targetRepsLow: 6,
  targetRepsHigh: 8,
};

let store: SessionStore;
let sets: StoredSet[];

beforeEach(async () => {
  store = openTestStore();
  await store.putSession({ id: SESSION_ID, startedAt: AT, endedAt: AT, kind: 'training' });
  for (const n of [1, 2, 3]) await store.putSet(loggedSet(n));
  sets = await store.getSetsForSession(SESSION_ID);
});

afterEach(async () => {
  await store.close();
});

describe('telemetry readers over sets logged with no device', () => {
  it('leaves the baseline cold, with no MVT fit', async () => {
    const baseline = await store.recalcBaseline(KEY);

    expect(baseline.state).toBe('COLD');
    expect(baseline.observedSessions).toBe(0);
    expect(baseline.optimalMvt).toBeUndefined();
  });

  it('fits no RIR-velocity curve, though each set states its reps in reserve', async () => {
    const fit = await store.refitRirVelocityModel(LOCAL_USER_ID, EXERCISE_ID);

    expect(fit.model).toBeNull();
  });

  it('harvests no failure anchor', async () => {
    expect(evaluateFailureCandidate(sets[0]!).verdict).toBe('not_candidate');
    expect(await store.harvestFailureAnchor(sets[0]!)).toBe('not_candidate');
    expect(await store.reharvestExercise(KEY)).toMatchObject({ failure: 0, abort: 0 });
  });

  it('reads no range of motion and clusters no setup', async () => {
    expect(setMedianRomM(sets[0]!)).toBeUndefined();

    const summary = await inferExerciseSetups(store, KEY);

    expect(summary.setups).toEqual([]);
    expect(summary.setsStamped).toBe(0);
  });

  it('reads effort as unknown and velocity loss as no signal in progression', () => {
    const suggestion = computeProgressionDelta(PLANNED, sets, SESSION_ID);

    expect(suggestion.gates.effort).toBe('unknown');
    expect(suggestion.gates.technique).toBe('unknown');
  });

  it('shows the session summary with no velocity loss and no fatigue verdict', async () => {
    const view = await buildSessionSummary({ store, nameOf: () => 'Bench Press' }, SESSION_ID);
    const exercise = view?.exercises[0];

    expect(exercise?.totalReps).toBe(24);
    expect(exercise?.maxVelocityLossPct).toBeNull();
    expect(exercise?.bestRepVelocity).toBeNull();
    expect(exercise?.sets.map((set) => set.velocityLossPct)).toEqual([null, null, null]);
  });
});
