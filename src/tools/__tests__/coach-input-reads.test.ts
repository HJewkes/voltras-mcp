// What the coaching rules cost to ask (VW-1298): reps are read only for the sets a rule may judge.

import { afterEach, beforeEach, expect, it } from 'vitest';

import { rep } from '../../docs/personas/rep.js';
import { openTestStore, type SessionStore } from '../../store/__tests__/open-test-store.js';
import { readCoachInput } from '../coach-input.js';
import { liftedOn, storeOnlyState } from './coach-store.js';

const ROW = 'cable-row';
let store: SessionStore;
beforeEach(() => {
  store = openTestStore();
});
afterEach(() => store.close());

const askedOn = async (today: string) => {
  const nowIso = `${today}T20:00:00.000Z`;
  const asked = { gear: null, avoid: null, today, nowIso, before: today };
  const { lifts } = await readCoachInput(storeOnlyState(store), asked);
  return lifts.find(({ exerciseId }) => exerciseId === ROW)!.sessions;
};

const rowedOn = (day: string) => {
  const reps = Array.from({ length: 8 }, (_, i) => rep(day, i, 0.5));
  return liftedOn(store, day, [{ exerciseId: ROW, lbs: [70], reps }]);
};

it('has the rep rows of recent sets, and only the count of an old one', async () => {
  for (const day of ['2026-01-05', '2026-09-07', '2026-09-14']) await rowedOn(day);

  const sessions = await askedOn('2026-09-16');

  expect(sessions.map(({ on, top }) => [on, top?.lbs])).toEqual([
    ['2026-01-05', 70],
    ['2026-09-07', 70],
    ['2026-09-14', 70],
  ]);
  expect(sessions.map(({ sets }) => Array.isArray(sets[0]!.reps))).toEqual([false, true, true]);
});

it('has the rep rows of the last two sessions, however long ago', async () => {
  for (const day of ['2026-01-05', '2026-01-12', '2026-01-19']) await rowedOn(day);

  const sessions = await askedOn('2026-09-16');

  expect(sessions.map(({ sets }) => Array.isArray(sets[0]!.reps))).toEqual([false, true, true]);
});
