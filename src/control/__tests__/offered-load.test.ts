// The rule behind an offered load (VW-1143): what is offered, to which units, and when an offer
// is no longer the same one. Pure facts, made up here.
//
// MUTATION CONTROL: `offered-load.test.mutations.json`.

import { describe, expect, it } from 'vitest';

import {
  targetUnits,
  workOutOffer,
  type LoadOffer,
  type OfferFacts,
  type OfferUnit,
} from '../offered-load.js';

const unit = (slotId: string, changes: Partial<OfferUnit> = {}): OfferUnit => ({
  slotId,
  connected: true,
  deviceId: `synthetic-${slotId}`,
  sessionId: `session-${slotId}`,
  exerciseId: 'lift',
  lastSetId: `set-${slotId}`,
  ...changes,
});

const PAIR = [unit('left'), unit('right')];
const ROW: OfferFacts['row'] = {
  id: 'row',
  exerciseId: 'lift',
  targetWeightLbs: 90,
  targetWeightScale: 'bar_total',
};
const EACH: OfferFacts['row'] = { ...ROW, targetWeightLbs: 40, targetWeightScale: 'each_unit' };
const UNMARKED: OfferFacts['row'] = { id: 'row', exerciseId: 'lift', targetWeightLbs: 140 };

const BAR: OfferFacts = {
  bootId: 'boot',
  row: ROW,
  lift: 'shared_bar',
  stated: undefined,
  cards: [['card', '2026-01-01']],
  units: PAIR,
  returnLimit: { kind: 'none', basisSessionId: 'basis' },
  limitLbs: undefined,
};
const HANDLES: OfferFacts = { ...BAR, lift: 'separate', row: EACH };
const ONE: OfferFacts = {
  ...HANDLES,
  lift: 'one_unit',
  stated: { units: 1, unitSlot: 'right' },
};

const offer = (base: OfferFacts, changes: Partial<OfferFacts> = {}) =>
  workOutOffer({ ...base, ...changes });
const weighing = (row: OfferFacts['row'], targetWeightLbs: number) => ({
  row: { ...row, targetWeightLbs },
});
const none = (reason: string) => ({
  kind: 'none',
  reason,
  message: expect.stringMatching(/ Ask the coach\.$/) as string,
});

describe('the number offered', () => {
  it('is half the total on each unit of a shared bar', () => {
    expect(offer(BAR)).toEqual({
      kind: 'offer',
      id: expect.stringMatching(/^[0-9a-f]{32}$/) as string,
      perUnitLbs: 45,
      totalLbs: 90,
      basis: 'planned',
      slots: ['left', 'right'],
    });
  });

  it('rounds an odd total down, and names the total that is really set', () => {
    expect(offer(BAR, weighing(ROW, 91))).toMatchObject({ perUnitLbs: 45, totalLbs: 90 });
  });

  it('is the planned number on each unit with its own handle, with no total', () => {
    expect(offer(HANDLES)).toMatchObject({ perUnitLbs: 40, slots: ['left', 'right'] });
    expect(offer(HANDLES)).not.toHaveProperty('totalLbs');
  });

  it.each([
    [5, true],
    [4, false],
    [200, true],
    [201, false],
  ])('for %i lb on each unit is offered: %s', (lbs, isOffered) => {
    const expected = isOffered ? { kind: 'offer', perUnitLbs: lbs } : none('out_of_range');
    expect(offer(HANDLES, weighing(EACH, lbs))).toMatchObject(expected);
  });

  it('holds the limit against one unit, not the bar', () => {
    expect(offer(BAR, { limitLbs: 45 })).toMatchObject({ perUnitLbs: 45 });
    expect(offer(BAR, { limitLbs: 44 })).toEqual(none('over_load_limit'));
  });
});

const NO_WEIGHT = { row: { id: 'row', exerciseId: 'lift' } };

describe('a plan whose number cannot be read', () => {
  it.each<[string, Partial<OfferFacts>]>([
    ['lift_unreadable', { lift: 'unreadable' }],
    ['not_on_units', { lift: 'no_unit' }],
  ])('gives no offer: %s', (reason, changes) => {
    expect(offer(BAR, changes)).toEqual(none(reason));
  });

  it('gives no offer when the row has no scale, whatever the card says and on one unit too', () => {
    const noScale = { kind: 'none', reason: 'scale_not_stored' };
    expect(offer(HANDLES, { row: UNMARKED })).toMatchObject(noScale);
    expect(offer(ONE, { row: UNMARKED })).toMatchObject(noScale);
  });
});

