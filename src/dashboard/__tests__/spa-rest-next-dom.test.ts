// @vitest-environment happy-dom
//
// What the rest screen says comes next, on the real app: `main.tsx` mounted with synthetic
// snapshots and a stand-in server.
//
// MUTATION CONTROL: `spa-rest-next-dom.test.mutations.json`.

import { act } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { PrescriptionView, Snapshot } from '../spa/adapter.js';
import { OFFER, rest, unit } from '../spa/control/__tests__/load-card-fixture.js';
import type * as Lock from '../spa/control/control-lock.js';
import type * as Taps from '../spa/control/load-taps.js';
import type * as WorkoutTaps from '../spa/control/workout-taps.js';
import type * as Store from '../spa/store.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Node 25 ships its own global `localStorage`, unusable without a file flag, and it
// shadows the DOM one; the store reads it at import, so this runs before any import.
vi.hoisted(() => {
  if (typeof globalThis.localStorage?.getItem === 'function') return;
  const storage = { getItem: () => null, setItem: () => undefined };
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });
});

let store: typeof Store.dashboardStore;
let taps: typeof Taps;
let lock: typeof Lock;
let workoutTaps: typeof WorkoutTaps;
/** Every command posted. */
let sent: { path: string; body: Record<string, unknown> }[] = [];
let served: Snapshot;

function serve(url: string, init?: RequestInit): Promise<Response> {
  if (url === '/api/bootstrap') return Promise.resolve(Response.json({ token: 't' }));
  if (url === '/api/snapshot') return Promise.resolve(Response.json(served));
  if (init?.method !== 'POST') return Promise.reject(new Error('gone'));
  sent.push({
    path: url.slice('/api/control/'.length),
    body: JSON.parse(String(init.body)) as Record<string, unknown>,
  });
  return Promise.resolve(Response.json({ outcome: 'failed', error: 'load_changed' }));
}

const TIMER = {
  seconds: 90,
  source: 'explicit_plan',
  intent: null,
  prevRepsToThreshold: null,
  currRepsToThreshold: null,
  extensionSeconds: 0,
  restId: 'set-1',
  elapsedMs: 1000,
  addedSeconds: 0,
  skipped: false,
} as const;
const DONE = {
  active: null,
  completed: [
    {
      set: { setId: 'set-1', reps: [], repCount: 8, setPurpose: 'working' as const },
      device: { connected: true, weightLbs: 35 },
    },
  ],
};
/** A rest after one set of Cable Squat, with Cable Row planned after it. */
const resting = (over: Partial<Snapshot> = {}): Snapshot =>
  rest({
    devices: [{ ...unit('left', 35), sets: DONE }],
    sets: DONE,
    unitCoupling: undefined,
    offeredLoad: { ...OFFER, slots: ['left'] },
    nextExercise: { id: 'cable-row', name: 'Cable Row' },
    rest: TIMER,
    ...over,
  });
const planOf = (sets: number): PrescriptionView => ({
  sets,
  repsLow: 8,
  weightLbs: 40,
  exercises: [
    {
      exerciseId: 'cable-squat',
      name: 'Cable Squat',
      order: 0,
      active: true,
      sets,
      repsLow: 8,
      weightLbs: 40,
    },
    {
      exerciseId: 'cable-row',
      name: 'Cable Row',
      order: 1,
      active: false,
      sets: 3,
      repsLow: 8,
      weightLbs: 80,
      weightReading: { counts: 'total', eachLbs: 40 },
    },
  ],
});

async function show(snapshot: Snapshot): Promise<void> {
  served = snapshot;
  await act(async () => store.getState().applySnapshot(snapshot, Date.now()));
}
async function showRest(plannedSets: number, over: Partial<Snapshot> = {}): Promise<void> {
  await act(async () => store.getState().applyHistorical({ prescription: planOf(plannedSets) }));
  await show(resting(over));
}

const find = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const text = (id: string) => find(id)?.textContent ?? null;
const button = (label: string) =>
  document.querySelector<HTMLElement>(
    `[role="button"][aria-label="${label}"], button[aria-label="${label}"]`,
  );
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

