import { describe, expect, it } from 'vitest';

import { shortNames, shortWord } from '../short-names.js';

describe('a workout name in a cell', () => {
  it.each([
    [
      ['Whole body 1', 'Whole body 2', 'Whole body 3'],
      ['Full 1', 'Full 2', 'Full 3'],
    ],
    [
      ['Upper A', 'Lower A', 'Upper B', 'Lower B'],
      ['Upper A', 'Lower A', 'Upper B', 'Lower B'],
    ],
    [
      ['Upper body 1', 'Lower body', 'Upper body 2'],
      ['Upper 1', 'Lower', 'Upper 2'],
    ],
    [
      ['Push', 'Legs', 'Pull'],
      ['Push', 'Legs', 'Pull'],
    ],
  ])('keeps the letter or number of %j', (names, short) => {
    expect(shortNames(names)).toEqual(short);
  });

  it('numbers two that would read the same', () => {
    expect(shortNames(['Triceps and chest', 'Quads', 'Biceps and lats'])).toEqual([
      'Arms 1',
      'Quads',
      'Arms 2',
    ]);
  });

  it('counts the days where a name has no short word, and cuts none off', () => {
    expect(shortNames(['Powerlifting', 'Conditioning'])).toEqual(['Day 1', 'Day 2']);
  });

  it('leaves the goal off, and the number where the weekday tells them apart', () => {
    expect(shortNames(['Whole body 1 · Hypertrophy'])).toEqual(['Full 1']);
    expect(shortWord('Whole body 1')).toBe('Full');
    expect(shortWord('Upper A')).toBe('Upper');
  });
});