describe('a lift of which nobody said how two units are joined', () => {
  const NOT_STATED = { ...HANDLES, lift: 'not_stated' } as const;

  it.each([
    ['one on each side', undefined, ['each_side', 'one_bar']],
    ['one bar, when the lifter has one', true, ['one_bar', 'each_side']],
  ])('is asked about, and nothing is offered. First: %s', (_first, hasBar, options) => {
    for (const row of [EACH, UNMARKED, { ...UNMARKED, externalId: 'synthetic' }]) {
      const ask = { exerciseId: 'lift', options };
      const facts = { row, ...(hasBar === undefined ? {} : { hasBar }) };
      expect(offer(NOT_STATED, facts)).toEqual({ ...none('units_not_stated'), ask });
    }
  });

  it.each([
    ['there is no other', [unit('left')]],
    [
      'the other is not in the workout',
      [unit('left'), unit('right', { connected: false, sessionId: undefined })],
    ],
    [
      'the lifter went on without the other',
      [unit('left'), unit('right', { connected: false, isSetAside: true })],
    ],
  ])('is done on the one unit, with nothing asked, when %s', (_why, units) => {
    expect(offer(NOT_STATED, { units })).toMatchObject({ perUnitLbs: 40, slots: ['left'] });
    expect(targetUnits({ ...NOT_STATED, units })).toEqual({ slots: ['left'] });
  });

  it('is not taken for a lift on one unit when the other only lost its link', () => {
    const units = [unit('left'), unit('right', { connected: false })];
    expect(offer(NOT_STATED, { units })).toEqual(none('unit_missing'));
    expect(targetUnits({ ...NOT_STATED, units })).toEqual({ reason: 'units_not_stated' });
  });
});

describe('a first weight', () => {
  const first = (base: OfferFacts, changes: Partial<OfferFacts> = {}) => {
    const answer = offer(base, { ...NO_WEIGHT, ...changes });
    return answer.kind === 'none' ? answer.first : undefined;
  };
  const limit = (returnLimit: object) =>
    ({ returnLimit: { basisSessionId: 'basis', ...returnLimit } }) as Partial<OfferFacts>;

  it.each<[string, Partial<OfferFacts>]>([
    ['no_weight', NO_WEIGHT],
    ['scale_unknown', { row: UNMARKED }],
    ['scale_mismatch', { row: EACH }],
    ['return_load_unknown', { row: BAR.row, ...limit({ kind: 'unknown' }) }],
  ])('may be picked when the plan has none that fits: %s', (reason, changes) => {
    const range = { slots: ['left', 'right'], minLbs: 5, maxLbs: 200, isApplied: false };
    expect(offer(BAR, changes)).toMatchObject({ kind: 'none', reason, first: range });
  });

  it('has the limits of an offer', () => {
    expect(first(BAR, { limitLbs: 44 })).toMatchObject({ maxLbs: 44 });
    expect(first(BAR, limit({ kind: 'load', loadLbs: 30.5 }))).toMatchObject({ maxLbs: 30 });
    expect(first(BAR, limit({ kind: 'held', upToLbs: 25 }))).toMatchObject({ maxLbs: 25 });
    const unknown = { ...limit({ kind: 'unknown' }), limitLbs: 60 };
    expect(first(BAR, unknown)).toMatchObject({ minLbs: 5, maxLbs: 60 });
  });

  it('may not be picked where no load may be set', () => {
    expect(first(BAR, limit({ kind: 'held' }))).toBeUndefined();
    expect(first(BAR, limit({ kind: 'load', loadLbs: NaN }))).toBeUndefined();
    expect(first(BAR, { limitLbs: 4 })).toBeUndefined();
    expect(first(BAR, { units: [unit('left')] })).toBeUndefined();
  });
});

describe('a return from a break', () => {
  const back = (loadLbs: number): Partial<OfferFacts> => ({
    returnLimit: { kind: 'load', loadLbs, basisSessionId: 'basis' },
  });

  it('offers the lower of the plan and the return load, both for one unit', () => {
    const light = { perUnitLbs: 30, totalLbs: 60, basis: 'return_load' };
    expect(offer(BAR, back(30))).toMatchObject(light);
    expect(offer(BAR, back(45))).toMatchObject({ perUnitLbs: 45, basis: 'planned' });
    expect(offer(BAR, back(60))).toMatchObject({ perUnitLbs: 45, basis: 'planned' });
  });

  it('rounds the return load down, and never raises it to the lightest setting', () => {
    expect(offer(BAR, back(30.9))).toMatchObject({ perUnitLbs: 30 });
    expect(offer(BAR, back(4))).toEqual(none('out_of_range'));
    expect(offer(BAR, back(Number.NaN))).toEqual(none('out_of_range'));
  });

  it('gives no offer when the load is held, and says so', () => {
    expect(offer(BAR, { returnLimit: { kind: 'held', basisSessionId: 'basis' } })).toEqual(
      none('return_held'),
    );
  });
});

