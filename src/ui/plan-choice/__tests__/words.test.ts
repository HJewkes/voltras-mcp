import { describe, expect, it } from 'vitest';

import type { Arrival, PlanQuestion, SentFrom } from '../types.js';
import { arrivalText, deviceName, headlineFor, noticeFor, weeksText } from '../words.js';

const MAC: SentFrom = { kind: 'named', name: 'Mac' };
const at = (time: string, day = '2027-01-09', from = MAC): Arrival => ({ from, day, time });

const versions = (count: number, chosen: string | null = null): PlanQuestion => ({
  ...{ kind: 'versions', id: 'p', program: 'Winter', comparisons: [], chosen },
  versions: Array.from({ length: count }, (_, i) => ({ versionId: `v${i}`, ...at('10:00') })),
});
const dates = (here: number): PlanQuestion => ({
  ...{ kind: 'dates', id: 'd' },
  here: Array.from({ length: here }, (_, i) => ({ program: `Here ${i}`, blocks: [] })),
  waiting: { program: 'Waiting', blocks: [], ...at('10:00') },
});

describe('the words of a plan question', () => {
  it.each([
    [versions(2), 'Your plan was changed on two devices'],
    [versions(3), 'Your plan was changed in 3 places'],
    [dates(1), 'Two programs overlap'],
    [dates(2), '3 programs overlap'],
  ])('head the page with what happened', (question, headline) => {
    expect(headlineFor(question)).toBe(headline);
  });

  it('give one line for every open question, and none once they are answered', () => {
    expect(noticeFor([])).toBeNull();
    expect(noticeFor([versions(2, 'v1')])).toBeNull();
    expect(noticeFor([versions(2, 'v1'), dates(1)])).toBe('Two programs overlap');
    expect(noticeFor([versions(2), dates(1)])).toBe('2 questions about your plans');
  });

  it('name a device nobody here knows as another device', () => {
    const kinds: SentFrom[] = [{ kind: 'this_device' }, MAC, { kind: 'other_device' }];
    expect(kinds.map(deviceName)).toEqual(['This device', 'Mac', 'Another device']);
  });

  it('add the time only where the day and the device do not tell two apart', () => {
    const [early, late] = [at('08:00'), at('19:30')];
    expect(arrivalText(early, [early, late])).toBe('Sat, Jan 9, 08:00');
    expect(arrivalText(early, [early, at('19:30', '2027-01-10')])).toBe('Sat, Jan 9');
  });

  it.each([
    [[3], 'Week 3'],
    [[2, 1, 3, 3], 'Weeks 1–3'],
    [[1, 2, 5], 'Weeks 1–2, 5'],
  ])('join weeks %j', (weeks, text) => {
    expect(weeksText(weeks)).toBe(text);
  });
});
