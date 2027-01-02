import { describe, expect, it } from 'vitest';

import { validateSource } from '../../coach-copy/fragments.js';
import { COACH_NUMBERS, OPEN_CHOICES } from '../numbers.js';
import type { CoachNumber } from '../types.js';

const ENTRIES: [string, CoachNumber<unknown>][] = Object.entries(COACH_NUMBERS);

/** Every number inside a value: the value itself, or the fields of a range. */
function numbersIn(value: unknown): number[] {
  if (typeof value === 'number') return [value];
  if (typeof value !== 'object' || value === null) return [];
  return Object.values(value).flatMap(numbersIn);
}

describe('coaching numbers', () => {
  it.each(ENTRIES)('%s has a source a reader can follow', (_key, number) => {
    expect(validateSource(number.sourceKind, number.sourceRef)).toEqual([]);
  });

  it.each(ENTRIES)('%s says whether it is sourced, inferred or our choice', (_key, number) => {
    expect(['sourced', 'inferred', 'our_choice']).toContain(number.basis);
    expect(number.basis === 'our_choice').toBe(number.sourceKind === 'engineering-default');
  });

  it.each(ENTRIES)('%s holds a usable value', (_key, number) => {
    expect(number.value).toBeDefined();
    expect(numbersIn(number.value).every((n) => Number.isFinite(n) && n >= 0)).toBe(true);
  });

  it.each(ENTRIES)('%s has its range the right way round', (_key, { value }) => {
    const range = value as { min?: number; max?: number; low?: number; high?: number };
    expect(range.min ?? range.low ?? 0).toBeLessThanOrEqual(range.max ?? range.high ?? Infinity);
  });

  it('labels the six unanswered choices as our choice, with their number', () => {
    expect(OPEN_CHOICES).toHaveLength(6);
    OPEN_CHOICES.forEach((key, i) => {
      expect(COACH_NUMBERS[key].basis).toBe('our_choice');
      expect(COACH_NUMBERS[key].sourceRef).toContain(`Open choice ${i + 1}:`);
    });
  });
});
