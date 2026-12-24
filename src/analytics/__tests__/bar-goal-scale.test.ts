// VW-1106: which load scale a stored goal target on a shared bar was set at, told from its
// own start set. Synthetic rows only.
//
// MUTATION CONTROL: see the sibling `.mutations.json`.

import { estimateE1RMFromReps } from '@voltras/workout-analytics';
import { describe, expect, it } from 'vitest';

import { pairRows, unitRow } from '../../store/__tests__/fixtures/bar-pairs.js';
import type { StoredGoalTarget } from '../../store/types.js';
import { goalTargetScale } from '../bar-goal-scale.js';

const AT = '2026-01-05T10:00:00.000Z';
const [LEFT, RIGHT] = pairRows({ key: 'start', startedAt: AT, coupling: 'rigid' });
const ROWS = [LEFT, RIGHT];

function topLoadTarget(startValue: number, startMeasuredAt = LEFT.endedAt!): StoredGoalTarget {
  return {
    metric: 'top_load_at_reps',
    exerciseId: 'vts-squat',
    startValue,
    startMeasuredAt,
  } as StoredGoalTarget;
}

describe('goalTargetScale (VW-1106)', () => {
  it('finds a target set at one unit load', () => {
    expect(goalTargetScale(topLoadTarget(40), ROWS, undefined)).toBe('per_unit');
  });

  it('reads a target set at the total as every lift is read', () => {
    expect(goalTargetScale(topLoadTarget(80), ROWS, undefined)).toBe('as_read');
  });

  it('cannot tell when the start matches neither reading', () => {
    expect(goalTargetScale(topLoadTarget(60), ROWS, undefined)).toBe('unresolved');
  });

  it('cannot tell when the start set is gone', () => {
    const target = topLoadTarget(40, '2025-12-01T10:00:00.000Z');

    expect(goalTargetScale(target, ROWS, undefined)).toBe('unresolved');
  });

  it('cannot tell when the start set has no partner row', () => {
    expect(goalTargetScale(topLoadTarget(40), [LEFT], undefined)).toBe('unresolved');
  });

  it('reads a lift that is not a bar as every lift is read', () => {
    const row = unitRow({
      id: 'cable',
      side: 'left',
      startedAt: AT,
      weightLbs: 40,
      reps: 8,
      exerciseId: 'synthetic-cable-press',
    });
    const target = { ...topLoadTarget(40, row.endedAt), exerciseId: 'synthetic-cable-press' };

    expect(goalTargetScale(target, [row], undefined)).toBe('as_read');
  });

  it('reads an older catalog pair as one unit when the card says the units are independent', () => {
    const older = pairRows({ key: 'older', startedAt: AT });

    expect(goalTargetScale(topLoadTarget(40, older[0].endedAt), older, 'independent')).toBe(
      'as_read',
    );
  });

  it('compares a fixed-load target by its anchor load', () => {
    const target = {
      ...topLoadTarget(8),
      metric: 'reps_at_load',
      anchorLoad: 40,
    } as StoredGoalTarget;

    expect(goalTargetScale(target, ROWS, undefined)).toBe('per_unit');
  });

  it("finds an e1RM target set at one unit's load from its start week", () => {
    const target = {
      metric: 'e1rm_trend',
      exerciseId: 'vts-squat',
      startValue: estimateE1RMFromReps(40, 8).e1RM,
      startMeasuredAt: '2026-01-05T00:00:00.000Z',
    } as StoredGoalTarget;

    expect(goalTargetScale(target, ROWS, undefined)).toBe('per_unit');
    expect(
      goalTargetScale({ ...target, startValue: estimateE1RMFromReps(80, 8).e1RM }, ROWS, undefined),
    ).toBe('as_read');
  });
});
