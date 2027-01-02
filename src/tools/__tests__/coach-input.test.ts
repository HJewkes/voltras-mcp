// What the coaching rules are told, read from a store (VW-1300). Every row is made up.

import { setCatalog } from '@voltras/workout-analytics';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { LiftHistory } from '../../coaching/types.js';
import { HISTORY_SEED_EXERCISES } from '../../exercises/history-seed-catalog.js';
import { SEED_CABLE_EXERCISES } from '../../exercises/seed-catalog.js';
import { openTestStore, type SessionStore } from '../../store/__tests__/open-test-store.js';
import { LOCAL_USER_ID } from '../../store/types.js';
import { readCoachInput } from '../coach-input.js';
import { confirmCard, liftedOn, storeOnlyState } from './coach-store.js';

const BAR = 'vts-squat';
const CABLE = 'cable-chest-press';
const DAY = '2026-03-04';

let store: SessionStore;

beforeAll(() => {
  setCatalog([...SEED_CABLE_EXERCISES, ...HISTORY_SEED_EXERCISES]);
});

beforeEach(() => {
  store = openTestStore();
});

afterEach(() => store.close());

const read = (before = '2026-03-09') =>
  readCoachInput(storeOnlyState(store), {
    today: '2026-03-06',
    nowIso: '2026-03-06T18:00:00.000Z',
    before,
    gear: null,
    avoid: null,
  });

const lift = async (id: string): Promise<LiftHistory | undefined> =>
  (await read()).lifts.find(({ exerciseId }) => exerciseId === id);

describe('a lift read for the rules', () => {
  it('reads two units on one bar as their total', async () => {
    await liftedOn(store, DAY, [{ exerciseId: BAR, lbs: [70, 70] }]);

    const found = await lift(BAR);

    expect(found).toMatchObject({ units: 'shared_bar' });
    expect(found?.sessions).toMatchObject([{ on: DAY, top: { lbs: 140, scale: 'bar_total' } }]);
  });

  it('gives no load for a bar when the other unit was not recorded', async () => {
    await liftedOn(store, DAY, [{ exerciseId: BAR, lbs: [70], coupling: 'rigid' }]);

    expect((await lift(BAR))?.sessions).toMatchObject([{ on: DAY, top: null }]);
  });

  it("reads one unit's setting as each unit", async () => {
    await confirmCard(store, CABLE, { units: 1, unitSlot: 'left' });
    await liftedOn(store, DAY, [{ exerciseId: CABLE, lbs: [45] }]);

    expect(await lift(CABLE)).toMatchObject({
      units: 'one_unit',
      sessions: [{ top: { lbs: 45, scale: 'each_unit' } }],
    });
  });

  it('leaves out test sets, a guest, warm-ups and sets cut short', async () => {
    await liftedOn(store, '2026-03-02', [{ exerciseId: CABLE, lbs: [90] }], 'test');
    await liftedOn(store, '2026-03-03', [{ exerciseId: CABLE, lbs: [80], lifter: 'Guest' }]);
    await liftedOn(store, '2026-03-04', [{ exerciseId: CABLE, lbs: [20], setPurpose: 'warmup' }]);
    await liftedOn(store, '2026-03-05', [{ exerciseId: CABLE, lbs: [70], partial: true }]);

    expect((await lift(CABLE))?.sessions).toEqual([
      { sessionId: 'training-2026-03-05', on: '2026-03-05', top: null, sets: [] },
    ]);
  });

  it('gives no load for a mode that has no set weight', async () => {
    await liftedOn(store, DAY, [{ exerciseId: CABLE, lbs: [45], trainingMode: 'Isokinetic' }]);

    expect((await lift(CABLE))?.sessions).toMatchObject([{ top: null }]);
  });
});

describe('what the lifter has and has not said', () => {
  it('keeps an unanswered question unanswered', async () => {
    const input = await read();

    expect(input).toMatchObject({ gear: null, avoid: null, tier: 'beginner', pastBlocks: [] });
    expect(input).not.toHaveProperty('daysReliable');
    expect(input).not.toHaveProperty('dietPhase');
  });

  it('reads the profile', async () => {
    await store.putTrainingProfile({
      userId: LOCAL_USER_ID,
      daysReliable: 4,
      updatedAt: '2026-03-01T12:00:00.000Z',
    });

    expect(await read()).toMatchObject({ daysReliable: 4 });
  });
});

describe('the blocks before', () => {
  async function block(id: string, startsOn: string, days: number, focus = 'strength') {
    await store.putTrainingProgram({ id: 'p', name: 'p', createdAt: '2026-01-01T12:00:00.000Z' });
    const orderIndex = Number(id.at(-1));
    await store.scaffoldTrainingWeeks(
      { id, programId: 'p', orderIndex, name: id, focus, weeksCount: 2 },
      [0, 1].map((n) => ({ id: `${id}-w${n}`, blockId: id, orderIndex: n, isDeload: n === 1 })),
      {
        blockId: id,
        startsOn,
        weeksCount: 2,
        skips: [],
        kind: 'planned',
        changedBy: 'user',
        declaredAt: '2026-01-01T12:00:00.000Z',
      },
    );
    for (let day = 0; day < days; day += 1) {
      const template = { id: `${id}-d${day}`, weekId: `${id}-w0`, name: 'day', orderIndex: day };
      await store.putWorkoutTemplate(template);
      await store.putPlannedExercise({
        id: `${id}-r${day}`,
        workoutTemplateId: template.id,
        exerciseId: CABLE,
        orderIndex: 0,
        targetSets: 3,
      });
    }
  }

  it('lists them oldest first, and leaves out the ones ahead and the empty ones', async () => {
    await block('b1', '2026-01-26', 3, 'deload');
    await block('b2', '2026-02-09', 0);
    await block('b3', '2026-02-23', 2);
    await block('b4', '2026-03-16', 4);

    const past = (await read('2026-03-30')).pastBlocks;

    expect(past).toMatchObject([
      { blockId: 'b1', light: true, trainingDays: 3, plannedDays: 3, doneDays: 0 },
      { blockId: 'b3', light: false, trainingDays: 2, hardWeeks: 1, hadEasyWeek: true },
    ]);
    expect(past[1]?.exerciseIds).toEqual([CABLE]);
  });
});
