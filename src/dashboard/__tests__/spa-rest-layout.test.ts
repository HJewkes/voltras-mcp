// Sizes the rest screen draws at (VW-1128), against the approved touch targets.

import { describe, expect, it } from 'vitest';

import { effortLayout, isOneColumnRest, restLayout } from '../spa/live-page/rest-layout.js';

const RAIL_AND_NAV = 332;
const PADDING = 40;
const GAP = 32;

describe('restLayout', () => {
  it.each([
    ['phone', 390, 844, 72, false],
    ['phone on its side', 844, 390, 72, true],
    ['small iPad portrait', 820, 1180, 112, false],
    ['iPad portrait', 1024, 1366, 112, true],
    ['iPad landscape', 1366, 1024, 112, true],
    ['wall', 1920, 1080, 104, true],
  ])('%s has %s x %s px buttons at %s px', (_name, width, height, button, isBeside) => {
    expect(restLayout({ width, height })).toMatchObject({ button, isBeside });
  });

  it('leaves the buttons at least 150 px beside the ring at every tablet width', () => {
    for (let width = 600; width < 1400; width += 10) {
      const { isBeside, ring } = restLayout({ width, height: 1000 });
      if (isBeside) expect(width - RAIL_AND_NAV - PADDING - GAP - ring).toBeGreaterThan(150);
    }
  });
});

describe('effortLayout (VW-499)', () => {
  it.each([
    ['phone', 390, 844, 64, 64],
    ['small iPad portrait', 820, 1180, 120, 104],
    ['iPad portrait', 1024, 1366, 120, 104],
    ['iPad landscape', 1366, 1024, 120, 104],
    ['wall', 1920, 1080, 104, 104],
  ])('%s has %s x %s px answers at %s px and Undo at %s px', (_name, width, height, tile, undo) => {
    expect(effortLayout({ width, height })).toMatchObject({ tile, undo });
  });
});

describe('isOneColumnRest', () => {
  it('keeps two columns on the wall and when the window size is unknown', () => {
    expect([1920, 0, 1366, 390].map((width) => isOneColumnRest({ width, height: 900 }))).toEqual([
      false,
      false,
      true,
      true,
    ]);
  });
});
