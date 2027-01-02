// @vitest-environment happy-dom
//
// What a dumbbell weight counts, in the plan builder (VW-1298): the page over the real plan API and
// a scratch store. A wrong answer doubles or halves what a person lifts.
//
// MUTATIONS (spa-load-basis-dom.test.mutations.json).

import { setCatalog } from '@voltras/workout-analytics';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ExerciseService } from '../../exercises/exercise-service.js';
import { HISTORY_SEED_EXERCISES } from '../../exercises/history-seed-catalog.js';
import { SEED_CABLE_EXERCISES } from '../../exercises/seed-catalog.js';
import { openTestStore, type SessionStore } from '../../store/__tests__/open-test-store.js';
import type { StoredPlannedExercise } from '../../store/types.js';
import { answerLoadBasis, fetchPlanTree, updatePlannedExercise } from '../plan-api.js';
import { forgetWriteToken } from '../spa/api-client.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// See spa-stop-line-dom.test.ts: the store reads `localStorage` at import.
vi.hoisted(() => {
  if (typeof globalThis.localStorage?.getItem === 'function') return;
  const storage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });
});

const { PlanBuilderPage } = await import('../spa/planner/PlanBuilderPage.js');

const PRESS = 'dumbbell-bench-press';
const NAME = 'Dumbbell Bench Press';
const CABLE = 'cable-chest-press';
const AT = '2026-03-02T12:00:00.000Z';

let store: SessionStore;
let root: Root;
let bodies: Record<string, unknown>[];

async function plan(id: string, fields: Partial<StoredPlannedExercise>): Promise<void> {
  const workoutTemplateId = id.startsWith('b') ? 'later' : 'now';
  const row = { id, workoutTemplateId, exerciseId: PRESS, orderIndex: Number(id.slice(1)) };
  await store.putPlannedExercise({ ...row, targetSets: 3, targetWeightLbs: 100, ...fields });
}

/** The server's three routes this page needs, over the scratch store. */
async function serve(url: string, init: RequestInit = {}): Promise<Response> {
  const exercises = new ExerciseService();
  const units = { store, exercises };
  if (url === '/api/bootstrap') return Response.json({ token: 'tok' });
  if (url.startsWith('/api/exercises')) return Response.json({ exercises: [] });
  if (url.startsWith('/api/plan-tree')) {
    return Response.json(
      await fetchPlanTree(store, units, (id) => exercises.getById(id)?.name, { programId: 'p' }),
    );
  }
  const body = JSON.parse(init.body as string) as Record<string, unknown>;
  bodies.push(body);
  if (url === '/api/plan/load-basis')
    return Response.json(await answerLoadBasis(store, units, body));
  const id = url.split('/').pop()!;
  return Response.json(await updatePlannedExercise(store, units, id, body));
}

const settle = (): Promise<void> =>
  act(async () => void (await new Promise((resolve) => setTimeout(resolve, 450))));
const named = (label: string): HTMLElement | null =>
  document.querySelector(`[aria-label="${label}"]`);
async function press(label: string): Promise<void> {
  const found = named(label);
  if (found === null) throw new Error(`nothing is called ${label}`);
  await act(async () => found.click());
  await settle();
}
async function type(label: string, value: string): Promise<void> {
  const input = named(label) as HTMLInputElement;
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    setValue.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const basisOf = async (...ids: string[]) =>
  Promise.all(ids.map(async (id) => (await store.getPlannedExercise(id))?.targetLoadBasis));

async function mount(): Promise<void> {
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById('root') as HTMLElement);
  await act(async () => root.render(createElement(PlanBuilderPage)));
  await settle();
}

beforeAll(() => setCatalog([...SEED_CABLE_EXERCISES, ...HISTORY_SEED_EXERCISES]));
beforeEach(async () => {
  bodies = [];
  store = openTestStore();
  await store.putTrainingProgram({ id: 'p', name: 'p', createdAt: AT });
  const block = { id: 'b', programId: 'p', orderIndex: 0, name: 'b', weeksCount: 1 };
  await store.putTrainingBlock(block);
  await store.putTrainingWeek({ id: 'w', blockId: 'b', orderIndex: 0, isDeload: false });
  await store.putWorkoutTemplate({ id: 'now', weekId: 'w', name: 'now', orderIndex: 0 });
  await store.putWorkoutTemplate({ id: 'later', weekId: 'w', name: 'later', orderIndex: 1 });
  forgetWriteToken();
  vi.stubGlobal('fetch', serve);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
  await store.close();
});

describe('a weight that does not say what it counts', () => {
  it('is answered in one tap, then for the lift in the whole plan, and undone at once', async () => {
    await plan('a0', {});
    await plan('b0', {});
    await plan('b1', {});
    await plan('b2', { targetLoadBasis: 'dumbbell_each' });
    await mount();
    expect(document.body.textContent).toContain('each or pair?');
    expect(bodies).toEqual([]);

    await press(`Pair, weight for ${NAME}`);
    expect(await basisOf('a0', 'b0', 'b1')).toEqual(['dumbbell_pair', undefined, undefined]);

    await press(`Same for 2 more of ${NAME}`);
    const pair = 'dumbbell_pair';
    expect(await basisOf('a0', 'b0', 'b1', 'b2')).toEqual([pair, pair, pair, 'dumbbell_each']);
    expect(named(`Same for 2 more of ${NAME}`)).toBeNull();

    await press(`Undo what the weight counts for ${NAME}`);
    expect(await basisOf('a0', 'b0', 'b1', 'b2')).toEqual([
      ...[undefined, undefined, undefined],
      'dumbbell_each',
    ]);
    expect(named(`Pair, weight for ${NAME}`)).not.toBeNull();
  });
});

describe('the choice beside the weight', () => {
  const choice = `What the weight counts for ${NAME}`;

  it('stays as it was when only the weight changes', async () => {
    await plan('a0', { targetLoadBasis: 'dumbbell_pair' });
    await mount();
    await type(`Weight in pounds for ${NAME}`, '110');
    await press(`Save targets for ${NAME}`);

    expect(bodies.at(-1)).not.toHaveProperty('targetLoadBasis');
    expect(await store.getPlannedExercise('a0')).toMatchObject({
      targetWeightLbs: 110,
      targetLoadBasis: 'dumbbell_pair',
    });
  });

  it('is saved with a first weight', async () => {
    await plan('a0', { targetWeightLbs: undefined });
    await mount();
    await type(`Weight in pounds for ${NAME}`, '50');
    await press(`Each, weight for ${NAME}`);
    expect(await basisOf('a0')).toEqual([undefined]);
    await press(`Save targets for ${NAME}`);

    expect(await store.getPlannedExercise('a0')).toMatchObject({
      targetWeightLbs: 50,
      targetLoadBasis: 'dumbbell_each',
    });
  });

  it('is not there for a lift done on the units', async () => {
    await plan('a0', { exerciseId: CABLE });
    await plan('a1', {});
    await mount();
    await type(`Weight in pounds for ${NAME}`, '50');

    expect(named(choice)).not.toBeNull();
    expect(document.querySelectorAll('[role="group"][aria-label^="What the"]')).toHaveLength(1);
  });
});