function useDevice(width: number, height: number): void {
  vi.stubGlobal('screen', { width, height });
  window.matchMedia = ((query: string) => ({
    matches: query.includes('coarse') || width <= Number(/max-width: (\d+)/.exec(query)?.[1] ?? 0),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as unknown as typeof window.matchMedia;
}
async function holdUnlock(): Promise<void> {
  const target = document.querySelector('[data-testid="next-lift-card"] [aria-label^="Unlock"]')!;
  const down = new PointerEvent('pointerdown', { bubbles: true, isPrimary: true });
  await act(async () => void target.dispatchEvent(down));
  await pass(1000);
}

const HINT = 'Tap Next exercise to set its weight.';

beforeAll(async () => {
  vi.stubGlobal('fetch', serve);
  useDevice(1180, 820);
  document.body.innerHTML = '<div id="root"></div>';
  served = resting();
  ({ dashboardStore: store } = await import('../spa/store.js'));
  taps = await import('../spa/control/load-taps.js');
  lock = await import('../spa/control/control-lock.js');
  workoutTaps = await import('../spa/control/workout-taps.js');
  // The app's own 2 s poll goes on a clock that never moves.
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  await act(async () => void (await import('../spa/main.js')));
  vi.useRealTimers();
}, 30_000);
afterAll(() => {
  vi.unstubAllGlobals();
});

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  sent = [];
  useDevice(1180, 820);
  await act(async () => {
    lock.lock();
    workoutTaps.workoutStore.setState(workoutTaps.workoutStore.getInitialState());
    taps.loadStore.setState(taps.loadStore.getInitialState());
    store.getState().applyHistorical({ prescription: null });
  });
});
afterEach(() => vi.useRealTimers());

describe('a rest before another set of the same lift', () => {
  it('leaves the load to the card', async () => {
    await showRest(3);
    expect(text('rest-countdown')).toContain('Next: Cable Squat, set 2 of 3Rest');
    expect(text('load-card')).toContain('Planned40lb');
    expect(text('rest-countdown')).not.toContain(HINT);
  });

  it('gives the planned load where there is no card', async () => {
    await showRest(3, { control: 'workout' });
    expect(find('load-card')).toBeNull();
    expect(text('rest-countdown')).toContain('Next: Cable Squat, set 2 of 33 × 8 @ 40 lbRest');
  });
});

describe('a rest before a new lift', () => {
  const BAR: Partial<Snapshot> = {
    devices: [unit('left', 35), unit('right', 35)].map((held) => ({ ...held, sets: DONE })),
    unitCoupling: 'rigid',
  };
  const NEXT = 'Next: Cable Row, set 1 of 33 × 8 @ 80 lb total (40 each)';

  it('has no load card, and says how to set the weight', async () => {
    await showRest(1);
    expect(find('load-card')).toBeNull();
    expect(button('+5')).toBeNull();
    expect(text('rest-countdown')).toContain(NEXT + HINT);
    // The list beside it has the button.
    expect(find('next-lift-card')).toBeNull();
  });

  it.each([
    ['the page may not set a load', { control: 'workout' } as const],
    ['there is no Next exercise button', { nextExercise: null }],
  ])('says nothing about the weight when %s', async (_name, over) => {
    await showRest(1, over);
    expect(text('rest-countdown')).toContain(NEXT);
    expect(text('rest-countdown')).not.toContain(HINT);
  });

  it('keeps the load card when there is no Next exercise button', async () => {
    await showRest(1, { nextExercise: null });
    expect(find('load-card')).not.toBeNull();
  });

  it('has the load of the bar in hand in the header, not the plan', async () => {
    await showRest(1, BAR);
    expect(find('load-card')).toBeNull();
    expect(text('exercise-header')).toContain('35 + 35 lbs');
  });

  it('says when the new lift has no planned load', async () => {
    const plan = planOf(1);
    const [squat, row] = plan.exercises!;
    const exercises = [squat, { ...row, weightLbs: undefined, weightReading: undefined }];
    await act(async () =>
      store.getState().applyHistorical({ prescription: { ...plan, exercises } }),
    );
    await show(resting());
    expect(text('rest-countdown')).toContain('3 × 8 @ — lbNo planned load');
  });

  it('keeps "Do not lift" up', async () => {
    await showRest(3);
    await act(async () => button('Apply')!.click());
    await pass(0);
    expect(find('load-unconfirmed')).not.toBeNull();
    await showRest(1);
    expect(find('load-unconfirmed')).not.toBeNull();
    expect(text('rest-countdown')).not.toContain(HINT);
  });
});

const SQUAT = planOf(1).exercises![0]!;
const ROW = planOf(1).exercises![1]!;
const PRESS = {
  ...SQUAT,
  exerciseId: 'dumbbell-press',
  name: 'Dumbbell Press',
  active: false,
  sets: 4,
  weightLbs: 50,
};
type Lift = typeof SQUAT;
type Purpose = 'working' | 'warmup' | 'probe' | 'technique';

interface Step {
  /** The lifts of the finished sets, in the order they were done. */
  log: (Lift | [Lift, Purpose])[];
  /** The lift the session is on. */
  on?: Lift;
  /** The lift the server's Next exercise button goes to; null where it refuses. */
  offered?: Lift | null;
}
/** A rest in a workout with these rows. */
async function showPlan(rows: Lift[], { log, on = SQUAT, offered = ROW }: Step): Promise<void> {
  const exercises = rows.map((row, order) => ({
    ...row,
    order,
    active: row.exerciseId === on.exerciseId,
  }));
  const completed = log.map((entry, i) => {
    const [lift, setPurpose] = Array.isArray(entry) ? entry : [entry, 'working' as const];
    const { device, set } = DONE.completed[0]!;
    const { exerciseId, name: exerciseName } = lift;
    return { device, exerciseId, exerciseName, set: { ...set, setId: `set-${i}`, setPurpose } };
  });
  const sets = { ...DONE, completed };
  const { sets: count } = exercises.find((row) => row.active)!;
  const prescription = { ...planOf(1), sets: count, exercises };
  await act(async () => store.getState().applyHistorical({ prescription }));
  await show(
    resting({
      sets,
      devices: [{ ...unit('left', 35), sets }],
      session: { sessionId: 'sess-1', exerciseName: on.name },
      nextExercise: offered && { id: offered.exerciseId!, name: offered.name },
    }),
  );
}
const restText = () => text('rest-countdown');
const isToldToMove = () => restText()!.includes(HINT) || find('next-lift-card') !== null;

describe.each([
  ['an iPad', 1180, 820],
  ['a phone', 390, 844],
] as const)('the place in the plan, on %s', (_name, w, h) => {
  beforeEach(() => useDevice(w, h));
  const SQUAT_3 = { ...SQUAT, sets: 3 };

  it('does not pair a free-weight lift with the button for a later one', async () => {
    await showPlan([SQUAT, PRESS, ROW], { log: [SQUAT] });
    expect(restText()).toContain('Next: Dumbbell Press, set 1 of 44 × 8 @ 50 lb');
    expect(isToldToMove()).toBe(false);
    expect(find('load-card')).not.toBeNull();
  });

  it.each(['warmup', 'probe', 'technique'] as const)(
    'does not count a %s set as a planned one',
    async (purpose) => {
      const early: Step['log'] = [
        [SQUAT, purpose],
        [SQUAT, purpose],
      ];
      await showPlan([SQUAT, ROW], { log: early });
      expect(restText()).toContain('Next: Cable Squat, set 1 of 1');
      expect(find('load-card')).not.toBeNull();
      expect(isToldToMove()).toBe(false);

      await showPlan([SQUAT_3, ROW], { log: [...early, SQUAT] });
      expect(restText()).toContain('Next: Cable Squat, set 2 of 3');
      expect(find('load-card')).not.toBeNull();
      expect(isToldToMove()).toBe(false);
    },
  );

  // Every rest of two workouts with a lift planned twice. The server refuses a next exercise
  // where the lift's two rows lead to different ones.
  const AROUND = [SQUAT, ROW, SQUAT_3];
  const TOGETHER = [SQUAT, SQUAT_3, ROW];
  const rows3 = [ROW, ROW, ROW];
  const onSquat = { on: SQUAT, offered: null };
  const onRow = { on: ROW, offered: SQUAT };
  const place = (lift: Lift, set: number, sets: number) =>
    `Next: ${lift.name}, set ${set} of ${sets}`;
  const STEPS: [string, Lift[], Step, string | null, 'stay' | 'move'][] = [
    ['the 1st squat', AROUND, { ...onSquat, log: [SQUAT] }, place(ROW, 1, 3), 'stay'],
    ['the move to the rows', AROUND, { ...onRow, log: [SQUAT] }, place(ROW, 1, 3), 'stay'],
    ['the 1st row', AROUND, { ...onRow, log: [SQUAT, ROW] }, place(ROW, 2, 3), 'stay'],
    ['the last row', AROUND, { ...onRow, log: [SQUAT, ...rows3] }, place(SQUAT, 1, 3), 'move'],
    ['the move back', AROUND, { ...onSquat, log: [SQUAT, ...rows3] }, place(SQUAT, 1, 3), 'stay'],
    ['an early move back', AROUND, { ...onSquat, log: [SQUAT, ROW] }, place(SQUAT, 1, 3), 'stay'],
    [
      'the 2nd squat',
      AROUND,
      { ...onSquat, log: [SQUAT, ...rows3, SQUAT] },
      place(SQUAT, 2, 3),
      'stay',
    ],
    [
      'the last squat',
      AROUND,
      { ...onSquat, log: [SQUAT, ...rows3, SQUAT, SQUAT, SQUAT] },
      null,
      'stay',
    ],
    ['the 1st squat of two rows', TOGETHER, { log: [SQUAT] }, place(SQUAT, 1, 3), 'stay'],
    ['the 2nd squat of two rows', TOGETHER, { log: [SQUAT, SQUAT] }, place(SQUAT, 2, 3), 'stay'],
    [
      'the last squat of two rows',
      TOGETHER,
      { log: [SQUAT, SQUAT, SQUAT, SQUAT] },
      place(ROW, 1, 3),
      'move',
    ],
    [
      'a move back to a finished lift',
      [SQUAT, ROW],
      { log: [SQUAT, [ROW, 'warmup']] },
      null,
      'stay',
    ],
    ['a lift left out', [PRESS, SQUAT, ROW], { log: [SQUAT] }, place(ROW, 1, 3), 'move'],
    [
      'a lift done early',
      [SQUAT, ROW, PRESS],
      { log: [...rows3, SQUAT] },
      place(PRESS, 1, 4),
      'stay',
    ],
  ];
  it.each(STEPS)('is right after %s', async (_step, rows, step, line, way) => {
    await showPlan(rows, step);
    if (line === null) expect(restText()).not.toContain('Next:');
    else expect(restText()).toContain(line);
    expect(find('load-card') === null).toBe(way === 'move');
    expect(isToldToMove()).toBe(way === 'move');
  });
});

it('does not count a warm-up of a lift that copies last time', async () => {
  const prescription = { ...planOf(3), source: 'derived' as const, exercises: undefined };
  await act(async () => store.getState().applyHistorical({ prescription }));
  const { device, set } = DONE.completed[0]!;
  const warmup = { device, set: { ...set, setPurpose: 'warmup' as const } };
  await show(resting({ sets: { ...DONE, completed: [warmup] } }));
  expect(restText()).toContain('Next: Cable Squat, set 1 of 3 (last time)');
});

describe('a rest before a new lift, on a phone', () => {
  const card = () => text('next-lift-card');
  beforeEach(() => useDevice(390, 844));

  it('has a locked Next exercise button with the lift, under +30 s and Skip', async () => {
    await showRest(1);
    expect(card()).toContain('Next: Cable Row, set 1 of 33 × 8 @ 80 lb total (40 each)');
    expect(card()).toContain('Hold 1 second for Next exercise');
    expect(button('Next exercise')).toBeNull();
    expect(text('rest-countdown')).not.toContain(HINT);
    const follows = find('next-lift-card')!.compareDocumentPosition(button('Skip')!);
    expect(follows & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
  });

  it('asks, then sends the same command as the list', async () => {
    await showRest(1);
    await holdUnlock();
    await act(async () => button('Next exercise')!.click());
    expect(card()).toContain('Cable Row');
    expect(find('workout-question')).not.toBeNull();
    expect(sent).toEqual([]);
    await pass(400);
    await act(async () => button('Move')!.click());
    await pass(0);
    expect(sent).toMatchObject([{ path: 'next-exercise', body: { exerciseId: 'cable-row' } }]);
  });

  it.each([
    ['nothing comes next to move to', { nextExercise: null }],
    ['the page may not change the workout', { control: 'release' } as const],
  ])('has no button when %s', async (_name, over) => {
    await showRest(1, over);
    expect(card()).toBeNull();
    expect(text('rest-countdown')).toContain('Next: Cable Row, set 1 of 3');
  });

  it('has no button before another set of the same lift', async () => {
    await showRest(3);
    expect(card()).toBeNull();
  });

  it('has no button while a load is in doubt', async () => {
    await showRest(3);
    await act(async () => lock.unlock());
    await act(async () => button('Apply')!.click());
    await pass(400);
    await act(async () => button('Set 40 lb')!.click());
    await pass(0);
    expect(find('load-unconfirmed')).not.toBeNull();
    await showRest(1);
    expect(find('load-unconfirmed')).not.toBeNull();
    expect(card()).toBeNull();
  });
});
