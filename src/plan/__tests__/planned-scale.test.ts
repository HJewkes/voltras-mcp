// What a planned weight counts, stamped on a write (VW-1176). Every row here is invented.
//
// MUTATION CONTROL: `planned-load.test.mutations.json`.

import { describe, expect, it } from 'vitest';

import { UNIT_LADDER } from '../../analytics/bar-target.js';
import type { LiftUnits } from '../lift-units.js';
import { plannedUnitSetting } from '../planned-load.js';
import { stampWeightScale } from '../planned-scale.js';

const bar = { exerciseId: 'vts-squat', targetWeightLbs: 80 };
const cable = { exerciseId: 'cable-row', targetWeightLbs: 80 };

describe('stampWeightScale (VW-1176)', () => {
  it.each([
    ['shared_bar', 'bar_total'],
    ['separate', 'each_unit'],
    ['not_stated', undefined],
    ['one_unit', 'each_unit'],
    ['no_unit', undefined],
    ['unreadable', undefined],
  ] as const)('stamps a new weight on %s as %s', (lift, scale) => {
    const changed = stampWeightScale(bar, { ...bar, targetWeightLbs: 70 }, lift);

    expect(stampWeightScale(bar, undefined, lift).targetWeightScale).toBe(scale);
    expect(changed.targetWeightScale).toBe(scale);
  });

  it.each([
    ['bar_total', 'separate', 'each_unit'],
    ['each_unit', 'shared_bar', 'bar_total'],
    ['bar_total', 'not_stated', undefined],
    ['each_unit', 'unreadable', undefined],
  ] as const)('never lets a new number inherit %s on %s', (old, lift, scale) => {
    const previous = { ...bar, targetWeightLbs: 70, targetWeightScale: old };

    expect(stampWeightScale(bar, previous, lift).targetWeightScale).toBe(scale);
  });

  it('leaves an unknown weight unknown when it is sent again unchanged', () => {
    expect(stampWeightScale({ ...bar }, bar, 'shared_bar')).not.toHaveProperty('targetWeightScale');
  });

  it('keeps a known scale when the weight is unchanged, whatever the card says now', () => {
    const total = { ...bar, targetWeightScale: 'bar_total' as const };
    const lifts: LiftUnits[] = ['shared_bar', 'separate', 'one_unit', 'unreadable'];

    const kept = lifts.map((lift) => stampWeightScale(bar, total, lift).targetWeightScale);

    expect(kept).toEqual(['bar_total', 'bar_total', 'bar_total', 'bar_total']);
  });

  it('forgets the scale when the lift changes and the weight does not', () => {
    const each = { ...cable, targetWeightScale: 'each_unit' as const };
    const total = { ...bar, targetWeightScale: 'bar_total' as const };
    const otherBar = { ...bar, exerciseId: 'vts-row' };

    expect(stampWeightScale(bar, each, 'shared_bar').targetWeightScale).toBeUndefined();
    expect(stampWeightScale(otherBar, total, 'shared_bar').targetWeightScale).toBeUndefined();
  });

  it('never lets a total carried off the bar read as each unit', () => {
    const total = { ...bar, targetWeightScale: 'bar_total' as const };

    const moved = stampWeightScale(cable, total, 'not_stated');

    expect(plannedUnitSetting(moved, 'not_stated', UNIT_LADDER).kind).toBe('no_load');
  });

  it('clears the scale with the weight', () => {
    const cleared = { exerciseId: 'vts-squat', targetWeightScale: 'bar_total' as const };

    expect(stampWeightScale(cleared, bar, 'shared_bar')).toEqual({ exerciseId: 'vts-squat' });
  });
});
