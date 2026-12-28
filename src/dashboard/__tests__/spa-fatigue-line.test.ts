// The phone's fatigue line (VW-1118): what stands behind the verdict word. The rule under test
// is that a word never changes without its reason beside it.

import { describe, expect, it } from 'vitest';
import type { FatigueVerdict } from '@voltras/workout-analytics';

import { fatigueLineDetail, lastSetDoneLine } from '../spa/live-page/live-copy.js';

type Dimensions = FatigueVerdict['dimensions'];

function verdict(over: Partial<Dimensions> = {}): FatigueVerdict {
  const dimensions: Dimensions = { velocityLoss: 'ok', rom: 'ok', tempo: 'ok', ...over };
  return { state: 'slowing', tone: 'warn', dimensions };
}

const FULL = [0.5, 0.5, 0.5];
const line = (dims: Partial<Dimensions>, romM: number[] = FULL, lossPct: number | null = 12.4) =>
  fatigueLineDetail({ verdict: verdict(dims), lossPct, romM, shortThresholdM: 0.375 });

describe('fatigueLineDetail', () => {
  it('gives the speed lost and says range held', () => {
    expect(line({})).toBe('12% slower · Full range on every rep');
  });

  it.each(['warn', 'alarm'] as const)('leads with tempo when it alone is at %s', (tempo) => {
    expect(line({ tempo })).toBe('Tempo off · 12% slower · full range');
  });

  it('still names tempo after a bigger reason', () => {
    expect(line({ velocityLoss: 'warn', tempo: 'warn' })).toBe(
      '12% slower · full range · Tempo off',
    );
  });

  it.each([
    { romM: [0.5, 0.5, 0.3], text: '1 short rep' },
    { romM: [0.5, 0.3, 0.3], text: '2 short reps' },
  ])('counts $text', ({ romM, text }) => {
    expect(line({ rom: 'alarm' }, romM)).toBe(`12% slower · ${text}`);
  });

  it('does not claim full range when a slightly short last rep changed the word', () => {
    expect(line({ rom: 'warn' }, [0.5, 0.5, 0.42])).toBe('12% slower · last rep a bit short');
  });

  it('says nothing about range before the set has a standard, or a finished rep', () => {
    const input = { verdict: verdict(), lossPct: 5, romM: [0.5, 0.5], shortThresholdM: null };

    expect(fatigueLineDetail(input)).toBe('5% slower');
    expect(line({}, [])).toBe('12% slower');
  });

  it('is empty while the set warms up', () => {
    const warmingUp = { verdict: null, lossPct: null, romM: [0.5], shortThresholdM: null };

    expect(fatigueLineDetail(warmingUp)).toBe('');
  });
});

describe('lastSetDoneLine', () => {
  it('names the set, its reps and its load', () => {
    expect(lastSetDoneLine(3, 8, '100 lbs')).toBe('Set 3 done: 8 reps at 100 lbs');
    expect(lastSetDoneLine(1, 1, null)).toBe('Set 1 done: 1 rep');
  });
});
