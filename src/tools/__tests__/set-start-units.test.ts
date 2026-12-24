// The pure arming plan behind `set.start` (VW-1054): which slots a call arms
// from its own arguments, the card's stated count and the connected units.

import { describe, expect, it } from 'vitest';

import { planArmedSlots, UNITS_NOT_STATED_NOTE } from '../set-start-units.js';

const BOTH = ['left', 'right'];

describe('planArmedSlots', () => {
  it('arms only the card slot for a one-unit exercise', () => {
    const plan = planArmedSlots({}, { units: 1, unitSlot: 'left' }, BOTH);

    expect(plan).toEqual({ armed: ['left'], stated: 1, why: 'setup_card' });
  });

  it('arms both connected units for a two-unit card', () => {
    expect(planArmedSlots({}, { units: 2 }, BOTH).armed).toEqual(BOTH);
  });

  it('keeps the default slot and notes the missing count on a two-unit rig', () => {
    const plan = planArmedSlots({}, undefined, BOTH);

    expect(plan).toEqual({
      armed: ['primary'],
      stated: 'not_stated',
      why: 'not_stated',
      note: UNITS_NOT_STATED_NOTE,
    });
  });

  it('adds no note when only the default slot is connected', () => {
    expect(planArmedSlots({}, undefined, ['primary']).note).toBeUndefined();
  });

  it('arms the one connected unit when a one-unit card names a slot on a one-unit rig', () => {
    expect(planArmedSlots({}, { units: 1, unitSlot: 'right' }, ['primary']).armed).toEqual([
      'primary',
    ]);
  });

  it('refuses when the card slot is not connected on a two-unit rig', () => {
    expect(() => planArmedSlots({}, { units: 1, unitSlot: 'right' }, ['left'])).toThrow(
      /right unit, which is not connected/,
    );
  });

  it('refuses a slot and units 2 together', () => {
    expect(() => planArmedSlots({ slot: 'left', units: 2 }, undefined, BOTH)).toThrow(/not both/);
  });

  it('says nothing more when an explicit slot matches the one-unit card', () => {
    const plan = planArmedSlots({ slot: 'left' }, { units: 1, unitSlot: 'left' }, BOTH);

    expect(plan).toEqual({ armed: ['left'], stated: 1, why: 'explicit_slot' });
  });

  it('notes a two-unit card when an explicit slot arms one side', () => {
    const plan = planArmedSlots({ slot: 'left' }, { units: 2 }, BOTH);

    expect(plan.note).toContain('two units; only left was armed');
  });

  it('arms both units for a catalog bar lift with no stated count', () => {
    const plan = planArmedSlots({}, undefined, BOTH, 'vts-squat');

    expect(plan).toEqual({ armed: BOTH, stated: 'not_stated', why: 'catalog_bar_lift' });
  });

  it('arms neither unit for a catalog bar lift with one unit connected', () => {
    expect(() => planArmedSlots({}, undefined, ['primary'], 'vts-squat')).toThrow(
      /two units on one bar and 1 is connected/,
    );
  });

  it("lets a bar lift's stated one-unit card win over the catalog", () => {
    const plan = planArmedSlots({}, { units: 1, unitSlot: 'left' }, BOTH, 'vts-row');

    expect(plan).toEqual({ armed: ['left'], stated: 1, why: 'setup_card' });
  });
});
