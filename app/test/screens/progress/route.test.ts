import {
  backFrom,
  pageOf,
  partOf,
  pathOf,
  PARTS,
  type Page,
} from '../../../screens/progress/route';

const PAGES: readonly Page[] = [
  { kind: 'home' },
  ...PARTS.map((part) => ({ kind: 'part', part }) as const),
  { kind: 'lift', exerciseId: 'chest press/wide' },
  { kind: 'workout', sessionId: 's-2027-01-04' },
];

test.each(PAGES)('a link to $kind opens the same page again', (page) => {
  expect(pageOf(pathOf(page))).toEqual(page);
});

test.each(['', '/', '/today', '/progress/nowhere', '/progress/lift', '/progress/lift/%E0%A4%A'])(
  'the unreadable link "%s" opens the first page',
  (path) => {
    expect(pageOf(path)).toEqual({ kind: 'home' });
  },
);

test('a phone goes back one step at a time, and stops at the first page', () => {
  const lift: Page = { kind: 'lift', exerciseId: 'row' };

  expect(backFrom(lift)).toEqual({ kind: 'part', part: 'records' });
  expect(backFrom({ kind: 'workout', sessionId: 's-1' })).toEqual({
    kind: 'part',
    part: 'calendar',
  });
  expect(backFrom({ kind: 'part', part: 'goals' })).toEqual({ kind: 'home' });
  expect(backFrom({ kind: 'home' })).toBeNull();
  expect(partOf(lift)).toBe('records');
});
