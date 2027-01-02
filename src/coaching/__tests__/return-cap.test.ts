// The return caps through their own module (VW-1300). Each rule is pinned through the store reads
// in `src/tools/__tests__/plan-progression-*.test.ts` and `src/control/__tests__`.

import { describe, expect, it } from 'vitest';

import type { ReturnRamp } from '../../analytics/re-entry.js';
import type { ProgressionGates } from '../progression.js';
import { capFrom, decideRampLoad, type BasisAge } from '../return-cap.js';

const STEADY: ProgressionGates = { technique: 'stable', effort: 'easy', setsUnlocked: false };
const TIRED: ProgressionGates = { ...STEADY, effort: 'hard' };
const STEP = { kind: 'step' } as const;
/** The calendar says 90 lb this week, two steps above a session at 60. */
const RAMP: ReturnRamp = {
  band: 'medium',
  startsOn: '2026-02-16',
  endsOn: '2026-03-15',
  weeks: 4,
  week: 3,
  steps: [60, 75, 90, 105],
  loadLbs: 90,
  preBreakLoadLbs: 105,
};
const FRESH: BasisAge = {
  lastTime: { startedAt: '2026-03-02T10:00:00.000Z', daysAgo: 2, stale: false },
  topLoadLbs: 60,
};

describe('a climb-back ramp', () => {
  it('goes one step above the last session, not to the load the calendar says', () => {
    const decided = decideRampLoad(STEADY, { kind: 'ramp', ramp: RAMP, stepGate: STEP }, 60);

    expect(decided).toEqual({ loadLbs: 75, hold: null, heldLoad: false });
  });

  it('holds the last load after a session near failure', () => {
    const decided = decideRampLoad(TIRED, { kind: 'ramp', ramp: RAMP, stepGate: STEP }, 60);

    expect(decided).toMatchObject({ loadLbs: 60, heldLoad: true });
  });

  it('caps the offered load at that one step', () => {
    const cap = capFrom({ kind: 'ramp', ramp: RAMP, stepGate: STEP }, FRESH, STEADY);

    expect(cap).toEqual({ kind: 'load', loadLbs: 75 });
  });
});
