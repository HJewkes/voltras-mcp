// A plan row keeps a reason as its code and data; the sentence is made again when it is read.

import { describe, expect, it } from 'vitest';

import { KeptReason } from '../../store/kept-reason.js';
import { LOAD_REASONS, keptReason, loadReason, reasonFromKept } from '../load-reasons.js';

const lifted = { lbs: 50, scale: 'each_unit' } as const;
const EVERY = [
  loadReason('load_last_working_sets', { isLevel: true }),
  loadReason('load_find_it', { wasLifted: true }),
  loadReason('load_up', { lifted, reps: 12 }),
  loadReason('load_up_after_reps', { lifted, reps: 12, againFrom: 8 }),
  loadReason('load_waits_for_soreness', { muscle: 'quads' }),
  loadReason('swap_sharp', { from: 'chest_press', to: 'chest_fly' }),
  loadReason('easy_week', { muscles: ['chest', 'quads'] }),
  loadReason('you_changed'),
];

const throughJson = (reason: (typeof EVERY)[number]) =>
  KeptReason.parse(JSON.parse(JSON.stringify(keptReason(reason))));

describe('a reason kept on a plan row', () => {
  it.each(EVERY)('$code reads back whole', (reason) => {
    expect(reasonFromKept(throughJson(reason))).toEqual(reason);
  });

  it('never keeps the sentence', () => {
    for (const reason of EVERY) expect(throughJson(reason)).not.toHaveProperty('text');
  });

  it('is unknown, never another reason, when the code or its data is not known', () => {
    expect(reasonFromKept({ code: 'from_a_later_version' })).toBeNull();
    expect(reasonFromKept({ code: 'toString' })).toBeNull();
    expect(reasonFromKept({ code: 'load_up' })).toBeNull();
    expect(reasonFromKept({ code: 'load_up', data: { lifted, reps: 12, more: 1 } })).toBeNull();
  });

  it('says what it was made from in every sentence', () => {
    expect(loadReason('load_up', { lifted, reps: 12 }).text).toBe(
      'Most sets at 50 lb on each unit reached 12 reps.',
    );
    expect(Object.keys(LOAD_REASONS).length).toBeGreaterThan(EVERY.length);
  });
});
