// VW-1005: which slots share one bar. Pure; synthetic slots only.

import { describe, expect, it } from 'vitest';

import { barPartners, findPartnerSet, type PairSlot } from '../slot-pair.js';

const T0 = '2026-01-05T10:00:00.000Z';

function at(offsetMs: number): string {
  return new Date(Date.parse(T0) + offsetMs).toISOString();
}

function slot(slotId: string, extra: Partial<Omit<PairSlot, 'slotId'>> = {}): PairSlot {
  return { slotId, live: {}, ...extra };
}

function stateOf(...slots: PairSlot[]): { slots: Map<string, PairSlot> } {
  return { slots: new Map(slots.map((s) => [s.slotId, s])) };
}

describe('barPartners', () => {
  it('pairs two live sets that started inside the reconciler window', () => {
    const state = stateOf(
      slot('left', { live: { set: { setId: 'set-l', startedAt: T0 } } }),
      slot('right', { live: { set: { setId: 'set-r', startedAt: at(1500) } } }),
    );

    expect(barPartners(state, 'left')).toEqual(['right']);
    expect(barPartners(state, 'right')).toEqual(['left']);
  });

  it('leaves two sets started far apart unpaired', () => {
    const state = stateOf(
      slot('left', { live: { set: { setId: 'set-l', startedAt: T0 } } }),
      slot('right', { live: { set: { setId: 'set-r', startedAt: at(30_000) } } }),
    );

    expect(barPartners(state, 'left')).toEqual([]);
  });

  it('leaves a slot with no set unpaired even when the other is lifting', () => {
    const state = stateOf(
      slot('left'),
      slot('right', { live: { set: { setId: 'set-r', startedAt: T0 } } }),
    );

    expect(barPartners(state, 'left')).toEqual([]);
  });

  it('keeps the pair while a between-sets release is pending, from either side', () => {
    const state = stateOf(
      slot('left', { motorRelease: { partner: { slotId: 'right' } } }),
      slot('right'),
    );

    expect(barPartners(state, 'left')).toEqual(['right']);
    expect(barPartners(state, 'right')).toEqual(['left']);
  });

  it('drops a partner that is no longer bound', () => {
    const state = stateOf(slot('left', { motorRelease: { partner: { slotId: 'right' } } }));

    expect(barPartners(state, 'left')).toEqual([]);
  });

  it('returns nothing for an unknown slot', () => {
    expect(barPartners(stateOf(slot('left')), 'nope')).toEqual([]);
  });
});

describe('findPartnerSet', () => {
  it('names the partner set id', () => {
    const state = stateOf(
      slot('right', { live: { set: { setId: 'set-r', startedAt: at(-2000) } } }),
    );

    expect(findPartnerSet(state, 'left', T0)).toEqual({ slotId: 'right', setId: 'set-r' });
  });
});
