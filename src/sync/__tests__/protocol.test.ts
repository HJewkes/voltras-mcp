import { describe, expect, it } from 'vitest';

import { compareByRank, rankFor, SYNC_PATHS } from '../protocol.js';

describe('rankFor', () => {
  it('ranks a first version and an edit by arrival', () => {
    expect(rankFor(7, [])).toBe(7);
    expect(rankFor(7, [3])).toBe(7);
    expect(rankFor(7, [undefined])).toBe(7);
  });

  it('ranks a merge by its later parent, so merging late does not make old values new', () => {
    expect(rankFor(20, [3, 5])).toBe(5);
    expect(rankFor(20, [5, 3])).toBe(5);
  });

  it('ranks a merge by the parent it knows, or by arrival when it knows neither', () => {
    expect(rankFor(20, [undefined, 3])).toBe(3);
    expect(rankFor(20, [undefined, undefined])).toBe(20);
  });
});

describe('compareByRank', () => {
  it('puts the winner last, and settles equal ranks by arrival', () => {
    const merge = { rank: 5, seq: 9 };
    const parent = { rank: 5, seq: 5 };
    const later = { rank: 6, seq: 6 };

    expect([later, merge, parent].sort(compareByRank)).toEqual([parent, merge, later]);
  });
});

describe('SYNC_PATHS', () => {
  it('escapes an id so it cannot reach another path', () => {
    expect(SYNC_PATHS.version('../status?x')).toBe('/v1/versions/..%2Fstatus%3Fx');
  });
});
