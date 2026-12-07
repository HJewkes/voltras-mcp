// Progression on stated reps in reserve (VW-1042). When every working set was logged with no
// device, the effort gate reads the lifter's stated reps in reserve against the row's target,
// and a load increase is the smallest jump the equipment allows. A set with telemetry keeps the
// velocity reading. Every lift and load here is invented.

import { describe, expect, it, vi } from 'vitest';
import type { Phase, Rep } from '@voltras/workout-analytics';

import { BARBELL_STEP_LBS, DUMBBELL_STEP_LBS } from '../../analytics/rir-effort-gate.js';
import { openTestStore } from '../../store/__tests__/open-test-store.js';
import type { LoadBasis, StoredPlannedExercise, StoredRep, StoredSet } from '../../store/types.js';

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

const { computeProgressionDelta } = await import('../plan-tools.js');

const PLANNED: StoredPlannedExercise = {
  id: 'pe-bench',
  workoutTemplateId: 'tmpl',
  exerciseId: 'barbell-bench-press',
  orderIndex: 0,
  targetSets: 3,
  targetRepsLow: 6,
  targetRepsHigh: 8,
  targetRir: 1,
  goalKind: 'rep_range',
};

/** A working set the lifter logged: no rep rows, a stated count and reps in reserve. */
function loggedSet(
  index: number,
  statedRir: number | undefined,
  loadBasis: LoadBasis = 'bar_and_plates',
  weightLbs = 135,
): StoredSet {
  return {
    id: `logged-${index}`,
    sessionId: 'sess-prior',
    startedAt: '2026-12-21T18:00:00.000Z',
    endedAt: '2026-12-21T18:01:00.000Z',
    partial: false,
    weightLbs,
    exerciseId: PLANNED.exerciseId,
    reps: [],
    capture: 'logged',
    loggedReps: 8,
    loadBasis,
    ...(statedRir !== undefined ? { statedRir } : {}),
  };
}

function threeLogged(statedRir: number | undefined, loadBasis?: LoadBasis): StoredSet[] {
  return [0, 1, 2].map((index) => loggedSet(index, statedRir, loadBasis));
}

const EMPTY_PHASE: Phase = {
  samples: [],
  startTime: 0,
  endTime: 0,
  startPosition: 0,
  endPosition: 0.4,
  _totalVelocity: 0,
  _totalForce: 0,
  _totalLoad: 0,
  _movementSampleCount: 0,
  _totalHoldDuration: 0,
  peakVelocity: 0,
  peakForce: 0,
  peakLoad: 0,
};

/** A device working set of 8 reps at a flat bar speed (no velocity loss), with a stated RIR. */
function deviceSet(index: number, statedRir: number): StoredSet {
  const id = `device-${index}`;
  const reps: StoredRep[] = Array.from({ length: 8 }, (_, i) => {
    const rep = {
      repNumber: i + 1,
      concentric: { ...EMPTY_PHASE, peakVelocity: 800 },
      eccentric: { ...EMPTY_PHASE, peakVelocity: 560 },
    } as Rep;
    return { ...rep, id: `${id}-r${i}`, setId: id, index: i };
  });
  return {
    id,
    sessionId: 'sess-prior',
    startedAt: '2026-12-21T18:00:00.000Z',
    endedAt: '2026-12-21T18:01:00.000Z',
    partial: false,
    weightLbs: 60,
    exerciseId: 'cable-chest-press',
    reps,
    statedRir,
  };
}

describe('progression on stated reps in reserve', () => {
  it('adds the smallest barbell jump when 3 sets top the band at RIR 3 against a target of 1', () => {
    const result = computeProgressionDelta(PLANNED, threeLogged(3), 'sess-prior');

    expect(result.gates.effort).toBe('easy');
    expect(result.delta).toBe(BARBELL_STEP_LBS);
    expect(BARBELL_STEP_LBS).toBe(2.5);
  });

  it('holds when the sets top the band but stop at RIR 0, below the target', () => {
    const result = computeProgressionDelta(PLANNED, threeLogged(0), 'sess-prior');

    expect(result.gates.effort).toBe('hard');
    expect(result.delta).toBe(0);
    expect(result.reasoning).toContain('below its reps-in-reserve target');
  });

  it('reads no stated RIR as unknown, and does not block the increase', () => {
    const result = computeProgressionDelta(PLANNED, threeLogged(undefined), 'sess-prior');

    expect(result.gates.effort).toBe('unknown');
    expect(result.delta).toBe(BARBELL_STEP_LBS);
  });

  it('reads a set on target, within 1 above it, as unknown rather than easy', () => {
    const result = computeProgressionDelta(PLANNED, threeLogged(2), 'sess-prior');

    expect(result.gates.effort).toBe('unknown');
  });

  it('reads no target as unknown, whatever the sets stated', () => {
    const { targetRir: _dropped, ...noTarget } = PLANNED;

    const result = computeProgressionDelta(noTarget, threeLogged(0), 'sess-prior');

    expect(result.gates.effort).toBe('unknown');
    expect(result.delta).toBe(BARBELL_STEP_LBS);
  });

  it('steps a dumbbell lift by 5 lb per hand', () => {
    const result = computeProgressionDelta(PLANNED, threeLogged(3, 'dumbbell_each'), 'sess-prior');

    expect(result.delta).toBe(DUMBBELL_STEP_LBS);
    expect(DUMBBELL_STEP_LBS).toBe(5);
  });

  it('keeps the velocity reading for device sets that also state an RIR below target', () => {
    const planned = { ...PLANNED, exerciseId: 'cable-chest-press' };
    const sets = [0, 1, 2].map((index) => deviceSet(index, 0));

    const result = computeProgressionDelta(planned, sets, 'sess-prior');

    expect(result.gates.effort).toBe('easy');
    expect(result.delta).toBe(5);
  });
});

describe('a planned row keeps its reps-in-reserve target', () => {
  it('stores targetRir and reads it back', async () => {
    const store = openTestStore();
    await store.putTrainingProgram({ id: 'p', name: 'P', createdAt: '2026-12-01T00:00:00.000Z' });
    await store.putTrainingBlock({
      id: 'b',
      programId: 'p',
      orderIndex: 0,
      name: 'B',
      weeksCount: 1,
    });
    await store.putTrainingWeek({ id: 'w', blockId: 'b', orderIndex: 0, isDeload: false });
    await store.putWorkoutTemplate({ id: 'tmpl', weekId: 'w', orderIndex: 0, name: 'Day A' });

    await store.putPlannedExercise(PLANNED);

    expect((await store.getPlannedExercise(PLANNED.id))?.targetRir).toBe(1);
    await store.close();
  });
});
