// The next-load rule through its own module (VW-1300). Every branch is pinned through
// `plan-tools.ts` in `src/tools/__tests__/plan-progression-*.test.ts`; these tests pin the
// direct import and that both paths are the one rule.

import { describe, expect, it } from 'vitest';

import * as planTools from '../../tools/plan-tools.js';
import type { StoredPlannedExercise, StoredRep, StoredSet } from '../../store/types.js';
import { computeProgressionDelta, DEFAULT_PROGRESSION_CONTEXT } from '../progression.js';

const PLANNED: StoredPlannedExercise = {
  id: 'planned-1',
  workoutTemplateId: 'template-1',
  exerciseId: 'cable-chest-press',
  orderIndex: 0,
  targetSets: 3,
  targetRepsLow: 8,
  targetRepsHigh: 10,
};

function repOf(setId: string, index: number): StoredRep {
  const phase = { peakVelocity: 0 };
  return {
    id: `${setId}-${index}`,
    setId,
    index,
    concentric: phase,
    eccentric: phase,
  } as StoredRep;
}

function setsOf(reps: number): StoredSet[] {
  return [1, 2, 3].map((n) => ({
    id: `set-${n}`,
    sessionId: 'session-1',
    exerciseId: PLANNED.exerciseId,
    startedAt: `2026-03-02T10:0${n}:00.000Z`,
    endedAt: `2026-03-02T10:0${n}:40.000Z`,
    weightLbs: 50,
    reps: Array.from({ length: reps }, (_, index) => repOf(`set-${n}`, index)),
    partial: false,
  }));
}

describe('computeProgressionDelta', () => {
  it.each([
    ['adds 5 lb when the sets top the band', 10, 5],
    ['holds when the sets land in the band', 9, 0],
    ['backs off 5 lb when the sets miss the band', 6, -5],
  ])('%s', (_name, reps, delta) => {
    expect(computeProgressionDelta(PLANNED, setsOf(reps), 'session-1')).toMatchObject({
      delta,
      repDelta: 0,
      basedOnSessionId: 'session-1',
    });
  });

  it('is the same rule the plan tools export', () => {
    expect(planTools.computeProgressionDelta).toBe(computeProgressionDelta);
    expect(planTools.DEFAULT_PROGRESSION_CONTEXT).toBe(DEFAULT_PROGRESSION_CONTEXT);
  });
});
