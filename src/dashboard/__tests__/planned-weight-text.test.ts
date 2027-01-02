// A planned weight as the planner prints it (VW-1176). A number nobody said the meaning of must
// never look like one that is known. Every row here is invented.
//
// MUTATION CONTROL: see the sibling `.mutations.json`.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { LiftUnits } from '../../plan/lift-units.js';
import { readPlannedWeight } from '../../plan/planned-weight-view.js';
import { openTestStore, type SessionStore } from '../../store/__tests__/open-test-store.js';
import type { StoredPlannedExercise } from '../../store/types.js';
import { fetchPlanTree } from '../plan-api.js';
import type { PlanExerciseView } from '../read-models/plan-tree.js';
import { plannedWeightText, prescriptionLine } from '../spa/planner/planner-model.js';
import { parseTargetFields } from '../spa/planner/target-fields.js';

const BAR = 'vts-squat';

describe('readPlannedWeight (VW-1176)', () => {
  const read = (lift: LiftUnits, row: Partial<StoredPlannedExercise> = {}): unknown =>
    readPlannedWeight({ targetWeightLbs: 80, targetLoadBasis: undefined, ...row }, lift);

  it.each<[LiftUnits, string]>([
    ['shared_bar', 'unclear'],
    ['separate', 'unclear'],
    ['unreadable', 'unclear'],
    ['not_stated', 'plain'],
    ['one_unit', 'plain'],
    ['no_unit', 'plain'],
  ])('reads an unmarked number on %s as %s', (lift, counts) => {
    expect(read(lift)).toEqual({ counts });
  });

  it('reads an unmarked imported number as unclear until a card says one unit', () => {
    const imported = { externalId: 'synthetic' };

    expect(read('not_stated', imported)).toEqual({ counts: 'unclear' });
    expect(read('one_unit', imported)).toEqual({ counts: 'plain' });
  });

  it('gives the setting of each unit only where the total can be set', () => {
    const total = { targetWeightScale: 'bar_total' as const };

    expect(read('shared_bar', total)).toEqual({ counts: 'total', eachLbs: 40 });
    expect(read('separate', total)).toEqual({ counts: 'total' });
    expect(read('shared_bar', { ...total, targetWeightLbs: 8 })).toEqual({ counts: 'total' });
  });

  it("names one unit's number only on a shared bar, where it could be taken for the total", () => {
    const each = { targetWeightScale: 'each_unit' as const };

    expect(read('shared_bar', each)).toEqual({ counts: 'each' });
    expect(read('separate', each)).toEqual({ counts: 'plain' });
  });
});

describe('plannedWeightText (VW-1176)', () => {
  it.each([
    [80, { counts: 'total', eachLbs: 40 }, 'lbs', '80 lb total (40 each)'],
    [45, { counts: 'total', eachLbs: 22 }, 'lbs', '45 lb total (22 each)'],
    [80, { counts: 'total', eachLbs: 40 }, 'kg', '36 kg total (18 each)'],
    [80, { counts: 'total' }, 'lbs', '80 lb total'],
    [80, { counts: 'unclear' }, 'lbs', '80 lb, each or total?'],
    [80, { counts: 'unclear' }, 'kg', '36 kg, each or total?'],
    [40, { counts: 'each' }, 'lbs', '40 lb each'],
    [40, undefined, 'lbs', '40 lb'],
  ] as const)('prints %s with %o in %s as "%s"', (lbs, reading, unit, text) => {
    expect(plannedWeightText(lbs, reading, unit)).toBe(text);
  });
});

describe('the plan tree and its row (VW-1176)', () => {
  let store: SessionStore;

  beforeEach(async () => {
    store = openTestStore();
    await store.putTrainingProgram({ id: 'p', name: 'p', createdAt: '2026-01-01T00:00:00.000Z' });
    const block = { id: 'b', programId: 'p', orderIndex: 0, name: 'b', weeksCount: 1 };
    await store.putTrainingBlock(block);
    await store.putTrainingWeek({ id: 'w', blockId: 'b', orderIndex: 0, isDeload: false });
    await store.putWorkoutTemplate({ id: 't', weekId: 'w', name: 't', orderIndex: 0 });
  });

  afterEach(() => store.close());

  async function view(row: Partial<StoredPlannedExercise>, src = store): Promise<PlanExerciseView> {
    const base = { id: 'r', workoutTemplateId: 't', exerciseId: BAR, orderIndex: 0, targetSets: 3 };
    await store.putPlannedExercise({ ...base, ...row });
    const units = { store: src, exercises: { getById: () => undefined } };
    const tree = await fetchPlanTree(store, units, () => undefined);
    return tree.program!.blocks[0]!.weeks[0]!.templates[0]!.exercises[0]!;
  }

  it('prints a marked bar row with both numbers', async () => {
    const row = await view({ targetWeightLbs: 80, targetWeightScale: 'bar_total' });

    expect(prescriptionLine(row)).toBe('3 sets · @ 80 lb total (40 each)');
    expect(row.sharedBar).toBe(true);
  });

  it('asks about an unmarked bar row', async () => {
    expect(prescriptionLine(await view({ targetWeightLbs: 80 }))).toBe(
      '3 sets · @ 80 lb, each or total?',
    );
  });

  it('prints a cable row as before and does not ask for a total', async () => {
    const row = await view({ exerciseId: 'cable-row', targetWeightLbs: 80 });

    expect(prescriptionLine(row)).toBe('3 sets · @ 80 lb');
    expect(row).not.toHaveProperty('sharedBar');
  });

  it('asks when the setup card cannot be read', async () => {
    const failing = { listExerciseSetups: () => Promise.reject(new Error('synthetic failure')) };

    const row = await view({ targetWeightLbs: 80 }, failing as unknown as SessionStore);

    expect(prescriptionLine(row)).toContain('each or total?');
  });
});

describe('the weight box on a shared bar (VW-1176)', () => {
  it.each([
    [true, '-1', 'Total, both cables (lb) must be between 0 and 2000.'],
    [true, 'abc', 'Total, both cables (lb) must be a number.'],
    [false, 'abc', 'Weight (lb) must be a number.'],
  ])('names the number it wants (shared bar %s, typed %s)', (sharedBar, weight, message) => {
    const form = { sets: '', repsLow: '', repsHigh: '', weight };

    expect(parseTargetFields(form, {}, sharedBar)).toEqual({ ok: false, message });
  });
});
