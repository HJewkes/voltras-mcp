// What the pages say of a load last seen before a unit went away (VW-1281).
//
// MUTATION CONTROL: `spa-last-load.test.mutations.json`.

import { describe, expect, it } from 'vitest';

import type { RememberedLoad } from '../../state/load-record.js';
import { lastLoadWords } from '../spa/panels/last-load.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const load = (
  side: RememberedLoad['side'],
  weightLbs: number | null = 40,
  ageMs: number | null = 2 * MINUTE,
): RememberedLoad => ({ side, weightLbs, ageMs });

const words = (...rememberedLoads: RememberedLoad[]) => lastLoadWords({ rememberedLoads }, 'lbs');

describe('a unit that is away', () => {
  it('is named, with its weight and when it was seen', () => {
    expect(words(load('left'))).toBe('Left may be loaded. Last seen: 40 lb, 2 minutes ago.');
    expect(words(load(null))).toBe('May be loaded. Last seen: 40 lb, 2 minutes ago.');
  });

  it('is one line for a pair, with the older sighting', () => {
    expect(words(load('left', 40, HOUR), load('right'))).toBe(
      'May be loaded. Last seen: 40 lb a side, 1 hour ago.',
    );
    expect(words(load('left', 40), load('right', 50))).toBe(
      'May be loaded. Last seen: 40 lb left and 50 lb right, 2 minutes ago.',
    );
  });

  it('gives no weight for a pair when one is not known', () => {
    expect(words(load('left', 40), load('right', null))).toBe(
      'May be loaded. Last seen 2 minutes ago.',
    );
  });

  it('that nothing is known of may still be loaded', () => {
    expect(words(load('right', null, null))).toBe('Right may be loaded.');
  });

  it.each([
    [0, 'just now'],
    [MINUTE, '1 minute ago'],
    [59 * MINUTE, '59 minutes ago'],
    [23 * HOUR, '23 hours ago'],
    [24 * HOUR, '1 day ago'],
    [72 * HOUR, '3 days ago'],
  ])('seen %d ms ago reads "%s"', (ageMs, ago) => {
    expect(words(load('left', 40, ageMs))).toContain(ago);
  });

  it('gets older while the server does not answer', () => {
    const snapshot = { rememberedLoads: [load('left')] };
    expect(lastLoadWords(snapshot, 'lbs', 5 * MINUTE)).toContain('7 minutes ago');
  });
});

it('says that the server is stopping before anything else', () => {
  const snapshot = { isStopping: true, rememberedLoads: [load('left')] };
  expect(lastLoadWords(snapshot, 'lbs')).toBe('Voltras is stopping. The weight may still be on.');
});

it('says nothing with nothing to say', () => {
  expect(words()).toBeNull();
  expect(lastLoadWords(null, 'lbs')).toBeNull();
  expect(lastLoadWords({}, 'lbs')).toBeNull();
});
