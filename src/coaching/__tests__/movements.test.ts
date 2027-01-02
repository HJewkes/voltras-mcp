import { describe, expect, it } from 'vitest';

import { HISTORY_SEED_EXERCISES } from '../../exercises/history-seed-catalog.js';
import { SEED_CABLE_EXERCISES } from '../../exercises/seed-catalog.js';
import { LIFT_MOVEMENTS, avoidedMovementsOf, movementsOf } from '../movements.js';
import { MOVEMENTS } from '../types.js';

const CATALOG_IDS = [...SEED_CABLE_EXERCISES, ...HISTORY_SEED_EXERCISES].map(({ id }) => id);

describe('movement tags', () => {
  it('gives every catalog lift at least one movement', () => {
    expect(CATALOG_IDS.filter((id) => movementsOf(id) === undefined)).toEqual([]);
  });

  it('tags no lift the catalog does not have', () => {
    expect(Object.keys(LIFT_MOVEMENTS).filter((id) => !CATALOG_IDS.includes(id))).toEqual([]);
  });

  it('uses every movement a lifter can avoid, and repeats none on a lift', () => {
    const tags = Object.values(LIFT_MOVEMENTS);
    expect(new Set(tags.flat())).toEqual(new Set(MOVEMENTS));
    expect(tags.filter((movements) => new Set(movements).size !== movements.length)).toEqual([]);
  });

  it('rules a lift out on any one of its movements', () => {
    const uprightRow = 'dumbbell-bent-over-upright-row';
    expect(avoidedMovementsOf(uprightRow, ['elbow_bend'])).toEqual(['elbow_bend']);
    expect(avoidedMovementsOf(uprightRow, ['raise_side'])).toEqual(['raise_side']);
    expect(avoidedMovementsOf(uprightRow, ['squat'])).toEqual([]);
  });

  it('has no answer for a lift nobody tagged, even one named like an object property', () => {
    expect(movementsOf('made-up-lift')).toBeUndefined();
    expect(movementsOf('constructor')).toBeUndefined();
  });
});
