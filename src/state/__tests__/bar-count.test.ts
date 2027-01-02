// VW-1102: the one-count rule for a bar two units share, on synthetic readings.
//
// MUTATION CONTROL. Taking the higher count, crediting no extra rep, checking one cable,
// keeping the closing order, and the server fallbacks each fail a test here; see the
// sibling `.mutations.json`.

import { describe, expect, it } from 'vitest';

import {
  barCountOfStoredPair,
  countBarReps,
  describeBarCount,
  type BarUnitReading,
  type CableRep,
} from '../bar-count.js';
import type { SetHead } from '../../store/types.js';

// Synthetic readings only: one rep every 3 s from a made-up start, 0.6 m of travel.
const START_MS = 1_000_000;
const REP_GAP_MS = 3000;
const FULL_M = 0.6;

const repTimes = (n: number, offsetMs = 0): number[] =>
  Array.from({ length: n }, (_, i) => START_MS + i * REP_GAP_MS + offsetMs);

const cable = (times: number[], travelM = FULL_M): CableRep[] =>
  times.map((endMs) => ({ endMs, travelM }));

function unit(
  setId: string,
  side: 'left' | 'right',
  deviceTimes: number[] | undefined,
  cableReps: CableRep[],
): BarUnitReading {
  return {
    setId,
    side,
    ...(deviceTimes !== undefined
      ? { deviceCount: deviceTimes.length, deviceRepTimesMs: deviceTimes }
      : {}),
    cableReps,
  };
}

describe('one count for a bar that two units share', () => {
  it('keeps the shared count when both units count 8', () => {
    const left = unit('L', 'left', repTimes(8), cable(repTimes(8)));
    const right = unit('R', 'right', repTimes(8, 120), cable(repTimes(8, 120)));

    const bar = countBarReps(left, right);

    expect(bar).toMatchObject({ count: 8, basis: 'units_agree', unitsDisagree: false });
    expect(bar.higherSetId).toBeNull();
  });

  it('counts 9 when one unit missed a rep that both cables show as a full rep', () => {
    const nine = repTimes(9);
    const missedFifth = nine.filter((_, i) => i !== 4);
    const left = unit('L', 'left', nine, cable(nine));
    const right = unit('R', 'right', missedFifth, cable(nine));

    const bar = countBarReps(left, right);

    expect(bar).toMatchObject({
      count: 9,
      basis: 'extra_rep_on_both_cables',
      unitsDisagree: true,
      higherSetId: 'L',
    });
  });

  it('counts 8 when the extra rep shows on only one cable', () => {
    const nine = repTimes(9);
    const eight = repTimes(8);
    const left = unit('L', 'left', eight, cable(eight));
    const right = unit('R', 'right', nine, cable(nine));

    const bar = countBarReps(left, right);

    expect(bar).toMatchObject({ count: 8, basis: 'lower_unit', higherSetId: 'R' });
  });

  it('counts 8 when the extra rep is only a partial pull on the other cable', () => {
    const nine = repTimes(9);
    const eight = repTimes(8);
    const partialNinth = [...cable(eight), { endMs: nine[8] ?? 0, travelM: FULL_M * 0.4 }];
    const left = unit('L', 'left', eight, partialNinth);
    const right = unit('R', 'right', nine, cable(nine));

    expect(countBarReps(left, right).count).toBe(8);
  });

  it('gives the same count whichever unit closed first', () => {
    const nine = repTimes(9);
    const missedFifth = nine.filter((_, i) => i !== 4);
    const left = unit('L', 'left', nine, cable(nine));
    const right = unit('R', 'right', missedFifth, cable(nine));
    const eightLeft = unit('L', 'left', repTimes(8), cable(repTimes(8)));

    expect(countBarReps(right, left)).toEqual(countBarReps(left, right));
    expect(countBarReps(right, eightLeft).count).toBe(8);
    expect(countBarReps(eightLeft, right).count).toBe(8);
  });

  it('keeps the lower count when the per-rep lists were not kept', () => {
    const left: BarUnitReading = { setId: 'L', side: 'left', deviceCount: 8, cableReps: [] };
    const right: BarUnitReading = { setId: 'R', side: 'right', deviceCount: 9, cableReps: [] };

    expect(countBarReps(left, right)).toMatchObject({ count: 8, basis: 'lower_unit' });
  });

  it('takes the one count when only one unit reported, and flags it', () => {
    const left = unit('L', 'left', repTimes(8), cable(repTimes(10)));
    const right = unit('R', 'right', undefined, cable(repTimes(10)));

    const bar = countBarReps(left, right);

    expect(bar).toMatchObject({ count: 8, basis: 'one_unit_count', unitsDisagree: true });
    expect(bar.units.map((u) => u.count)).toEqual([8, null]);
  });

  it('falls back to the lower server count when neither unit reported', () => {
    const left = unit('L', 'left', undefined, cable(repTimes(10)));
    const right = unit('R', 'right', undefined, cable(repTimes(11)));

    const bar = countBarReps(left, right);

    expect(bar).toMatchObject({ count: 10, basis: 'server_count', higherSetId: 'R' });
  });
});

describe('the instrument note', () => {
  it('reads as units and their counts, left unit first', () => {
    const left = unit('L', 'left', repTimes(8), cable(repTimes(8)));
    const right = unit('R', 'right', repTimes(9), cable(repTimes(9)));

    expect(describeBarCount(countBarReps(right, left))).toBe(
      'units 8/9, counted 8 (left unit 8, right unit 9)',
    );
  });

  it('says which unit sent no count', () => {
    const left = unit('L', 'left', undefined, []);
    const right = unit('R', 'right', repTimes(8), []);

    expect(describeBarCount(countBarReps(left, right))).toBe(
      'units no count/8, counted 8 (left unit sent no count, right unit 8)',
    );
  });
});

describe('a stored pair read without its rep rows', () => {
  const head = (id: string, firmwareRepCount: number): SetHead => ({
    ...{ id, sessionId: id, startedAt: '', endedAt: '', firmwareRepCount, reps: { length: 8 } },
  });

  it('counts when the units agree, and refuses to guess when they do not', () => {
    expect(barCountOfStoredPair(head('L', 8), head('R', 8)).count).toBe(8);
    expect(() => barCountOfStoredPair(head('L', 9), head('R', 8))).toThrow('needs their rep rows');
  });
});
