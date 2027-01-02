// A small made-up plan and log in a scratch store: one four-week block in its third week, three days
// a week, and a lift for each thing a load can count.

import { rep } from '../../../../docs/personas/rep.js';
import { HISTORY_SEED_EXERCISES } from '../../../../exercises/history-seed-catalog.js';
import { SEED_CABLE_EXERCISES } from '../../../../exercises/seed-catalog.js';
import type { Exercise } from '../../../../exercises/exercise-service.js';
import { openTestStore } from '../../../../store/__tests__/open-test-store.js';
import {
  LOCAL_USER_ID,
  type SessionStore,
  type StoredPlannedExercise,
  type StoredSet,
} from '../../../../store/types.js';
import { addDays } from '../../dates.js';

/** A Wednesday, in the block's third week. */
export const TODAY = '2026-10-14';
export const BLOCK_START = '2026-09-28';

export const BAR = 'vts-bench-press';
export const HANDLES = 'cable-row';
export const NO_CARD = 'cable-lateral-raise';
export const BARBELL = 'barbell-back-squat';
export const DUMBBELLS = 'dumbbell-bench-press';

const CATALOG = new Map(
  ([...SEED_CABLE_EXERCISES, ...HISTORY_SEED_EXERCISES] as unknown as Exercise[]).map((one) => [
    one.id,
    one,
  ]),
);
export const exercises = { getById: (id: string): Exercise | undefined => CATALOG.get(id) };

export const at = (on: string, time = '17:00'): string => `${on}T${time}:00.000Z`;
export const nowOn = (on: string) => (): Date => new Date(at(on, '15:00'));

export async function putCard(
  store: SessionStore,
  exerciseId: string,
  coupling: 'rigid' | 'independent',
): Promise<void> {
  await store.putExerciseSetup({
    id: `card-${exerciseId}`,
    userId: LOCAL_USER_ID,
    exerciseId,
    setCount: 0,
    createdAt: at(BLOCK_START),
    updatedAt: at(BLOCK_START),
    confirmedAt: at(BLOCK_START),
    card: { coupling },
  } as unknown as Parameters<SessionStore['putExerciseSetup']>[0]);
}

export type Row = Partial<StoredPlannedExercise> & { readonly exerciseId: string };

/** `label`: null gives the day no date. */
export async function putDay(
  store: SessionStore,
  { id, weekId, name, label }: { id: string; weekId: string; name: string; label: string | null },
  rows: readonly Row[],
): Promise<void> {
  const orderIndex = ['mon', 'wed', 'fri'].findIndex((day) => id.endsWith(day));
  const dayLabel = label === null ? {} : { dayLabel: label };
  await store.putWorkoutTemplate({ id, weekId, name, orderIndex, ...dayLabel });
  for (const [i, row] of rows.entries()) {
    await store.putPlannedExercise({
      id: `${id}-${i + 1}`,
      workoutTemplateId: id,
      orderIndex: i,
      targetSets: 3,
      targetRepsLow: 6,
      targetRepsHigh: 10,
      restSec: 120,
      ...row,
    });
  }
}

const repRows = (setId: string, count: number): StoredSet['reps'] =>
  Array.from({ length: count }, (_, i) => rep(setId, i, 0.5));

export interface Done {
  readonly exerciseId: string;
  readonly reps: readonly number[];
  readonly lbs?: number;
  readonly set?: Partial<StoredSet>;
}

/** One session with its sets, linked to `dayId` when there is one. */
export async function putSession(
  store: SessionStore,
  { id, on, dayId, time = '17:00' }: { id: string; on: string; dayId?: string; time?: string },
  done: readonly Done[],
): Promise<void> {
  const startedAt = at(on, time);
  const minute = (n: number): string => new Date(Date.parse(startedAt) + n * 60_000).toISOString();
  const endedAt = minute(60);
  await store.putSession({ id, startedAt, endedAt, kind: 'training' });
  let n = 0;
  for (const { exerciseId, reps, lbs, set } of done) {
    for (const count of reps) {
      n += 1;
      await store.putSet({
        id: `${id}-set-${n}`,
        sessionId: id,
        userId: LOCAL_USER_ID,
        exerciseId,
        startedAt: minute(n * 3),
        endedAt: minute(n * 3 + 1),
        partial: false,
        purposeStated: true,
        setPurpose: 'working',
        ...(set?.capture === 'logged'
          ? { loggedReps: count, reps: [] }
          : { firmwareRepCount: count, reps: repRows(`${id}-set-${n}`, count) }),
        ...(lbs === undefined ? {} : { weightLbs: lbs }),
        ...set,
      });
    }
  }
  if (dayId === undefined) return;
  const assignedAt = startedAt;
  await store.putProgramAssignment({
    id: `${id}-link`,
    sessionId: id,
    workoutTemplateId: dayId,
    assignedAt,
  });
}

