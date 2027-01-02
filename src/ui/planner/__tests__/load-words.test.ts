import { describe, expect, it } from 'vitest';

import { badgeFor, loadCells, loadText, repsText, setText } from '../load-words.js';
import type { PlanLoad, ReadLbs } from '../types.js';

const BAR: ReadLbs = { lbs: 186, scale: 'bar_total', reads: 'bar_total' };
const DUMBBELL: ReadLbs = { lbs: 30, scale: 'free_weight', reads: 'each_dumbbell' };
const ESTIMATE: PlanLoad = { kind: 'projected', ...BAR };
const CHOSEN: PlanLoad = { kind: 'chosen', ...DUMBBELL };
const WITHOUT_NUMBER: PlanLoad[] = [
  { kind: 'find_it', start: null, topSetRir: 3 },
  { kind: 'after_week_one' },
  { kind: 'not_set' },
];
const upFive = { kind: 'load', byLbs: 5 } as const;

describe('the words for a planned load', () => {
  it('says what the number counts', () => {
    expect(loadCells(ESTIMATE)).toEqual({ load: 186, unit: 'lb total (93 each)' });
    expect(loadText(CHOSEN)).toBe('30 lb each');
  });

  it('calls an estimate an estimate, before any change', () => {
    expect(loadText(ESTIMATE)).toBe('about 186 lb total');
    expect(badgeFor({ load: ESTIMATE, since: upFive })).toEqual({
      text: 'estimate',
      tone: 'neutral',
    });
  });

  it.each(WITHOUT_NUMBER)('uses words, never a number or a dash, for $kind', (load) => {
    const cells = loadCells(load);
    expect(`${cells.load}${cells.unit}`).toMatch(/^weight |^no weight /);
    expect(badgeFor({ load, since: upFive })).toBeNull();
  });

  it('asks about a number nobody can read', () => {
    const load = { kind: 'unclear', lbs: 40 } as const;
    expect(loadText({ ...load, asks: 'each_or_total' })).toBe('40 lb, each or total?');
    expect(loadText({ ...load, asks: 'each_or_pair' })).toBe('40 lb, each or pair?');
    expect(loadCells({ ...load, asks: 'each_or_pair' }).unit).toBe('lb, each or pair?');
  });

  it('says how a settled load changed, in what it counts', () => {
    const badge = (since: Parameters<typeof badgeFor>[0]['since']) =>
      badgeFor({ load: CHOSEN, since })?.text ?? null;
    expect(badge(upFive)).toBe('up 5 lb each');
    expect(badge({ kind: 'sets', by: -1 })).toBe('down 1 set');
    expect(badge({ kind: 'same' })).toBe('same');
    expect(badge({ kind: 'not_known' })).toBeNull();
  });

  it('reads reps and sets that are only partly known', () => {
    expect(repsText({ repsLow: 8, repsHigh: 10 })).toBe('8–10');
    expect(repsText({ repsLow: null, repsHigh: null })).toBe('reps not set');
    expect(setText({ reps: 8, load: null, repsLeft: null })).toBe('8 reps');
    expect(setText({ reps: 8, load: BAR, repsLeft: 2 })).toBe('8 × 186 lb total');
  });
});
