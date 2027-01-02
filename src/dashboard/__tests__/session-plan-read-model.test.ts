// Unit tests for the session-plan read-model (VW-41/43/46/49).
//
// Pure shaping only — no store, no HTTP. Covers the properties `server.ts`'s
// `fetchSessionPlan` used to test end-to-end: target fields carried through
// verbatim, tempo resolution (coach override > exercise default > none), the
// ordered/named planned-exercise rail, and the pre-resolved title passthrough.

import type { LiftUnits } from '../../plan/lift-units.js';
import { describe, expect, it } from 'vitest';

import {
  buildPlannedExerciseList,
  buildSessionPlanView,
  type ExerciseCatalogLookup,
  type SessionPlanRows,
} from '../read-models/session-plan.js';
import type { StoredPlannedExercise } from '../../store/types.js';

function plannedRow(overrides: Partial<StoredPlannedExercise> = {}): StoredPlannedExercise {
  return {
    id: 'pe1',
    workoutTemplateId: 't1',
    exerciseId: 'bench',
    orderIndex: 0,
    targetSets: 3,
    ...overrides,
  };
}

const NO_CARDS = new Map<string, LiftUnits>();

describe('buildSessionPlanView', () => {
  it('carries target sets/reps/load/RPE/rest through verbatim', () => {
    const rows: SessionPlanRows = {
      activeExerciseId: 'bench',
      match: plannedRow({
        targetSets: 4,
        targetRepsLow: 8,
        targetRepsHigh: 10,
        targetWeightLbs: 135,
        targetRpe: 8,
        restSec: 120,
      }),
      planned: [plannedRow({ targetSets: 4 })],
      liftUnits: NO_CARDS,
      title: null,
    };
    const view = buildSessionPlanView(rows, undefined);
    expect(view).toMatchObject({
      sets: 4,
      repsLow: 8,
      repsHigh: 10,
      weightLbs: 135,
      rpe: 8,
      restSec: 120,
    });
  });

  it('carries the tier signal through when the caller read one (VW-668)', () => {
    const tier = { tier: 'intermediate', confidence: 'confident', source: 'declared' } as const;
    const rows: SessionPlanRows = {
      activeExerciseId: 'bench',
      match: plannedRow(),
      planned: [plannedRow()],
      liftUnits: NO_CARDS,
      title: null,
      tier,
    };
    expect(buildSessionPlanView(rows, undefined).tier).toEqual(tier);
  });

  it('omits the tier when the caller gave none (VW-668)', () => {
    const rows: SessionPlanRows = {
      activeExerciseId: 'bench',
      match: plannedRow(),
      planned: [plannedRow()],
      liftUnits: NO_CARDS,
      title: null,
    };
    expect(buildSessionPlanView(rows, undefined)).not.toHaveProperty('tier');
  });

  it('carries the goal and the rest learning flag through (VW-537)', () => {
    const rows: SessionPlanRows = {
      activeExerciseId: 'bench',
      match: plannedRow({
        goalKind: 'velocity_loss',
        targetVelocityLossPct: 20,
        restLearning: false,
        restSec: 180,
      }),
      planned: [plannedRow()],
      liftUnits: NO_CARDS,
      title: null,
    };
    expect(buildSessionPlanView(rows, undefined)).toMatchObject({
      goalKind: 'velocity_loss',
      velocityLossPct: 20,
      restLearning: false,
      restSec: 180,
    });
  });

  it('omits optional fields the plan never set, rather than nulling them', () => {
    const rows: SessionPlanRows = {
      activeExerciseId: 'bench',
      match: plannedRow(),
      planned: [plannedRow()],
      liftUnits: NO_CARDS,
      title: null,
    };
    const view = buildSessionPlanView(rows, undefined);
    expect(view.repsLow).toBeUndefined();
    expect(view.restSec).toBeUndefined();
    expect(view.title).toBeUndefined();
  });

  it('resolves the coach-set tempo override over the exercise default', () => {
    const rows: SessionPlanRows = {
      activeExerciseId: 'cable-lateral-raise',
      match: plannedRow({
        exerciseId: 'cable-lateral-raise',
        targetTempo: { ecc: 4, pauseBottom: 2, con: 1, pauseTop: 0 },
      }),
      planned: [],
      liftUnits: NO_CARDS,
      title: null,
    };
    // cable-lateral-raise's byExercise default is [3, 0, 1, 1] — every slot
    // here differs from it, so a fallback to the default fails this assertion.
    expect(buildSessionPlanView(rows, undefined).tempo).toEqual([4, 2, 1, 0]);
  });

  it('falls back to the movement-pattern default when no coach tempo is set', () => {
    const catalog: ExerciseCatalogLookup = { getById: () => ({ movementPattern: 'push' }) };
    const rows: SessionPlanRows = {
      activeExerciseId: 'barbell-bench-press',
      match: plannedRow({ exerciseId: 'barbell-bench-press' }),
      planned: [],
      liftUnits: NO_CARDS,
      title: null,
    };
    expect(buildSessionPlanView(rows, catalog).tempo).toEqual([3, 0, 1, 0]);
  });

  it('omits tempo when neither a coach override nor a default resolves', () => {
    const rows: SessionPlanRows = {
      activeExerciseId: 'unknown_movement',
      match: plannedRow({ exerciseId: 'unknown_movement' }),
      planned: [],
      liftUnits: NO_CARDS,
      title: null,
    };
    expect(buildSessionPlanView(rows, undefined).tempo).toBeUndefined();
  });

  it('passes the pre-resolved title through when present', () => {
    const rows: SessionPlanRows = {
      activeExerciseId: 'bench',
      match: plannedRow(),
      planned: [],
      liftUnits: NO_CARDS,
      title: 'Push A · Hypertrophy',
    };
    expect(buildSessionPlanView(rows, undefined).title).toBe('Push A · Hypertrophy');
  });
});

