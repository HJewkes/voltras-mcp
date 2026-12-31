// The words of the banner for a unit that is away and may hold a load (VW-1281).
//
// MUTATION CONTROL: `spa-load-banner.test.mutations.json`.

import { describe, expect, it } from 'vitest';

import type { RememberedLoad } from '../../state/load-record.js';
import { loadBannerWords } from '../spa/panels/load-banner.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const CHECK = 'Check the unit, then reconnect.';

const load = (
  side: RememberedLoad['side'],
  weightLbs: number | null = 40,
  ageMs: number | null = 2 * MINUTE,
): RememberedLoad => ({ side, weightLbs, ageMs });

const words = (...rememberedLoads: RememberedLoad[]) => loadBannerWords({ rememberedLoads }, 'lbs');

describe('a unit that is away', () => {
  it.each([
    ['both units', [load('left'), load('right')], 'May still be loaded: 40 lb each'],
    ['one side', [load('left')], 'Left may still be loaded: 40 lb'],
    ['no known side', [load(null)], 'A unit may still be loaded: 40 lb'],
    [
      'different weights',
      [load('left', 40), load('right', 50)],
      'May still be loaded: 40 lb left, 50 lb right',
    ],
    [
      'one weight missing',
      [load('left', 40), load('right', null)],
      'The units may still be loaded',
    ],
    ['one side, no weight', [load('right', null)], 'Right may still be loaded'],
  ])('is said for %s', (_, loads, title) => {
    expect(words(...loads)).toEqual({ title, detail: `Last seen 2 minutes ago. ${CHECK}` });
  });

  it('is said without a time when the record cannot be read', () => {
    expect(words(load('left', null, null), load('right', null, null))).toEqual({
      title: 'The units may still be loaded',
      detail: CHECK,
    });
  });

  it('gives the older sighting of two', () => {
    expect(words(load('left', 40, HOUR), load('right'))?.detail).toContain('1 hour ago');
  });

  it.each([
    [0, 'just now'],
    [MINUTE, '1 minute ago'],
    [59 * MINUTE, '59 minutes ago'],
    [23 * HOUR, '23 hours ago'],
    [24 * HOUR, '1 day ago'],
    [72 * HOUR, '3 days ago'],
  ])('seen %d ms ago reads "%s"', (ageMs, ago) => {
    expect(words(load('left', 40, ageMs))?.detail).toBe(`Last seen ${ago}. ${CHECK}`);
  });

  it('gets older while the server does not answer', () => {
    const snapshot = { rememberedLoads: [load('left')] };
    expect(loadBannerWords(snapshot, 'lbs', 5 * MINUTE)?.detail).toContain('7 minutes ago');
  });
});

it('says that the server is stopping before anything else', () => {
  expect(loadBannerWords({ isStopping: true, rememberedLoads: [load('left')] }, 'lbs')).toEqual({
    title: 'Voltras is stopping. The weight may still be on.',
    detail: null,
  });
});

it('says so when an older server does not say whether a load stays on', () => {
  expect(loadBannerWords({ isStopping: true }, 'lbs')?.title).toContain('may still be on');
});

it('says nothing of a stop that leaves no load on', () => {
  expect(loadBannerWords({ isStopping: true, mayLeaveLoadOn: false }, 'lbs')).toBeNull();
});

it('says nothing with nothing to say', () => {
  expect(words()).toBeNull();
  expect(loadBannerWords(null, 'lbs')).toBeNull();
  expect(loadBannerWords({}, 'lbs')).toBeNull();
});
