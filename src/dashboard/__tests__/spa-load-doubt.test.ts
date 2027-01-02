// Which lifts a load nobody could confirm is about (VW-1143): the warning stays away only from a
// lift that is known to use none of its units.
//
// MUTATION CONTROL: `spa-load-doubt.test.mutations.json`.

import { describe, expect, it } from 'vitest';

import type { Snapshot } from '../spa/adapter.js';
import {
  NO_OFFER,
  OFFER,
  rest,
  SHARED,
  unit,
} from '../../ui/control/__tests__/load-card-fixture.js';
import { doubtForLift, type LoadDoubt } from '../../ui/control/load-doubt.js';

const onSlots = (...slots: string[]): LoadDoubt => ({
  ...SHARED,
  slots,
  kind: 'apply',
  offerId: 'offer-1',
  toLbs: 40,
  doubted: slots.map((slot) => ({ slot })),
});
const LEFT = onSlots('left');
const using = (...slots: string[]): Snapshot => rest({ offeredLoad: { ...OFFER, slots } });
const NOT_NAMED = { kind: 'none', reason: 'units_not_stated', message: 'Ask.' } as const;

describe('a doubt about the load of one unit', () => {
  it('is there for a lift that uses the unit, alone or with another', () => {
    expect(doubtForLift(LEFT, using('left'))).toBe(LEFT);
    expect(doubtForLift(LEFT, using('left', 'right'))).toBe(LEFT);
    expect(doubtForLift(LEFT, rest(NO_OFFER))).toBe(LEFT);
  });

  it('is not there for a lift that uses the other unit only', () => {
    expect(doubtForLift(LEFT, using('right'))).toBeNull();
  });

  it.each([
    ['the server cannot name the units', rest({ offeredLoad: NOT_NAMED })],
    ['the snapshot says nothing of a load', rest({ offeredLoad: undefined })],
    ['there is no snapshot', null],
  ])('is there when %s', (_name, snapshot) => {
    expect(doubtForLift(LEFT, snapshot)).toBe(LEFT);
  });

  it('is there while a set runs on the unit, whatever the setup card says', () => {
    const active = { setId: 'set-1', reps: [], repCount: 0 };
    const inSet = (slotId: string): Snapshot => ({
      ...using('right'),
      devices: ['left', 'right'].map((slot) => ({
        ...unit(slot, 35),
        sets: { active: slot === slotId ? active : null, completed: [] },
      })),
    });
    expect(doubtForLift(LEFT, inSet('left'))).toBe(LEFT);
    expect(doubtForLift(LEFT, inSet('right'))).toBeNull();
  });
});

it('is there for a lift on either unit when both are in doubt', () => {
  const both = onSlots('left', 'right');
  expect(doubtForLift(both, using('right'))).toBe(both);
});

it('is nothing when no load is in doubt', () => {
  expect(doubtForLift(null, using('left'))).toBeNull();
});
