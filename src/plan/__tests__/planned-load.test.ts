// A planned load turned into a unit's setting (VW-1176). A wrong reading can double the load on
// a person, so every unclear case is no load. Every weight here is invented.
//
// MUTATION CONTROL: see the sibling `.mutations.json`.

import { describe, expect, it } from 'vitest';

import { perUnitForBarTarget, UNIT_LADDER } from '../../analytics/bar-target.js';
import { DeviceSetWeightInput } from '../../schemas/device.js';
import type { PlannedWeightScale } from '../../store/types.js';
import type { LiftUnits } from '../lift-units.js';
import { plannedUnitSetting, type PlannedUnitSetting } from '../planned-load.js';

function read(
  targetWeightLbs: number | undefined,
  targetWeightScale: PlannedWeightScale | undefined,
  lift: LiftUnits,
  externalId?: string,
): PlannedUnitSetting {
  return plannedUnitSetting({ targetWeightLbs, targetWeightScale, externalId }, lift, UNIT_LADDER);
}

const noLoad = (reason: string): unknown => ({ kind: 'no_load', reason });
const perUnit = (lbs: number, leftOffLbs = 0): unknown => ({
  kind: 'set',
  perUnitLbs: lbs,
  leftOffLbs,
});

describe('plannedUnitSetting (VW-1176)', () => {
  it('sets each unit to half a bar total', () => {
    expect(read(140, 'bar_total', 'shared_bar')).toEqual({
      kind: 'set',
      perUnitLbs: 70,
      totalLbs: 140,
      leftOffLbs: 0,
    });
  });

  it('rounds an odd total down and says what was left off', () => {
    expect(read(45, 'bar_total', 'shared_bar')).toEqual({
      kind: 'set',
      perUnitLbs: 22,
      totalLbs: 44,
      leftOffLbs: 1,
    });
  });

  it.each(['separate', 'not_stated', 'one_unit'] as const)(
    'sets an each-unit number on %s, rounded down',
    (lift) => {
      expect(read(40, 'each_unit', lift)).toEqual(perUnit(40));
      expect(read(42.75, 'each_unit', lift)).toEqual(perUnit(42, 0.75));
    },
  );

  it('gives no load on a shared bar when nobody said what the number counts', () => {
    expect(read(80, undefined, 'shared_bar')).toEqual(noLoad('scale_unknown'));
    expect(read(80, undefined, 'shared_bar', 'synthetic-import')).toEqual(noLoad('scale_unknown'));
  });

  it('reads an unmarked number on one unit as its setting, imported or not', () => {
    expect(read(30.5, undefined, 'one_unit')).toEqual(perUnit(30, 0.5));
    expect(read(30, undefined, 'one_unit', 'synthetic-import')).toEqual(perUnit(30));
  });

  it('reads an unmarked number written here for separate units as today', () => {
    expect(read(30.5, undefined, 'separate')).toEqual(perUnit(30, 0.5));
    expect(read(30.5, undefined, 'not_stated')).toEqual(perUnit(30, 0.5));
  });

  it('gives no load for an unmarked imported number on separate units', () => {
    expect(read(30, undefined, 'separate', 'synthetic-import')).toEqual(noLoad('scale_unknown'));
    expect(read(30, undefined, 'not_stated', 'synthetic-import')).toEqual(noLoad('scale_unknown'));
  });

  it.each([
    ['bar_total', 'separate'],
    ['bar_total', 'not_stated'],
    ['bar_total', 'one_unit'],
    ['each_unit', 'shared_bar'],
  ] as const)('gives no load for %s on %s, and never converts', (scale, lift) => {
    expect(read(80, scale, lift)).toEqual(noLoad('scale_mismatch'));
  });

  it.each([undefined, 'bar_total', 'each_unit'] as const)(
    'gives no load when the card cannot be read, with scale %s',
    (scale) => {
      expect(read(80, scale, 'unreadable')).toEqual(noLoad('lift_unreadable'));
    },
  );

  it.each([undefined, 'bar_total', 'each_unit'] as const)(
    'gives no load for a free-weight lift, with scale %s',
    (scale) => {
      expect(read(135, scale, 'no_unit')).toEqual(noLoad('not_on_units'));
    },
  );

  it('gives no load when no weight is planned', () => {
    expect(read(undefined, undefined, 'separate')).toEqual(noLoad('no_weight'));
  });

  it('never moves a number into the range a unit can take', () => {
    expect(read(8, 'bar_total', 'shared_bar')).toEqual(noLoad('out_of_range'));
    expect(read(420, 'bar_total', 'shared_bar')).toEqual(noLoad('out_of_range'));
    expect(read(4.9, 'each_unit', 'separate')).toEqual(noLoad('out_of_range'));
    expect(read(201, 'each_unit', 'one_unit')).toEqual(noLoad('out_of_range'));
    expect(read(0, 'each_unit', 'one_unit')).toEqual(noLoad('out_of_range'));
    expect(read(Number.NaN, 'each_unit', 'one_unit')).toEqual(noLoad('out_of_range'));
  });

  it('takes the lightest and the heaviest setting', () => {
    expect(read(10, 'bar_total', 'shared_bar')).toMatchObject({ perUnitLbs: 5 });
    expect(read(400, 'bar_total', 'shared_bar')).toMatchObject({ perUnitLbs: 200 });
  });

  it("agrees with perUnitForBarTarget once that is given the bar's weight on top", () => {
    const rig = { movingMassLbs: 14, method: 'stated' as const };
    for (let total = 10; total <= 400; total += 1) {
      const fromBar = perUnitForBarTarget(total + 14, rig, UNIT_LADDER, UNIT_LADDER.maxLbs);
      const fromPlan = read(total, 'bar_total', 'shared_bar');
      expect(fromPlan).toMatchObject({ perUnitLbs: (fromBar as { weightLbs: number }).weightLbs });
    }
  });
});

describe('UNIT_LADDER', () => {
  it('is the range and the step device.set_weight accepts', () => {
    const takes = (lbs: number): boolean => DeviceSetWeightInput.safeParse({ lbs }).success;
    const { stepLbs, minLbs, maxLbs } = UNIT_LADDER;

    expect([takes(minLbs), takes(maxLbs), takes(minLbs + stepLbs)]).toEqual([true, true, true]);
    expect([takes(minLbs - stepLbs), takes(maxLbs + stepLbs)]).toEqual([false, false]);
    expect(takes(minLbs + stepLbs / 2)).toBe(false);
  });
});
