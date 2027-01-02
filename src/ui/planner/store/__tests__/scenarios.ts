// The days the contract needs, in scratch stores (VW-1298). Each is filled once and then copied, so
// that every case starts from the same store and may change it. The coaching tools read the real
// clock, so opening one also sets it.

import { copyFileSync } from 'node:fs';
import { vi } from 'vitest';

import { setCatalog } from '@voltras/workout-analytics';

import { HISTORY_SEED_EXERCISES } from '../../../../exercises/history-seed-catalog.js';
import { SEED_CABLE_EXERCISES } from '../../../../exercises/seed-catalog.js';
import { openTestStore } from '../../../../store/__tests__/open-test-store.js';
import { LOCAL_USER_ID, type SessionStore } from '../../../../store/types.js';
import { addDays } from '../../dates.js';
import type { PlannerSource } from '../../source.js';
import { createStoreSource } from '../source.js';
import {
  at,
  BAR,
  BARBELL,
  DUMBBELLS,
  exercises,
  fillMadeUpStore,
  HANDLES,
  LOGGED,
  nowOn,
  putCard,
  putDay,
  putSession,
  TODAY,
  type Done,
  type Row,
} from './made-up-store.js';

export interface Scenario {
  readonly file: string;
  readonly on: string;
}

interface Opened extends Scenario {
  readonly store: SessionStore;
}
const opened = new Map<PlannerSource, Opened>();
let copies = 0;

/** A fresh copy of a scenario, on its own day. */
export function openOn({ file, on }: Scenario): PlannerSource {
  const copy = `${file}-${(copies += 1)}`;
  copyFileSync(file, copy);
  return sourceOf({ file: copy, on, store: openTestStore({ path: copy }) });
}

function sourceOf(one: Opened): PlannerSource {
  const now = nowOn(one.on);
  vi.useFakeTimers({ now: now(), toFake: ['Date'] });
  const source = createStoreSource({ store: one.store, exercises, now });
  opened.set(source, one);
  return source;
}

export const storeOf = (source: PlannerSource): SessionStore => opened.get(source)!.store;

/** The app closed and opened again: another connection, and nothing kept in memory. */
export function reopen(source: PlannerSource): PlannerSource {
  const one = opened.get(source)!;
  return sourceOf({ ...one, store: openTestStore({ path: one.file }) });
}

/** The same store on a later day. */
export const onDay = (source: PlannerSource, on: string): PlannerSource =>
  sourceOf({ ...opened.get(source)!, on });

export function closeAll(): void {
  for (const store of new Set([...opened.values()].map((one) => one.store))) store.close();
  opened.clear();
  vi.useRealTimers();
}

export async function fill(
  dir: string,
  name: string,
  on: string,
  write: (store: SessionStore) => Promise<void>,
): Promise<Scenario> {
  setCatalog([...SEED_CABLE_EXERCISES, ...HISTORY_SEED_EXERCISES]);
  const file = `${dir}/${name}.sqlite`;
  const store = openTestStore({ path: file });
  await write(store);
  store.close();
  return { file, on };
}

// --- what the lifter has ---

export async function sayWhatTheyHave(
  store: SessionStore,
  more: Partial<Parameters<SessionStore['putTrainingProfile']>[0]> = {},
): Promise<void> {
  await store.putTrainingProfile({
    ...{ userId: LOCAL_USER_ID, onboardedAt: at('2026-01-05'), updatedAt: at('2026-01-05') },
    gear: { units: 2, bar: true, freeWeights: ['barbell', 'dumbbell'] },
    ...{ avoid: [], declaredTier: 'intermediate', declaredAt: at('2026-01-05') },
    ...{ yearsTraining: 3, everPlateaued: true, lastBreakMonths: 0 },
    ...more,
  });
}

// --- the days ---

/** Wednesday of the third week, with Monday missed. */
export const workoutDay = (dir: string): Promise<Scenario> =>
  fill(dir, 'workout', TODAY, async (store) => {
    await fillMadeUpStore(store);
    await sayWhatTheyHave(store);
  });

/** The same day, with a weight on every dumbbell press and no word on what it counts. */
export const oldDumbbells = (dir: string): Promise<Scenario> =>
  fill(dir, 'old', TODAY, async (store) => {
    await fillMadeUpStore(store);
    for (const week of await store.getTrainingWeeksForBlock('block-1')) {
      const rows = await store.getPlannedExercisesForTemplate(`${week.id}-wed`);
      const press = rows.find(({ exerciseId }) => exerciseId === DUMBBELLS)!;
      await store.putPlannedExercise({ ...press, targetWeightLbs: 100 });
    }
  });

