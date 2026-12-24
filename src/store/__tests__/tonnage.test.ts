// Tonnage counts a logged dumbbell pair at both hands, and nothing else does (VW-1039). The load
// shown, the top weight and the estimated max stay per hand; a device set reads as before.
// Loads are invented.

import { estimateE1RMFromReps, getWeeklySummaries } from '@voltras/workout-analytics';
import { describe, expect, it } from 'vitest';

import { aggregateProgression } from '../../state/progression-aggregator.js';
import { toProcessedSession } from '../processed-session-mapper.js';
import { tonnageFactor, tonnageLoadLbs } from '../tonnage.js';
import type { StoredSession, StoredSet } from '../types.js';

const AT = '2026-12-21T18:00:00.000Z';

function loggedSet(id: string, overrides: Partial<StoredSet>): StoredSet {
  return {
    id,
    sessionId: 'day',
    startedAt: AT,
    endedAt: AT,
    partial: false,
    capture: 'logged',
    reps: [],
    ...overrides,
  };
}

const PAIR = loggedSet('pair', { weightLbs: 50, loggedReps: 10, loadBasis: 'dumbbell_each' });
const GOBLET = loggedSet('goblet', { weightLbs: 60, loggedReps: 12 });
const BAR = loggedSet('bar', { weightLbs: 135, loggedReps: 8, loadBasis: 'bar_and_plates' });

describe('the tonnage load', () => {
  it('doubles a dumbbell pair and nothing else', () => {
    expect(tonnageLoadLbs(PAIR)).toBe(100);
    expect(tonnageLoadLbs(GOBLET)).toBe(60);
    expect(tonnageLoadLbs(BAR)).toBe(135);
    expect(tonnageFactor({})).toBe(1);
  });

  it('stays unknown for a set with no load', () => {
    expect(tonnageLoadLbs({ loadBasis: 'dumbbell_each' })).toBeUndefined();
  });
});

describe('weekly volume over a logged dumbbell pair', () => {
  const session = toProcessedSession({ id: 'day', startedAt: AT }, [PAIR])!;

  it('counts both hands in the week total', () => {
    const [week] = getWeeklySummaries([session], 1);

    expect(week?.totalVolumeLbs).toBe(1000);
  });

  it('keeps the top weight and the estimated max per hand', () => {
    const [week] = getWeeklySummaries([session], 1);

    expect(week?.topWeightLbs).toBe(50);
    expect(session.sets[0]?.estimated1rm).toBe(estimateE1RMFromReps(50, 10).e1RM);
  });

  it('counts a one-dumbbell lift once', () => {
    const goblet = toProcessedSession({ id: 'day', startedAt: AT }, [GOBLET])!;

    expect(getWeeklySummaries([goblet], 1)[0]?.totalVolumeLbs).toBe(720);
  });
});

describe('the progression summary over a logged dumbbell pair', () => {
  it('doubles the volume estimate and keeps the top weight per hand', () => {
    const session: StoredSession = { id: 'day', startedAt: AT };

    const result = aggregateProgression(
      'dumbbell-bench-press',
      AT,
      AT,
      [session],
      new Map([['day', [PAIR]]]),
    );

    expect(result.sessions[0]).toMatchObject({
      topWeightLbs: 50,
      totalReps: 10,
      estimatedTotalVolumeLbs: 1000,
    });
  });
});
