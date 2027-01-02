// The words of the load card for a load, and for a tap that was refused (VW-1143).
//
// MUTATION CONTROL: `spa-load-words.test.mutations.json`.

import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { loadWords, refusalWords, shortLoad, totalWords } from '../../ui/control/load-words.js';

describe('the words for a load', () => {
  it.each([
    ['one', '40 lb', '40 lb', '40 lb'],
    ['each', '40 lb each', '40 lb each', '40 lb each'],
    ['bar', '80 lb total (40 each)', '80 lb total', '80 lb'],
  ] as const)('count what each unit is set to: %s', (units, full, total, short) => {
    expect(loadWords(40, units)).toBe(full);
    expect(totalWords(40, units)).toBe(total);
    expect(shortLoad(40, units)).toBe(short);
  });
});

describe('the words for a refused load', () => {
  const FALLBACK = 'Try again, or ask the coach.';
  const CHANGED = 'The load changed since you looked. Check the number and tap again.';
  const REFUSALS: Record<string, string> = {
    offer_changed: CHANGED,
    load_changed: CHANGED,
    release_pending: 'A unit is still releasing its load.',
    may_be_loaded: 'A cable may be loaded.',
    other_mode: 'A unit is not in Weight Training. Ask the coach.',
    extra_load: 'A unit has chains or eccentric set. Ask the coach.',
    unit_missing: 'A unit this exercise uses is not connected.',
    settings_unknown: 'A unit has not reported its settings. Ask the coach.',
    loads_differ: 'The two units are set to different loads. Ask the coach.',
    out_of_range: 'A unit cannot be set to that.',
    over_tap_ceiling: 'That is too far over the planned load. Ask the coach.',
    over_load_limit: 'That is over your load limit.',
  };

  it.each(Object.entries(REFUSALS))('say why for %s', (error, detail) => {
    expect(refusalWords(error)).toEqual({ title: 'Not changed.', detail });
  });

  it('are the workout buttons’ own for a refusal both can get', () => {
    expect(refusalWords('set_open').detail).toBe('Finish the set first.');
  });

  it('are there for each refusal the load commands write out', () => {
    const code = ['apply-load', 'read-offer']
      .map((name) => readFileSync(new URL(`../../control/${name}.ts`, import.meta.url), 'utf8'))
      .join('');
    const raised = [...code.matchAll(/new Refusal\(\s*'(\w+)'/g)].map(([, error]) => error!);
    expect(raised).toEqual(expect.arrayContaining(Object.keys(REFUSALS)));
    expect(raised.filter((error) => refusalWords(error).detail === FALLBACK)).toEqual([]);
  });

  // After such a refusal the card reads the offer again, and gives the server's own reason.
  it('only say to try again when there is no planned load any more', () => {
    expect(refusalWords('no_weight').detail).toBe(FALLBACK);
  });
});
