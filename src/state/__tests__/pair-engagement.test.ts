// VW-1005: when a two-unit guided load has started, and when it is called off.

import { describe, expect, it } from 'vitest';

import { decidePairEngagement, type PairEngagementInput } from '../pair-engagement.js';

function decide(
  phases: Record<string, string>,
  overrides: Partial<PairEngagementInput> = {},
): ReturnType<typeof decidePairEngagement> {
  return decidePairEngagement({
    phases: new Map(Object.entries(phases)),
    startedAtMs: 0,
    firstEngagedAtMs: undefined,
    nowMs: 0,
    skewMs: 2000,
    windowMs: 18_000,
    ...overrides,
  });
}

describe('decidePairEngagement', () => {
  it('reports engaged once both sides report active', () => {
    expect(decide({ left: 'active', right: 'active' })).toEqual({ kind: 'engaged' });
  });

  it('keeps waiting through a long countdown on both sides', () => {
    expect(decide({ left: 'countdown', right: 'armed' }, { nowMs: 12_000 })).toEqual({
      kind: 'wait',
    });
  });

  it('waits inside the skew limit after the first side engages', () => {
    const decision = decide(
      { left: 'active', right: 'countdown' },
      { firstEngagedAtMs: 4000, nowMs: 5999 },
    );

    expect(decision).toEqual({ kind: 'wait' });
  });

  it('calls it off at the skew limit, naming the side that did not engage', () => {
    const decision = decide(
      { left: 'active', right: 'countdown' },
      { firstEngagedAtMs: 4000, nowMs: 6000 },
    );

    expect(decision).toEqual({ kind: 'abort', reason: 'skew', notEngaged: ['right'] });
  });

  it('calls it off when a side times out, which is not engagement', () => {
    const decision = decide({ left: 'countdown', right: 'timeout' }, { nowMs: 3000 });

    expect(decision).toEqual({
      kind: 'abort',
      reason: 'flow_ended',
      notEngaged: ['left', 'right'],
    });
  });

  it('calls it off at the overall window when neither side engaged', () => {
    const decision = decide({ left: 'armed', right: 'armed' }, { nowMs: 18_000 });

    expect(decision).toEqual({ kind: 'abort', reason: 'window', notEngaged: ['left', 'right'] });
  });
});
