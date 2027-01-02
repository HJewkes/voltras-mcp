// How long each page takes to read on two made-up years (VW-1298): 104 weeks, four days a week, six
// lifts a day, with every rep stored. It fails only on a read far slower than measured.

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

const NOW = new Date('2026-10-14T15:00:00.000Z');
const LIFTS = [CHEST_PRESS, ROW, SQUAT, SHOULDER_PRESS, LAT_PULLDOWN, BICEP_CURL];
const WEEKS = 104;
const BLOCK_WEEKS = 6;
const SLOWEST_MS = 5_000;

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

const PAGES: readonly PlannerQuery[] = [
  { page: 'today' },
  { page: 'program' },
  { page: 'block', blockId: 'two-years-block-18' },
  { page: 'block', blockId: 'two-years-block-10' },
  { page: 'workout', dayId: 'two-years-week-104-workout-1' },
];

describe('two years of training', () => {
  it.each(PAGES)('reads $page $blockId', async (query) => {
    const source = createStoreSource({ store, exercises, now: () => NOW });
    const startedAt = performance.now();
    const { kind } = await source.read(query);
    const tookMs = Math.round(performance.now() - startedAt);
    console.info(`${JSON.stringify(query)}: ${tookMs} ms`);
    expect(kind).toBe('found');
    expect(tookMs).toBeLessThan(SLOWEST_MS);
  });
});
