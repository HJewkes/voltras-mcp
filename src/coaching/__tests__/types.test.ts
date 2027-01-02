// What the compiler must refuse. `npm run typecheck:tests` reads this file by name: an
// `@ts-expect-error` over a line that compiles is itself an error.
import { describe, expect, it } from 'vitest';

import type { SwapCheck } from '../../tools/plan-swap-check.js';
import type {
  CoachNumber,
  DraftReasons,
  Gear,
  KnownLoad,
  LiftHistory,
  ProjectedLoad,
  Reason,
  StartingLoad,
} from '../types.js';

const REASON: Reason = { code: 'fixture', text: 'A made-up reason.', numbers: ['sessionMinutes'] };

describe('coaching types', () => {
  it('refuses a number whose label and source disagree', () => {
    // @ts-expect-error a picked number cannot carry a citation
    const cited: CoachNumber<number> = {
      value: 1,
      basis: 'our_choice',
      sourceKind: 'rp',
      sourceRef: 'rp-s1-fixture',
    };
    expect(cited.value).toBe(1);
  });

  it('takes the trend as the swap check gives it', () => {
    const read = (check: SwapCheck): LiftHistory['trend'] => check;
    const back = (trend: LiftHistory['trend']['trend']): SwapCheck['trend'] => trend;
    expect([read, back]).toHaveLength(2);
  });

  it('refuses a load with no scale, and an estimate where a lift starts', () => {
    const from = { rule: 'last_working_sets', on: '2026-01-05', liftedLbs: 40 } as const;
    // @ts-expect-error a load always says what it counts
    const unscaled: KnownLoad = { kind: 'known', lbs: 40, from };
    const estimate: ProjectedLoad = { kind: 'projected', lbs: 42, scale: 'each_unit' };
    // @ts-expect-error an estimate is never a load to start from
    const start: StartingLoad = estimate;
    expect([unscaled.lbs, start.kind]).toEqual([40, 'projected']);
  });

  it('refuses a shared bar on one unit', () => {
    // @ts-expect-error a shared bar needs two units
    const gear: Gear = { units: 1, bar: true, freeWeights: [] };
    expect(gear.units).toBe(1);
  });

  it('refuses a reason that names a number nobody labelled', () => {
    // @ts-expect-error not a key of COACH_NUMBERS
    const reason: Reason = { ...REASON, numbers: ['madeUpNumber'] };
    expect(reason.code).toBe('fixture');
  });

  it('takes a reason by lift path, and requires the six for the block', () => {
    const block = {
      'block/days': REASON,
      'block/weekdays': REASON,
      'block/split': REASON,
      'block/length': REASON,
      'block/easy_week': REASON,
    };
    const reasons: DraftReasons = {
      ...block,
      'block/ramp': REASON,
      'lift/Monday/cable-row/sets': REASON,
    };
    // @ts-expect-error the ramp reason is missing
    const short: DraftReasons = block;
    expect(reasons['lift/Monday/cable-row/sets']).toBe(REASON);
    expect(short).toBe(block);
  });
});