describe('the units a load goes to', () => {
  const lost = unit('right', { connected: false });
  const outside = unit('right', { sessionId: undefined });
  it.each<[string, OfferFacts]>([
    ['a shared bar', BAR],
    ['two handles', HANDLES],
  ])('are both or neither on %s', (_lift, facts) => {
    expect(offer(facts, { units: [unit('left'), lost] })).toEqual(none('unit_missing'));
    expect(offer(facts, { units: [unit('left')] })).toEqual(none('unit_missing'));
  });

  it('must both be in the workout', () => {
    expect(offer(BAR, { units: [unit('left'), outside] })).toEqual(none('session_missing'));
  });

  it('are only the one the card names, with two connected', () => {
    expect(offer(ONE)).toMatchObject({ perUnitLbs: 40, slots: ['right'] });
  });

  it('are none when the named unit is missing, or is not in the workout', () => {
    expect(offer(ONE, { units: [unit('left'), lost] })).toEqual(none('unit_missing'));
    expect(offer(ONE, { units: [unit('left')] })).toEqual(none('unit_missing'));
    expect(offer(ONE, { units: [unit('left'), outside] })).toEqual(none('session_missing'));
    expect(offer(ONE, { stated: undefined })).toEqual(none('which_unit_unclear'));
  });

  it('are the default unit when it is the only one connected', () => {
    const primary = unit('primary');
    expect(offer(ONE, { units: [primary] })).toMatchObject({ slots: ['primary'] });
    expect(offer(ONE, { units: [primary, unit('left')] })).toEqual(none('unit_missing'));
  });

  it('are none when no card says how two units are used', () => {
    const facts = { ...BAR, lift: 'not_stated' } as const;
    expect(targetUnits(facts)).toEqual({ reason: 'units_not_stated' });
  });

  it('are none for a lift that cannot be read or is on no unit', () => {
    const lifts = ['unreadable', 'no_unit'] as const;
    for (const lift of lifts) {
      expect(targetUnits({ ...BAR, lift })).toEqual({ reason: 'which_unit_unclear' });
    }
  });
});

describe('the id of an offer', () => {
  const idOf = (changes: Partial<OfferFacts>) => (offer(ONE, changes) as LoadOffer).id;
  const left = (changes: Partial<OfferUnit>) => ({
    units: [unit('left', changes), unit('right')],
  });

  it('is the same while nothing changes', () => {
    expect(idOf(structuredClone(ONE))).toBe(idOf({}));
    expect(idOf({ row: { ...EACH, notes: 'x' } as OfferFacts['row'] })).toBe(idOf({}));
  });

  // Each one leaves the number and the unit as they were, so only the id can tell.
  it.each<[string, Partial<OfferFacts>]>([
    ['the server', { bootId: 'boot-2' }],
    ['the plan row', { row: { ...EACH, id: 'row-2' } }],
    ['the lift on the row', { row: { ...EACH, exerciseId: 'other' } }],
    ['the planned number', { ...weighing(EACH, 40.5) }],
    ['where the row came from', { row: { ...EACH, externalId: 'synthetic' } }],
    ['the setup card', { cards: [['card', '2026-01-02']] }],
    ['a return beginning', { returnLimit: { kind: 'load', loadLbs: 60, basisSessionId: 'basis' } }],
    ['the session a return is judged from', { returnLimit: { kind: 'none', basisSessionId: 'x' } }],
    ['the load limit', { limitLbs: 100 }],
    ['a unit dropping', left({ connected: false })],
    ['another unit in the same place', left({ deviceId: 'synthetic-other' })],
    ['the session', left({ sessionId: 'session-2' })],
    ['the exercise', left({ exerciseId: 'other' })],
    ['a set closing', left({ lastSetId: 'set-2' })],
    ['a set opening', left({ openSetId: 'set-2' })],
    ['a unit leaving the server', { units: [unit('right')] }],
  ])('changes with %s', (_what, changes) => {
    const changed = offer(ONE, changes);
    expect(changed).toMatchObject({ perUnitLbs: 40, slots: ['right'] });
    expect((changed as LoadOffer).id).not.toBe(idOf({}));
  });

  it('changes with the return load, even when the plan is still the lower one', () => {
    const back = (loadLbs: number) =>
      idOf({ returnLimit: { kind: 'load', loadLbs, basisSessionId: 'basis' } });
    expect(back(60)).not.toBe(back(65));
  });
});
