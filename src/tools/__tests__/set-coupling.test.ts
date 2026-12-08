// The coupling a closing set keeps (VW-1097): the card's answer, else rigid for a catalog bar
// lift, else none; and never on a one-unit set.

import { describe, expect, it } from 'vitest';

import { couplingAtClose } from '../set-coupling.js';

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
