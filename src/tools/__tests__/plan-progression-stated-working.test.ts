// Progression judges the heaviest sets even when the lifter states lighter ones were working
// sets (VW-1053). The report lists those lighter sets; the progression call must not move
// because of them. Every lift and load here is invented.
//
// MUTATION CONTROL. Scoring `selectReportedWorkingSets` instead of `selectWorkingSets` in
// `computeProgressionDelta` turns the two short lighter sets into misses, and the first case
// fails.

import { describe, expect, it, vi } from 'vitest';

import type { StoredPlannedExercise, StoredSet } from '../../store/types.js';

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
  id: 'pe-row',
  workoutTemplateId: 'tmpl',
  exerciseId: 'synthetic-row',
  orderIndex: 0,
  targetSets: 3,
  targetRepsLow: 6,
  targetRepsHigh: 8,
  goalKind: 'rep_range',
};

/** A stated working set the lifter logged: a stated count, no rep rows. */
function statedSet(index: number, weightLbs: number, reps: number): StoredSet {
  return {
    id: `stated-${index}`,
    sessionId: 'sess-prior',
    startedAt: '2026-11-02T18:00:00.000Z',
    endedAt: '2026-11-02T18:01:00.000Z',
    partial: false,
    weightLbs,
    exerciseId: PLANNED.exerciseId,
    reps: [],
    capture: 'logged',
    loggedReps: reps,
    loadBasis: 'bar_and_plates',
    setPurpose: 'working',
    purposeStated: true,
  };
}

const TOP_SETS = [statedSet(3, 120, 8), statedSet(4, 120, 8), statedSet(5, 120, 8)];

describe('progression with lighter stated working sets', () => {
  it('suggests the same step whether or not short lighter stated sets came first', () => {
    const lighter = [statedSet(1, 70, 3), statedSet(2, 100, 4)];

    const topOnly = computeProgressionDelta(PLANNED, TOP_SETS, 'sess-prior');
    const withLighter = computeProgressionDelta(PLANNED, [...lighter, ...TOP_SETS], 'sess-prior');

    expect(topOnly.delta).toBeGreaterThan(0);
    expect(withLighter).toEqual(topOnly);
  });
});
