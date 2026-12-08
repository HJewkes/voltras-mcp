// The report lists every set a caller stated as working; progress keeps the top-load rule
// (VW-1053). Loads are invented.
//
// MUTATION CONTROL. Applying the top-load rule to stated sets (dropping the stated branch of
// `selectReportedWorkingSets`) fails "lists every stated working set"; dropping the top-load
// branch fails "keeps an unstated set only at the top load".

import { describe, expect, it } from 'vitest';

import {
  selectReportedWorkingSets,
  selectWorkingSets,
  type WorkingSetCandidate,
} from '../working-sets.js';

interface Row extends WorkingSetCandidate {
  id: string;
}

function stated(id: string, weightLbs: number): Row {
  return { id, weightLbs, purposeStated: true };
}

function unstated(id: string, weightLbs: number): Row {
  return { id, weightLbs };
}

const ids = (rows: readonly Row[]): string[] => rows.map((row) => row.id);

describe('selectReportedWorkingSets', () => {
  it('lists every stated working set, lighter loads included', () => {
    const sets = [stated('a', 70), stated('b', 100), stated('c', 120)];

    expect(ids(selectReportedWorkingSets(sets))).toEqual(['a', 'b', 'c']);
  });

  it('keeps an unstated set only at the top load', () => {
    const sets = [unstated('a', 32), unstated('b', 48), unstated('c', 120)];

    expect(ids(selectReportedWorkingSets(sets))).toEqual(['c']);
  });

  it('ranks unstated sets against the stated top load, in session order', () => {
    const sets = [unstated('a', 48), stated('b', 100), stated('c', 120), unstated('d', 120)];

    expect(ids(selectReportedWorkingSets(sets))).toEqual(['b', 'c', 'd']);
  });

  it('never lists a stated warm-up, probe or technique rung', () => {
    const sets: Row[] = [
      { id: 'w', weightLbs: 120, setPurpose: 'warmup', isWarmup: true, purposeStated: true },
      { id: 'p', weightLbs: 130, setPurpose: 'probe', purposeStated: true },
      { id: 't', weightLbs: 40, setPurpose: 'technique', purposeStated: true },
      stated('s', 100),
    ];

    expect(ids(selectReportedWorkingSets(sets))).toEqual(['s']);
  });
});

describe('selectWorkingSets ignores whether a purpose was stated', () => {
  it('keeps only the top load among stated working sets', () => {
    const sets = [stated('a', 70), stated('b', 100), stated('c', 120)];

    expect(ids(selectWorkingSets(sets))).toEqual(['c']);
  });
});
