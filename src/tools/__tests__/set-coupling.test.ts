// The coupling a closing set keeps (VW-1097): the card's answer, else rigid for a catalog bar
// lift, else none; and never on a one-unit set.

import { describe, expect, it } from 'vitest';

import { couplingAtClose, mislabelledBarNote } from '../set-coupling.js';

describe('couplingAtClose', () => {
  it('keeps rigid for a catalog bar lift when no card states a coupling', () => {
    expect(couplingAtClose(undefined, 'vts-squat', false)).toBe('rigid');
  });

  it("keeps the card's answer over the catalog default", () => {
    expect(couplingAtClose('independent', 'vts-row', false)).toBe('independent');
  });

  it('keeps a stated coupling on a lift outside the catalog', () => {
    expect(couplingAtClose('rigid', 'synthetic-cable-press', false)).toBe('rigid');
  });

  it('keeps none when nothing is stated and the lift is not a catalog bar lift', () => {
    expect(couplingAtClose(undefined, 'synthetic-cable-press', false)).toBeUndefined();
    expect(couplingAtClose(undefined, undefined, false)).toBeUndefined();
  });

  it('keeps none on a one-unit set, which has no partner', () => {
    expect(couplingAtClose('rigid', 'vts-squat', true)).toBeUndefined();
  });
});

describe('mislabelledBarNote (VW-1106)', () => {
  it('says the stall release does not cover a rigid card on a lift outside the catalog', () => {
    const note = mislabelledBarNote('rigid', 'synthetic-cable-press');

    expect(note).toContain('synthetic-cable-press is not one of the catalog bar lifts');
    expect(note).toContain('stall release does not cover this set');
    expect(note).toContain('vts-bench-press, vts-squat or vts-overhead-press');
  });

  it('says nothing for a catalog bar lift, even one the stall release does not cover', () => {
    expect(mislabelledBarNote('rigid', 'vts-squat')).toBeUndefined();
    expect(mislabelledBarNote('rigid', 'vts-row')).toBeUndefined();
  });

  it('says nothing when the card does not put the units on one bar', () => {
    expect(mislabelledBarNote('independent', 'synthetic-cable-press')).toBeUndefined();
    expect(mislabelledBarNote(undefined, 'synthetic-cable-press')).toBeUndefined();
    expect(mislabelledBarNote('rigid', undefined)).toBeUndefined();
  });
});
