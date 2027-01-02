// What each page reads on two made-up years (VW-1298): 104 weeks, four days a week, six lifts a day,
// with every rep stored. It holds a page to a number of reads and never to a time, which would say
// more about the machine. The time is printed, for whoever wants it.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { setCatalog } from '@voltras/workout-analytics';

import {
  BICEP_CURL,
  CHEST_PRESS,
  LAT_PULLDOWN,
  ROW,
  SHOULDER_PRESS,
  SQUAT,
} from '../../../../docs/personas/lifts.js';
import { makeRng, seedPersona, type Persona } from '../../../../docs/personas/index.js';
import { HISTORY_SEED_EXERCISES } from '../../../../exercises/history-seed-catalog.js';
import { SEED_CABLE_EXERCISES } from '../../../../exercises/seed-catalog.js';
import { openTestStore } from '../../../../store/__tests__/open-test-store.js';
import type { SessionStore } from '../../../../store/types.js';
import type { PlannerQuery } from '../../types.js';
import { createStoreSource } from '../source.js';
import { exercises, putSession } from './made-up-store.js';
import { sayWhatTheyHave } from './scenarios.js';

const NOW = new Date('2026-10-14T15:00:00.000Z');
const LIFTS = [CHEST_PRESS, ROW, SQUAT, SHOULDER_PRESS, LAT_PULLDOWN, BICEP_CURL];
const GOAL_LIFTS = [CHEST_PRESS, ROW, SQUAT];
const WEEKS = 104;
const BLOCK_WEEKS = 6;

const TWO_YEARS: Persona = {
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
  await sayWhatTheyHave(store);
  const dayId = 'two-years-week-105-workout-1';
  await putSession(store, { id: 'this-week', on: '2026-10-12', dayId }, []);
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  setCatalog([...SEED_CABLE_EXERCISES, ...HISTORY_SEED_EXERCISES]);
  const source = createStoreSource({ store, exercises, now: () => NOW });
  expect(await source.answer({ kind: 'make_draft' }, 'draft')).toEqual({ outcome: 'done' });
}, 120_000);
afterAll(() => {
  vi.useRealTimers();
  store.close();
});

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

interface Most {
  readonly reads: number;
  /** Reads of sets without their reps. */
  readonly heads: number;
  /** Reads of sets with every rep: only where a goal rule or a coaching rule judges them. */
  readonly reps?: number;
}
type Case = readonly [name: string, query: PlannerQuery, most: Most, now?: Date];

/** The week before is over, and nothing of this one is done. */
const MONDAY = new Date('2026-10-19T15:00:00.000Z');
/** The Sunday a block ends on. */
const BLOCK_OVER = new Date('2026-11-22T15:00:00.000Z');

const PAGES: readonly Case[] = [
  // It has a workout, with the swaps for each lift.
  ['today', { page: 'today' }, { reads: 650, heads: 50, reps: 6 }],
  ['today, with a review due', { page: 'today' }, { reads: 650, heads: 50, reps: 6 }, MONDAY],
  ['its review', { page: 'today_review' }, { reads: 1900, heads: 110, reps: 20 }, MONDAY],
  ['program', { page: 'program' }, { reads: 50, heads: 0 }],
  ['this block', { page: 'block', blockId: 'two-years-block-18' }, { reads: 150, heads: 10 }],
  ['an old block', { page: 'block', blockId: 'two-years-block-10' }, { reads: 350, heads: 40 }],
  [
    'a workout',
    { page: 'workout', dayId: 'two-years-week-104-workout-1' },
    { reads: 250, heads: 10 },
  ],
  ['build', { page: 'build' }, { reads: 1900, heads: 110, reps: 20 }],
  ['draft', { page: 'draft' }, { reads: 200, heads: 75, reps: 6 }],
  ['week_review', { page: 'week_review' }, { reads: 1900, heads: 110, reps: 20 }],
  ['block_end', { page: 'block_end' }, { reads: 300, heads: 20, reps: 3 }, BLOCK_OVER],
  ['next_block', { page: 'next_block' }, { reads: 1900, heads: 110, reps: 20 }, BLOCK_OVER],
  ['calendar', { page: 'calendar' }, { reads: 700, heads: 1 }],
  [
    'a past workout',
    { page: 'past_workout', sessionId: 'two-years-session-50-2' },
    { reads: 700, heads: 1 },
  ],
  ['records', { page: 'records' }, { reads: 200, heads: 1 }],
  ['a lift', { page: 'lift', exerciseId: ROW.exerciseId }, { reads: 200, heads: 1 }],
  ['muscles', { page: 'muscles' }, { reads: 120, heads: 4 }],
  ['bodyweight', { page: 'bodyweight' }, { reads: 1, heads: 0 }],
  ['goals', { page: 'goals' }, { reads: 850, heads: 1, reps: GOAL_LIFTS.length }],
  ['progress', { page: 'progress' }, { reads: 850, heads: 2, reps: GOAL_LIFTS.length }],
];

const CASES = PAGES.map(([name, query, most, now = NOW]) => ({ name, query, most, now }));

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
  it.each(CASES)('$name reads only what it shows', async ({ name, query, most, now }) => {
    vi.setSystemTime(now);
    const { store: watched, asked } = counted();
    const source = createStoreSource({ store: watched, exercises, now: () => now });
    const startedAt = performance.now();
    const { kind } = await source.read(query);
    const tookMs = Math.round(performance.now() - startedAt);
    const heads = asked.filter((one) => one === 'listSetHeads').length;
    const reps = asked.filter((one) => WITH_REPS.includes(one)).length;
    console.info(`${name}: ${asked.length} reads, ${heads} of sets, ${reps} of reps, ${tookMs} ms`);

    expect(kind).toBe('found');
    expect(reps).toBeLessThanOrEqual(most.reps ?? 0);
    expect(heads).toBeLessThanOrEqual(most.heads);
    expect(asked.length).toBeLessThanOrEqual(most.reads);
  });
});