const PULLDOWN = 'cable-lat-pulldown';
const PRESS = 'cable-chest-press';
const weighted = (exerciseId: string, targetWeightLbs: number): Row => ({
  ...{ exerciseId, targetWeightLbs, targetWeightScale: 'each_unit' },
  ...{ targetSets: 3, targetRepsLow: 8, targetRepsHigh: 12, targetRir: 2 },
});

interface Block {
  readonly id: string;
  readonly at: number;
  readonly startsOn: string;
  readonly weeks: number;
  /** Weeks that were trained, every set at the top of its range. */
  readonly done: number;
}

const DAYS = [
  ['mon', 'Monday', 0],
  ['wed', 'Wednesday', 2],
  ['fri', 'Friday', 4],
] as const;
const LIFTS = [
  [HANDLES, 60],
  [PULLDOWN, 50],
  [PRESS, 40],
] as const;

async function putBlock(store: SessionStore, block: Block): Promise<void> {
  const { id, startsOn, weeks, done } = block;
  const createdAt = at(startsOn, '08:00');
  await store.putTrainingBlock({
    ...{ id, programId: 'program', orderIndex: block.at, name: `Block ${block.at + 1}` },
    ...{ focus: 'hypertrophy', weeksCount: weeks },
  });
  await store.appendBlockSchedule({
    ...{ blockId: id, startsOn, weeksCount: weeks, skips: [] },
    ...{ kind: 'planned', changedBy: 'user', declaredAt: createdAt },
  });
  for (let week = 0; week < weeks; week += 1) {
    const weekId = `${id}-week-${week + 1}`;
    await store.putTrainingWeek({ id: weekId, blockId: id, orderIndex: week, isDeload: false });
    for (const [key, label, offset] of DAYS) {
      const dayId = `${weekId}-${key}`;
      const rows = LIFTS.map(([lift, lbs]) => weighted(lift, lbs));
      await putDay(store, { id: dayId, weekId, name: `Whole body ${label}`, label }, rows);
      if (week >= done) continue;
      const lifted = LIFTS.map(
        ([exerciseId, lbs]): Done => ({
          ...{ exerciseId, lbs, reps: [12, 12, 12] },
          set: { coupling: 'independent', statedRir: 3 },
        }),
      );
      const on = addDays(startsOn, week * 7 + offset);
      await putSession(store, { id: `${dayId}-done`, on, dayId }, lifted);
    }
  }
}

async function begin(store: SessionStore): Promise<void> {
  for (const [lift] of LIFTS) await putCard(store, lift, 'independent');
  await store.putTrainingProgram({
    ...{ id: 'program', name: 'Made up', createdAt: at('2026-01-05') },
  });
}

/** Wednesday of a block's first week, with Monday missed. */
export const firstWeek = (dir: string): Promise<Scenario> =>
  fill(dir, 'first', '2026-10-07', async (store) => {
    await begin(store);
    await sayWhatTheyHave(store);
    await putBlock(store, { id: 'b1', at: 0, startsOn: '2026-10-05', weeks: 4, done: 0 });
  });

/** The Saturday after the second week of four. Every set reached the top of its range. */
export const reviewDay = (dir: string): Promise<Scenario> =>
  fill(dir, 'review', '2026-10-17', async (store) => {
    await begin(store);
    await sayWhatTheyHave(store);
    await putBlock(store, { id: 'b1', at: 0, startsOn: '2026-10-05', weeks: 4, done: 2 });
  });

const ENDED_BLOCKS = 6;
const ENDED_WEEKS = 3;

/** The Sunday after the sixth hard block in a row, for someone who can train four days. */
export const blockEnd = (dir: string): Promise<Scenario> =>
  fill(dir, 'end', addDays('2026-06-01', ENDED_BLOCKS * ENDED_WEEKS * 7 - 1), async (store) => {
    await begin(store);
    await sayWhatTheyHave(store, { daysReliable: 4 });
    await store.putPriority({
      ...{ id: 'first', userId: LOCAL_USER_ID, kind: 'muscle', ref: 'chest', level: 'specialize' },
      ...{ horizonWeeks: 3, mesosHeld: 2, declaredAt: at('2026-06-01') },
    });
    for (let i = 0; i < ENDED_BLOCKS; i += 1) {
      const startsOn = addDays('2026-06-01', i * ENDED_WEEKS * 7);
      const size = { weeks: ENDED_WEEKS, done: ENDED_WEEKS };
      await putBlock(store, { id: `b${i + 1}`, at: i, startsOn, ...size });
    }
  });

export { BAR, BARBELL, HANDLES, LOGGED, PRESS, PULLDOWN };
