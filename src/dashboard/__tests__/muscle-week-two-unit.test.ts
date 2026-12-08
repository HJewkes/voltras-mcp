// VW-1091: a set done on two units at once is stored as two rows sharing a
// group id, and the weekly muscle reads count it once. Synthetic sets only.

import { describe, expect, it } from 'vitest';

import { buildMuscleWeekView, type MuscleWeekRows } from '../read-models/muscle-week.js';
import { buildMusclePlanView } from '../read-models/muscle-plan.js';
import type { StoredSet } from '../../store/types.js';

const NOW = new Date('2026-07-08T12:00:00.000Z');
const STARTED = '2026-07-07T10:00:00.000Z';

const CATALOG = [
  {
    id: 'chest-press',
    name: 'Chest Press',
    muscleGroups: ['chest'],
    secondaryMuscleGroups: ['triceps'],
  },
];
const catalog: MuscleWeekRows['catalog'] = (id) => CATALOG.find((e) => e.id === id);

function row(id: string, overrides: Partial<StoredSet> = {}): StoredSet {
  return {
    id,
    sessionId: 'sess-1',
    startedAt: STARTED,
    endedAt: STARTED,
    partial: false,
    reps: [],
    exerciseId: 'chest-press',
    firmwareRepCount: 8,
    ...overrides,
  };
}

/** The two rows one two-unit set is stored as. */
function pair(groupId: string, right: Partial<StoredSet> = {}): StoredSet[] {
  return [
    row(`${groupId}-left`, { side: 'left', bilateralGroupId: groupId }),
    row(`${groupId}-right`, { side: 'right', bilateralGroupId: groupId, ...right }),
  ];
}

function chestWeek(sets: StoredSet[]) {
  const view = buildMuscleWeekView({ sets, catalog, now: NOW });
  return view.muscles.find((m) => m.muscle === 'chest')!;
}

describe('weekly muscle sets for a set done on two units', () => {
  it('counts two rows sharing a group id as one set in both reads', () => {
    const chest = chestWeek(pair('g1'));

    expect(chest.sets).toBe(1);
    expect(chest.dose.sets).toBe(1);
  });

  it('counts two rows with no group id as two sets', () => {
    const chest = chestWeek([row('a', { side: 'left' }), row('b', { side: 'right' })]);

    expect(chest.sets).toBe(2);
  });

  it('counts a pair once when one of its rows is a warm-up', () => {
    const chest = chestWeek(pair('g1', { setPurpose: 'warmup' }));

    expect(chest.sets).toBe(1);
  });

  it('counts three pairs as three sets', () => {
    const chest = chestWeek([...pair('g1'), ...pair('g2'), ...pair('g3')]);

    expect(chest.sets).toBe(3);
  });

  it('keeps a left set and a right set done one after the other as two sets', () => {
    const chest = chestWeek([
      row('l', { side: 'right', limb: 'left' }),
      row('r', { side: 'right', limb: 'right' }),
    ]);

    expect(chest.sets).toBe(2);
  });

  it('counts a both-hands set on one unit once', () => {
    const chest = chestWeek([row('b', { side: 'right', limb: 'both' })]);

    expect(chest.sets).toBe(1);
    expect(chest.dose.sets).toBe(1);
  });

  it('counts a pair once in the plan page done sets', () => {
    const view = buildMusclePlanView({
      week: { id: 'wk-1', blockId: 'blk-1', orderIndex: 0, isDeload: false, weekIndex: 0 },
      templates: [],
      plannedExercises: [],
      completedSets: [...pair('g1'), row('solo')],
      catalog,
      now: NOW,
    });

    expect(view.muscles.find((m) => m.muscle === 'chest')?.doneSetsThisWeek).toBe(2);
  });
});
