// What the load card shows and may send, read from one snapshot (VW-1143).
//
// MUTATION CONTROL: `spa-load-view.test.mutations.json`.

import { describe, expect, it } from 'vitest';

import type { Snapshot } from '../spa/adapter.js';
import { readLoadView, retryLoad } from '../../ui/control/load-view.js';
import {
  FRESHNESS,
  MID_SET,
  NO_OFFER,
  OFFER,
  rest,
  SHARED,
  unit,
  view,
} from '../../ui/control/__tests__/load-card-fixture.js';

describe('what the card shows and may send', () => {
  it('names one unit, its planned load, and a step each way', () => {
    expect(view()).toEqual({
      ...SHARED,
      plannedLbs: 40,
      nowLbs: 35,
      noOffer: null,
      apply: { ...SHARED, kind: 'apply', toLbs: 40, offerId: 'offer-1' },
      lighter: { ...SHARED, kind: 'step', toLbs: 30, deltaLbs: -5, shownLbs: 35 },
      heavier: { ...SHARED, kind: 'step', toLbs: 40, deltaLbs: 5, shownLbs: 35 },
      ask: null,
      first: null,
    });
  });

  it.each([
    ['below level load', { control: 'workout' }],
    ['with no workout open', { session: null }],
    ['during a set', { sets: MID_SET.sets }],
  ] as const)('is not there %s', (_name, over) => {
    expect(readLoadView(rest(over as Partial<Snapshot>))).toBeNull();
  });

  it('reads only the units the load goes to', () => {
    const offeredLoad = { ...OFFER, slots: ['left'] };
    const devices = [unit('left', 35), unit('right', 90)];
    expect(view({ offeredLoad, devices })).toMatchObject({ units: 'one', nowLbs: 35 });
  });

  it('steps only the unit the lift uses, and still does once the two differ', () => {
    const none = { kind: 'none', reason: 'no_weight', message: 'm' } as const;
    const offeredLoad = { ...none, slots: ['left'] };
    const at = (lbs: number) =>
      view({ offeredLoad, devices: [unit('left', lbs), unit('right', 35)] });
    for (const lbs of [35, 30]) {
      expect(at(lbs)).toMatchObject({ units: 'one', nowLbs: lbs, heavier: null });
      expect(at(lbs).lighter).toMatchObject({ slots: ['left'], toLbs: lbs - 5 });
    }
  });

  it('has no number and no step while the server cannot tell which units', () => {
    const offeredLoad = { kind: 'none', reason: 'units_not_stated', message: 'm' } as const;
    expect(view({ offeredLoad })).toMatchObject({ slots: [], nowLbs: null, lighter: null });
  });

  it('is not there before the first snapshot', () => {
    expect(readLoadView(null)).toBeNull();
  });

  it('calls two handles that are not on one bar "each"', () => {
    expect(view({ unitCoupling: 'independent' }).units).toBe('each');
  });

  it.each([
    ['two units differ', [unit('left', 35), unit('right', 40)]],
    ['one unit has not said', [unit('left', 35), unit('right')]],
  ])('gives no load now and no step when %s', (_name, devices) => {
    expect(view({ devices })).toMatchObject({ nowLbs: null, lighter: null, heavier: null });
  });

  it('goes up to 10 lb over the plan on each unit, and no further', () => {
    const at = (lbs: number) => view({ devices: [unit('left', lbs), unit('right', lbs)] });
    expect(at(45).heavier).toMatchObject({ toLbs: 50 });
    expect(at(46).heavier).toBeNull();
  });

  it('goes down to 5 lb', () => {
    const at = (lbs: number) => view({ devices: [unit('left', lbs), unit('right', lbs)] });
    expect(at(10).lighter).toMatchObject({ toLbs: 5 });
    expect(at(9).lighter).toBeNull();
  });

  it('only goes lighter with no planned load, and says why', () => {
    expect(view(NO_OFFER)).toMatchObject({
      plannedLbs: null,
      noOffer: 'Ask the coach.',
      apply: null,
      heavier: null,
      lighter: { toLbs: 30 },
    });
  });
});

const apply = view().apply!;
const heavier = view().heavier!;
const lighter = view().lighter!;

describe('a lift whose unit is not connected', () => {
  // What the server says then: a reason, and no units.
  const offeredLoad = { kind: 'none', reason: 'unit_missing', message: 'm' } as const;

  it.each([
    ['one of two handles', [unit('left', 35), unit('right', 35, false)]],
    ['the one unit it uses, with another connected', [unit('left', 35, false), unit('right', 90)]],
  ])('has no number and no button without %s', (_name, devices) => {
    const now = view({ unitCoupling: 'independent', devices, offeredLoad });
    expect(now).toMatchObject({ slots: [], nowLbs: null, lighter: null, heavier: null });
    expect(retryLoad(lighter, now)).toBeNull();
  });
});