describe('buildPlannedExerciseList', () => {
  it('orders by orderIndex regardless of input order, and flags the active row', () => {
    const catalog: ExerciseCatalogLookup = {
      getById: (id) => ({ squat: { name: 'Back Squat' }, bench: { name: 'Bench Press' } })[id],
    };
    const list = buildPlannedExerciseList(
      [
        plannedRow({ id: 'pe2', exerciseId: 'bench', orderIndex: 1 }),
        plannedRow({ id: 'pe1', exerciseId: 'squat', orderIndex: 0, targetSets: 4 }),
        plannedRow({ id: 'pe3', exerciseId: 'row', orderIndex: 2 }),
      ],
      'bench',
      catalog,
      NO_CARDS,
    );
    expect(list).toEqual([
      { exerciseId: 'squat', name: 'Back Squat', order: 0, sets: 4, active: false },
      { exerciseId: 'bench', name: 'Bench Press', order: 1, sets: 3, active: true },
      { exerciseId: 'row', name: 'row', order: 2, sets: 3, active: false },
    ]);
  });

  it('falls back to the raw exercise id when the catalog has no entry', () => {
    const list = buildPlannedExerciseList(
      [plannedRow({ exerciseId: 'mystery-lift' })],
      'bench',
      undefined,
      NO_CARDS,
    );
    expect(list[0]?.name).toBe('mystery-lift');
  });

  it('says what each weight counts, and never passes an unread lift as known (VW-1176)', () => {
    const list = buildPlannedExerciseList(
      [
        plannedRow({ exerciseId: 'bar', targetWeightLbs: 80, targetWeightScale: 'bar_total' }),
        plannedRow({ exerciseId: 'bar', orderIndex: 1, targetWeightLbs: 80 }),
        plannedRow({ exerciseId: 'cable', orderIndex: 2, targetWeightLbs: 80 }),
        plannedRow({ exerciseId: 'unread', orderIndex: 3, targetWeightLbs: 80 }),
      ],
      'bar',
      undefined,
      new Map<string, LiftUnits>([
        ['bar', 'shared_bar'],
        ['cable', 'one_unit'],
      ]),
    );

    expect(list.map((row) => row.weightReading)).toEqual([
      { counts: 'total', eachLbs: 40 },
      { counts: 'unclear' },
      undefined,
      { counts: 'unclear' },
    ]);
  });

  it('returns an empty list for an empty template', () => {
    expect(buildPlannedExerciseList([], 'bench', undefined, NO_CARDS)).toEqual([]);
  });
});
