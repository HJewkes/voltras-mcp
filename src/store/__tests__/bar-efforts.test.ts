// VW-1106: a bar two units share reads as one effort at the total of both settings, and a
// row that is at neither scale for certain is left out. Synthetic rows only.
//
// MUTATION CONTROL: see the sibling `.mutations.json`.

import { describe, expect, it } from 'vitest';

import { asBarEfforts } from '../bar-efforts.js';
import { baselineSideOf, bodySideField } from '../body-side.js';
import { countedReps, rowOrLoggedReps } from '../rep-count.js';
import { pairRows, unitRow } from './fixtures/bar-pairs.js';

const AT = '2026-01-05T10:00:00.000Z';

describe('a shared bar read as efforts (VW-1106)', () => {
  it('reads a rigid pair as one row at the total load and the bar count, with no side', () => {
    const rows = pairRows({ key: 'a', startedAt: AT, coupling: 'rigid' });

    const { sets, loneBarRows } = asBarEfforts(rows, undefined);

    expect(sets).toHaveLength(1);
    expect(sets[0]).toMatchObject({ id: 'a-L', weightLbs: 80, coupling: 'rigid' });
    expect(sets[0]?.side).toBeUndefined();
    expect(countedReps(sets[0]!)).toBe(8);
    expect(rowOrLoggedReps(sets[0]!)).toBe(8);
    expect(loneBarRows).toBe(0);
  });

  it('adds two unequal settings, never doubling one of them', () => {
    const rows = pairRows({ key: 'b', startedAt: AT, loads: [40, 45], coupling: 'rigid' });

    expect(asBarEfforts(rows, undefined).sets[0]?.weightLbs).toBe(85);
  });

  it("keeps the bar's lower count when the units disagree", () => {
    const rows = pairRows({ key: 'c', startedAt: AT, reps: [9, 8], coupling: 'rigid' });

    expect(countedReps(asBarEfforts(rows, undefined).sets[0]!)).toBe(8);
  });

  it('leaves two units on their own handles as two rows at their own loads', () => {
    const rows = pairRows({
      key: 'd',
      startedAt: AT,
      exerciseId: 'synthetic-cable-press',
      coupling: 'independent',
    });

    expect(asBarEfforts(rows, undefined).sets).toEqual(rows);
  });

  it('reads an older pair on a catalog bar lift with no coupling recorded as the bar', () => {
    const rows = pairRows({ key: 'e', startedAt: AT });

    expect(asBarEfforts(rows, undefined).sets.map((set) => set.weightLbs)).toEqual([80]);
  });

  it('believes a card that says the units are independent over the catalog for an older pair', () => {
    const rows = pairRows({ key: 'f', startedAt: AT });

    expect(asBarEfforts(rows, 'independent').sets).toEqual(rows);
  });

  it('leaves an older pair outside the catalog as it was', () => {
    const rows = pairRows({ key: 'g', startedAt: AT, exerciseId: 'synthetic-cable-press' });

    expect(asBarEfforts(rows, undefined).sets).toEqual(rows);
  });

  it('leaves out a bar row with no partner, without doubling it, and counts it', () => {
    const lone = unitRow({ id: 'h', side: 'left', startedAt: AT, weightLbs: 40, reps: 8 });
    const other = unitRow({
      id: 'i',
      side: 'left',
      startedAt: AT,
      weightLbs: 30,
      reps: 8,
      exerciseId: 'synthetic-cable-press',
    });

    const read = asBarEfforts([lone, other], undefined);

    expect(read.sets).toEqual([other]);
    expect(read.loneBarRows).toBe(1);
  });
});

describe('the baseline key of a bar unit (VW-1106)', () => {
  it('has no side for a rigid row, so both units feed one pooled baseline', () => {
    const [left] = pairRows({ key: 'j', startedAt: AT, coupling: 'rigid' });

    expect(baselineSideOf(left)).toBeUndefined();
    expect(bodySideField(left)).toEqual({});
  });

  it('keeps the side for an independent row', () => {
    const [left] = pairRows({ key: 'k', startedAt: AT, coupling: 'independent' });

    expect(bodySideField(left)).toEqual({ side: 'left' });
  });
});