describe('a bar with one unit gone', () => {
  const left = [unit('left', 35), unit('right', 35, false)];

  it.each([
    ['there is no planned load', { devices: left, ...NO_OFFER }],
    ['there is one', { devices: left }],
  ])('has no number for the bar and no button when %s', (_name, over) => {
    const none = { units: 'bar', nowLbs: null, apply: null, lighter: null, heavier: null };
    expect(view(over)).toMatchObject(none);
  });
});

describe('the button on "Not confirmed"', () => {
  it('sends the same step again, or the planned load once the units differ', () => {
    const devices = [unit('left', 35), unit('right', 40)];
    expect(retryLoad(heavier, view())).toEqual(heavier);
    expect(retryLoad(heavier, view({ devices }))).toMatchObject({ kind: 'apply', toLbs: 40 });
  });

  it('is gone when the units differ and nothing is planned', () => {
    const devices = [unit('left', 35), unit('right', 40)];
    expect(retryLoad(heavier, view({ ...NO_OFFER, devices }))).toBeNull();
    expect(retryLoad(apply, view(NO_OFFER))).toBeNull();
  });

  describe.each([
    ['the lift changed', { exercise: 'cable-fly' }],
    ['another session started', { sessionId: 'sess-2' }],
  ])('once %s', (_name, changed) => {
    // The same weights and planned load, so only the lift tells the two apart.
    const freshness = { ...FRESHNESS, ...changed };

    it('is the load planned now, and never the old step', () => {
      const offeredLoad = { ...OFFER, id: 'offer-2', slots: [...OFFER.slots] };
      const now = view({ freshness, offeredLoad });
      expect(now.heavier).toMatchObject({ toLbs: heavier.toLbs });
      expect(retryLoad(heavier, now)).toMatchObject({ kind: 'apply', offerId: 'offer-2' });
    });

    it('is gone when nothing is planned', () => {
      expect(retryLoad(heavier, view({ freshness, ...NO_OFFER }))).toBeNull();
    });
  });

  it('applies the offer on screen, not the one that was tried', () => {
    const offeredLoad = { ...OFFER, id: 'offer-2', perUnitLbs: 30, slots: [...OFFER.slots] };
    const now = view({ offeredLoad });
    // The old offer and a step down both come to 30.
    expect(now.lighter).toMatchObject({ toLbs: 30 });
    const tried = { ...apply, toLbs: 30 };
    expect(retryLoad(tried, now)).toMatchObject({ kind: 'apply', offerId: 'offer-2' });
  });

  it('steps the units on screen now', () => {
    const now = view({ offeredLoad: { ...OFFER, slots: ['left'] } });
    expect(retryLoad(heavier, now)).toMatchObject({ kind: 'step', slots: ['left'] });
  });

  const planned = (perUnitLbs: number) => ({
    offeredLoad: { ...OFFER, id: 'offer-2', perUnitLbs, slots: [...OFFER.slots] },
  });
  const both = (lbs: number) => [unit('left', lbs), unit('right', lbs)];

  it('is not a step the plan no longer allows', () => {
    expect(retryLoad(heavier, view(planned(25)))).toMatchObject({ kind: 'apply', toLbs: 25 });
    expect(retryLoad(heavier, view(NO_OFFER))).toBeNull();
    expect(retryLoad(lighter, view(NO_OFFER))).toEqual(lighter);
  });

  it('is not a step that landed after all', () => {
    expect(retryLoad(heavier, view({ devices: both(40) }))).toMatchObject({ kind: 'apply' });
    expect(retryLoad(lighter, view({ devices: both(30), ...NO_OFFER }))).toBeNull();
  });

  it('is always one of the buttons on the card, or none', () => {
    const slots = [['left'], ['left', 'right'], undefined];
    const loads: (number | undefined)[] = [undefined, 5, 30, 35, 40, 50];
    const devices = loads.flatMap((l) =>
      [true, false].map((isIn) => [unit('left', l), unit('right', 35, isIn)]),
    );
    const offers: Snapshot['offeredLoad'][] = slots.flatMap((named) => [
      { kind: 'none', reason: 'r', message: 'm', ...(named ? { slots: named } : {}) },
      ...[25, 40].map((lbs) => ({ ...OFFER, perUnitLbs: lbs, slots: named ?? ['left'] })),
    ]);
    const seen = new Set<string>();
    for (const unitCoupling of ['rigid', 'independent'] as const) {
      for (const offeredLoad of offers) {
        for (const units of devices) {
          const now = view({ unitCoupling, offeredLoad, devices: units });
          for (const tried of [apply, heavier, lighter]) {
            const retry = retryLoad(tried, now);
            expect([null, now.apply, now.lighter, now.heavier]).toContain(retry);
            seen.add(retry === null ? 'none' : retry.kind);
          }
        }
      }
    }
    expect([...seen].sort()).toEqual(['apply', 'none', 'step']);
  });
});