export const LOGGED = { capture: 'logged' } as const;

/** One bar on two units: each side logs its own session at half the total. */
export async function putBarSession(
  store: SessionStore,
  { id, on, dayId }: { id: string; on: string; dayId?: string },
  { total, reps }: { total: number; reps: readonly number[] },
): Promise<void> {
  for (const side of ['left', 'right'] as const) {
    for (const [i, count] of reps.entries()) {
      const sessionId = `${id}-${side}`;
      if (i === 0) {
        await putSession(
          store,
          { id: sessionId, on, ...(dayId === undefined ? {} : { dayId }) },
          [],
        );
      }
      const startedAt = at(on, `17:${10 + i * 3}`);
      await store.putSet({
        ...{
          id: `${sessionId}-${i}`,
          sessionId,
          exerciseId: BAR,
          side,
          startedAt,
          userId: LOCAL_USER_ID,
        },
        endedAt: at(on, `17:${11 + i * 3}`),
        ...{
          partial: false,
          reps: repRows(`${sessionId}-${i}`, count),
          firmwareRepCount: count,
          weightLbs: total / 2,
        },
        ...{ coupling: 'rigid', bilateralGroupId: `${id}-${i}`, setPurpose: 'working' },
      });
    }
  }
}

const SQUAT: Row = { exerciseId: BARBELL, targetWeightLbs: 185 };
const ROW: Row = { exerciseId: HANDLES, targetWeightLbs: 70, targetWeightScale: 'each_unit' };
const PRESS: Row = { exerciseId: BAR, targetWeightLbs: 140, targetWeightScale: 'bar_total' };
/** An old row: nobody wrote down what 20 counts. */
const OLD: Row = { exerciseId: NO_CARD, targetWeightLbs: 20 };
const UNSET: Row = { exerciseId: DUMBBELLS };

/** Weeks 1 to 4, the last one easy. Monday of week 3 was missed. */
export async function madeUpStore(): Promise<SessionStore> {
  const store = openTestStore();
  await fillMadeUpStore(store);
  return store;
}

export async function fillMadeUpStore(store: SessionStore): Promise<void> {
  await putCard(store, HANDLES, 'independent');
  const createdAt = at(BLOCK_START, '08:00');
  await store.putTrainingProgram({ id: 'program', name: 'Made up', createdAt });
  const block = { id: 'block-1', programId: 'program', orderIndex: 0, name: 'Base', weeksCount: 4 };
  await store.putTrainingBlock({ ...block, focus: 'hypertrophy' });
  await store.appendBlockSchedule({
    ...{ blockId: 'block-1', startsOn: BLOCK_START, weeksCount: 4, skips: [] },
    ...{ kind: 'planned', changedBy: 'user', declaredAt: createdAt },
  });
  for (let week = 0; week < 4; week++) {
    const weekId = `week-${week + 1}`;
    await store.putTrainingWeek({
      ...{ id: weekId, blockId: 'block-1', orderIndex: week, isDeload: week === 3 },
    });
    const day = (key: string, name: string, label: string) => ({
      ...{ id: `${weekId}-${key}`, weekId, name, label },
    });
    await putDay(store, day('mon', 'Legs', 'Monday'), [SQUAT]);
    await putDay(store, day('wed', 'Push', 'Wednesday'), [PRESS, OLD, UNSET]);
    await putDay(store, day('fri', 'Pull', 'Friday'), [ROW]);
  }
  for (const week of [0, 1]) {
    const monday = addDays(BLOCK_START, week * 7);
    const dayId = (key: string): string => `week-${week + 1}-${key}`;
    await putSession(store, { id: `legs-${week}`, on: monday, dayId: dayId('mon') }, [
      {
        ...{ exerciseId: BARBELL, lbs: 180 + week * 5, reps: [8, 8, 8] },
        set: { ...LOGGED, loadBasis: 'bar_and_plates', statedRir: 2 },
      },
    ]);
    const wednesday = addDays(monday, 2);
    const press = { total: 130 + week * 4, reps: [10, 9, 8] };
    await putBarSession(store, { id: `push-${week}`, on: wednesday, dayId: dayId('wed') }, press);
    await putSession(store, { id: `pull-${week}`, on: addDays(monday, 4), dayId: dayId('fri') }, [
      { exerciseId: HANDLES, lbs: 65, reps: [12, 11], set: { coupling: 'independent' } },
    ]);
  }
}
