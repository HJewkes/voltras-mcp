// The load on a bar two units pull (VW-1107). Every rig, mass and load here is invented.
//
// MUTATION CONTROL. An unweighed rig read as 0 fails "never gives a number for a rig nobody
// weighed"; friction added into the load fails "reports friction beside the load"; a stated
// figure marked measured fails "marks a stated weight as stated"; the range drawn at any
// uncertainty fails "gives one number at an uncertainty of 2 lb or less".

import { describe, expect, it } from 'vitest';

import { estimatedBarLoad, type BarLoadSet } from '../bar-load.js';
import { LOCAL_USER_ID, type StoredRig } from '../../store/types.js';

const AT = '2026-03-02T12:00:00.000Z';

const BAR_SET: BarLoadSet = { coupling: 'rigid', rigId: 'synthetic-rig', weightLbs: 40 };

function rig(overrides: Partial<StoredRig> = {}): StoredRig {
  return {
    id: 'synthetic-rig',
    userId: LOCAL_USER_ID,
    name: 'synthetic bar',
    movingMassLbs: 14,
    uncertaintyLbs: 2,
    method: 'bar_lift_test',
    measuredAt: AT,
    createdAt: AT,
    ...overrides,
  };
}

describe('estimatedBarLoad', () => {
  it('adds both cables and the measured rig, rounded to 1 lb', () => {
    const estimate = estimatedBarLoad(BAR_SET, rig({ movingMassLbs: 13.6 }));

    expect(estimate).toMatchObject({
      kind: 'estimate',
      cableLbs: 80,
      rigMassLbs: 13.6,
      barLbs: 94,
      measured: true,
    });
  });

  it('never gives a number for a rig nobody weighed', () => {
    const unweighed: StoredRig = {
      id: 'synthetic-rig',
      userId: LOCAL_USER_ID,
      name: 'x',
      createdAt: AT,
    };

    const estimate = estimatedBarLoad(BAR_SET, unweighed);

    expect(estimate).toEqual({ kind: 'unknown', reason: 'rig_not_weighed' });
  });

  it('never gives a number for a set that names no rig, whatever rig is passed', () => {
    const { rigId: _none, ...noRig } = BAR_SET;

    expect(estimatedBarLoad(noRig, rig())).toEqual({ kind: 'unknown', reason: 'no_rig' });
  });

  it("never reads another rig's weight onto a set", () => {
    expect(estimatedBarLoad(BAR_SET, rig({ id: 'synthetic-other-rig' }))).toEqual({
      kind: 'unknown',
      reason: 'rig_not_found',
    });
    expect(estimatedBarLoad(BAR_SET, undefined)).toEqual({
      kind: 'unknown',
      reason: 'rig_not_found',
    });
  });

  it('gives no number for a bar set with no unit setting', () => {
    const { weightLbs: _none, ...noLoad } = BAR_SET;

    expect(estimatedBarLoad(noLoad, rig())).toEqual({ kind: 'unknown', reason: 'no_cable_load' });
  });

  it('makes no estimate for a set that is not on a bar', () => {
    expect(estimatedBarLoad({ ...BAR_SET, coupling: 'independent' }, rig())).toEqual({
      kind: 'not_a_bar',
    });
    const { coupling: _none, ...notRecorded } = BAR_SET;
    expect(estimatedBarLoad(notRecorded, rig())).toEqual({ kind: 'not_a_bar' });
  });

  it('marks a stated weight as stated, not measured', () => {
    const stated = estimatedBarLoad(BAR_SET, rig({ method: 'stated' }));
    const maker = estimatedBarLoad(BAR_SET, rig({ method: 'maker' }));

    expect(stated).toMatchObject({
      kind: 'estimate',
      barLbs: 94,
      measured: false,
      method: 'stated',
    });
    expect(maker).toMatchObject({ kind: 'estimate', measured: false, method: 'maker' });
  });

  it('gives a range when the uncertainty is above 2 lb', () => {
    const estimate = estimatedBarLoad(BAR_SET, rig({ uncertaintyLbs: 2.5 }));

    expect(estimate).toMatchObject({ barLbs: 94, range: { lowLbs: 92, highLbs: 97 } });
  });

  it('gives one number at an uncertainty of 2 lb or less', () => {
    expect(estimatedBarLoad(BAR_SET, rig({ uncertaintyLbs: 2 }))).not.toHaveProperty('range');
  });

  it('reports friction beside the load and never adds it in', () => {
    const estimate = estimatedBarLoad(BAR_SET, rig({ frictionLbs: 3 }));

    expect(estimate).toMatchObject({ barLbs: 94, frictionLbs: 3 });
  });

  it('subtracts a counterweighted carriage', () => {
    expect(estimatedBarLoad(BAR_SET, rig({ movingMassLbs: -3 }))).toMatchObject({
      barLbs: 77,
      rigMassLbs: -3,
    });
  });
});
