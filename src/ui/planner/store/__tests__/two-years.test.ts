// What each page reads on two made-up years (VW-1298): 104 weeks, four days a week, six lifts a day,
// with every rep stored. It holds a page to a number of reads and never to a time, which would say
// more about the machine. The time is printed, for whoever wants it.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  BICEP_CURL,
  CHEST_PRESS,
  LAT_PULLDOWN,
  ROW,
  SHOULDER_PRESS,
  SQUAT,
} from '../../../../docs/personas/lifts.js';
import { makeRng, seedPersona, type Persona } from '../../../../docs/personas/index.js';
import { openTestStore } from '../../../../store/__tests__/open-test-store.js';
import type { SessionStore } from '../../../../store/types.js';
import type { PlannerQuery } from '../../types.js';
import { createStoreSource } from '../source.js';
import { exercises } from './made-up-store.js';

export const NOW = new Date('2026-10-14T15:00:00.000Z');
const LIFTS = [CHEST_PRESS, ROW, SQUAT, SHOULDER_PRESS, LAT_PULLDOWN, BICEP_CURL];
const GOAL_LIFTS = [CHEST_PRESS, ROW, SQUAT];
const WEEKS = 104;
const BLOCK_WEEKS = 6;

export const TWO_YEARS: Persona = {
  id: 'two-years',
  summary: 'Two years, four days a week.',
  onboarded: true,
  training: {
    weeks: WEEKS,
    workouts: [0, 1, 3, 4].map((dayOffset) => ({
      ...{ name: `Day ${dayOffset + 1}`, dayOffset, lifts: LIFTS },
    })),
    blocks: Array.from({ length: Math.ceil((WEEKS + 2) / BLOCK_WEEKS) }, (_, i) => ({
      ...{ name: `Block ${i + 1}`, weeks: BLOCK_WEEKS, deloadWeek: BLOCK_WEEKS },
    })),
    ...{ setsPerLift: 3, targetReps: 8, targetRepVelocityLossPct: 20, restSec: 120 },
    ...{ weeklyGain: 0.002, startHour: 18 },
  },
  body: { startLbs: 180, weighInsPerWeek: 3, weeklyCheckins: false },
  goals: GOAL_LIFTS.map(({ exerciseId }) => ({ exerciseId, level: 'specialize' })),
};

let store: SessionStore;
beforeAll(async () => {
  store = openTestStore();
  await seedPersona(store, TWO_YEARS, NOW, makeRng(1));
  await sayWhatLoadsCount('two-years-block-10');
  await sayWhatLoadsCount('two-years-block-18');
}, 120_000);
afterAll(() => store.close());

/** A row that says what its number counts is compared with last time, which is the slow part. */
async function sayWhatLoadsCount(blockId: string): Promise<void> {
  for (const week of await store.getTrainingWeeksForBlock(blockId)) {
    for (const day of await store.getWorkoutTemplatesForWeek(week.id)) {
      for (const { id } of await store.getPlannedExercisesForTemplate(day.id)) {
        await store.patchPlannedExercise(id, (row) => ({ ...row, targetWeightScale: 'each_unit' }));
      }
    }
  }
}

/**
 * Every read a page may make, and how many lifts' or workouts' sets are among them. `trends`: the
 * goal rules fit a line through each goal lift's last weeks, which reads those weeks' reps.
 */
const PAGES: readonly [PlannerQuery, { reads: number; setReads: number; trends?: number }][] = [
  [{ page: 'today' }, { reads: 800, setReads: 10 }],
  [{ page: 'program' }, { reads: 50, setReads: 0 }],
  [
    { page: 'block', blockId: 'two-years-block-18' },
    { reads: 150, setReads: 10 },
  ],
  [
    { page: 'block', blockId: 'two-years-block-10' },
    { reads: 350, setReads: 40 },
  ],
  [
    { page: 'workout', dayId: 'two-years-week-104-workout-1' },
    { reads: 250, setReads: 10 },
  ],
  [{ page: 'calendar' }, { reads: 700, setReads: 1 }],
  [
    { page: 'past_workout', sessionId: 'two-years-session-50-2' },
    { reads: 700, setReads: 1 },
  ],
  [{ page: 'records' }, { reads: 200, setReads: 1 }],
  [
    { page: 'lift', exerciseId: ROW.exerciseId },
    { reads: 200, setReads: 1 },
  ],
  [{ page: 'muscles' }, { reads: 120, setReads: 4 }],
  [{ page: 'bodyweight' }, { reads: 1, setReads: 0 }],
  [{ page: 'goals' }, { reads: 850, setReads: 1, trends: GOAL_LIFTS.length }],
  [{ page: 'progress' }, { reads: 850, setReads: 2, trends: GOAL_LIFTS.length }],
];

/** The store's reads that bring every rep of a set with them. */
const WITH_REPS = ['getSet', 'getSetsForSession', 'getSetsForExercise', 'getSetsInBilateralGroup'];

function counted(): { store: SessionStore; asked: string[] } {
  const asked: string[] = [];
  const handler: ProxyHandler<SessionStore> = {
    get(target, name) {
      const found: unknown = Reflect.get(target, name);
      if (typeof found !== 'function') return found;
      return (...args: unknown[]): unknown => {
        asked.push(String(name));
        return found.apply(target, args);
      };
    },
  };
  return { store: new Proxy(store, handler), asked };
}

describe('two years of training', () => {
  it.each(PAGES)('%j reads no reps and only what it shows', async (query, most) => {
    const { store: watched, asked } = counted();
    const source = createStoreSource({ store: watched, exercises, now: () => NOW });
    const startedAt = performance.now();
    const { kind } = await source.read(query);
    const tookMs = Math.round(performance.now() - startedAt);
    const setReads = asked.filter((name) => name === 'listSetHeads').length;
    console.info(
      `${JSON.stringify(query)}: ${asked.length} reads, ${setReads} of sets, ${tookMs} ms`,
    );

    expect(kind).toBe('found');
    const withReps = asked.filter((name) => WITH_REPS.includes(name)).length;
    expect(withReps).toBeLessThanOrEqual(most.trends ?? 0);
    expect(setReads).toBeLessThanOrEqual(most.setReads);
    expect(asked.length).toBeLessThanOrEqual(most.reads);
  });
});
