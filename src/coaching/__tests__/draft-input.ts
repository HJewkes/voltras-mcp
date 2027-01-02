// A made-up lifter for the drafting tests. A test states only what it is about.

import type { BlockDraftInput, CoachPriority } from '../types.js';

export function draftInput(facts: Partial<BlockDraftInput> = {}): BlockDraftInput {
  return {
    today: '2026-03-01',
    startsOn: '2026-03-02',
    goal: 'hypertrophy',
    placed: [],
    tier: 'intermediate',
    tierConfidence: 'confident',
    tierSource: 'declared',
    daysReliable: 3,
    priorities: [],
    gear: { units: 2, bar: false, freeWeights: [] },
    avoid: [],
    returning: null,
    trainingDays: [],
    lifts: [],
    pastBlocks: [],
    ...facts,
  };
}

export const specialize = (...muscles: readonly string[]): CoachPriority[] =>
  muscles.map((ref) => ({ kind: 'muscle', ref, level: 'specialize', blocksHeld: 0 }));
