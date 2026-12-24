// VW-1106: a goal on a shared bar is compared with history at the scale it was set at.
//
// A target set before history read the bar at its total holds one unit's load. Its progress
// is read at one unit's load, so it does not jump to met or beyond. One whose start set no
// longer shows its scale has no verdict. A new target is set at the total and says so.
// Real sqlite stores seeded through the preview seed; every number is synthetic.
//
// MUTATION CONTROL: see the sibling `.mutations.json`.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { BAR_TOTAL_NOTE } from '../../analytics/bar-goal-scale.js';
import {
  goalPreviewState,
  seedGoalPreview,
  GOAL_PREVIEW_EXERCISE,
} from '../../docs/preview-seeds.js';
import { loadSeedCatalog } from '../../exercises/__tests__/load-seed-catalog.js';
import type { ServerState } from '../../state/server-state.js';
import { pairEveryStoredSet, pairRows, putRows } from '../../store/__tests__/fixtures/bar-pairs.js';
import {
  openTestStore,
  removeTestStoreDirs,
  type SessionStore,
} from '../../store/__tests__/open-test-store.js';
import { LOCAL_USER_ID } from '../../store/types.js';
import { deriveTargetInFrame, readDerivationContext } from '../../tools/goal-derivation.js';
import { previewTargets } from '../../tools/goal-tools.js';
import { fetchGoalProgressViews } from '../goal-progress-api.js';
import { BAR_SCALE_UNRESOLVED_BASIS, type GoalProgressView } from '../read-models/goal-progress.js';

const SEED_TIMEOUT_MS = 20_000;

beforeAll(loadSeedCatalog);
afterEach(removeTestStoreDirs);

function openStore(): SessionStore {
  return openTestStore({ tempPrefix: 'vmcp-goal-bar-scale-' });
}

async function viewFor(store: SessionStore, now: Date): Promise<GoalProgressView> {
  const [priority] = await store.listPriorities(LOCAL_USER_ID);
  const [view] = await fetchGoalProgressViews(store, priority!, now);
  return view!;
}

/** Seed an on-track goal, then make every set of its lift one unit of a rigid bar. */
async function seedBarGoal(store: SessionStore, now: Date, loneStart = false): Promise<void> {
  await seedGoalPreview(store, goalPreviewState('on_track'), now);
  const partners = await pairEveryStoredSet(store, GOAL_PREVIEW_EXERCISE.id, 'rigid');
  if (!loneStart) return;
  const [priority] = await store.listPriorities(LOCAL_USER_ID);
  const [target] = await store.listGoalTargets({ priorityId: priority!.id });
  const startPartner = partners.find((row) => row.endedAt === target!.startMeasuredAt);
  await store.putSet({ ...startPartner!, bilateralGroupId: `moved-${startPartner!.id}` });
}

describe('a goal set at one unit load on a shared bar (VW-1106)', () => {
  it(
    'keeps its verdict and reads its progress at one unit load',
    async () => {
      const store = openStore();
      const now = new Date();
      await seedBarGoal(store, now);

      const view = await viewFor(store, now);

      expect(view.status).toBe('on_track');
      expect(view.actuals.at(-1)?.value).toBe(106);
      store.close();
    },
    SEED_TIMEOUT_MS,
  );

  it(
    'gives no verdict, no best and no miss when the start set no longer shows its scale',
    async () => {
      const store = openStore();
      const now = new Date();
      await seedBarGoal(store, now, true);

      const view = await viewFor(store, now);

      expect(view.status).toBe('calibrating');
      expect(view.statusBasis).toBe(BAR_SCALE_UNRESOLVED_BASIS);
      expect(view.actuals).toEqual([]);
      expect(view.praise).toBeUndefined();
      expect(view.mesoMilestone.state).toBe('upcoming');
      store.close();
    },
    SEED_TIMEOUT_MS,
  );
});

/** A program whose second block is the priority's, so one mesocycle is complete. */
async function giveThePriorityACompletedMeso(store: SessionStore): Promise<void> {
  await store.putTrainingProgram({
    id: 'prog',
    name: 'Program',
    createdAt: new Date().toISOString(),
  });
  for (const orderIndex of [0, 1]) {
    await store.putTrainingBlock({
      id: `block-${orderIndex}`,
      programId: 'prog',
      orderIndex,
      name: `Block ${orderIndex}`,
      weeksCount: 8,
    });
  }
  const [priority] = await store.listPriorities(LOCAL_USER_ID);
  await store.putPriority({ ...priority!, blockId: 'block-1' });
}

async function framedBand(store: SessionStore): Promise<unknown> {
  const [priority] = await store.listPriorities(LOCAL_USER_ID);
  const [target] = await store.listGoalTargets({ priorityId: priority!.id });
  const context = await readDerivationContext({ store }, priority!);
  const framed = await deriveTargetInFrame({ store }, context, target!);
  if (!('band' in framed)) throw new Error('expected a band');
  return framed.band;
}

describe('the band of a goal set at one unit load (VW-1106)', () => {
  it(
    'keeps its own slope at one unit load once its sets become a shared bar',
    async () => {
      const store = openStore();
      const now = new Date();
      await seedGoalPreview(
        store,
        {
          name: 'on_track',
          expectedStatus: 'on_track',
          summary: 'Six steady weeks.',
          weeklyLoadsLbs: [100, 112, 118, 131, 139, 152],
          targetStartWeeksAgo: 5,
        },
        now,
      );
      await giveThePriorityACompletedMeso(store);
      const before = await framedBand(store);

      await pairEveryStoredSet(store, GOAL_PREVIEW_EXERCISE.id, 'rigid');

      expect(before).toMatchObject({ basis: 'own_slope' });
      expect(await framedBand(store)).toEqual(before);
      store.close();
    },
    SEED_TIMEOUT_MS,
  );
});

describe('a new goal on a shared bar (VW-1106)', () => {
  it(
    'starts at the total on the bar and says the loads are totals',
    async () => {
      const store = openStore();
      const catalog = [{ id: 'vts-squat', name: 'VTS Squat', muscleGroups: ['quadriceps'] }];
      const state = {
        store,
        slots: new Map(),
        exercises: {
          list: () => catalog,
          getById: (id: string) => catalog.find((e) => e.id === id),
        },
      } as unknown as ServerState;
      const day = (back: number): string => new Date(Date.now() - back * 86_400_000).toISOString();
      await putRows(
        store,
        [21, 14, 7].flatMap((back) =>
          pairRows({ key: `d${back}`, startedAt: day(back), coupling: 'rigid' }),
        ),
      );
      const priority = await store.putPriority({
        id: 'prio-bar',
        userId: LOCAL_USER_ID,
        horizonWeeks: 6,
        kind: 'lift',
        ref: 'vts-squat',
        level: 'specialize',
        declaredAt: day(28),
        mesosHeld: 0,
      });

      const preview = await previewTargets(state, priority);

      const leg = preview.legs.find((entry) => entry.entry.metric === 'top_load_at_reps');
      expect(leg?.entry.startValue).toBe(80);
      expect(leg?.entry.notes).toContain(BAR_TOTAL_NOTE);
      store.close();
    },
    SEED_TIMEOUT_MS,
  );
});
