// @vitest-environment happy-dom
//
// What the rest screen says comes next, on the real app: `main.tsx` mounted with synthetic
// snapshots and a stand-in server.
//
// MUTATION CONTROL: `spa-rest-next-dom.test.mutations.json`.

import { act } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { PrescriptionView, Snapshot } from '../spa/adapter.js';
import { OFFER, rest, unit } from '../../ui/control/__tests__/load-card-fixture.js';
import type * as Lock from '../../ui/control/control-lock.js';
import type * as Taps from '../../ui/control/load-taps.js';
import type * as WorkoutTaps from '../../ui/control/workout-taps.js';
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
type RestNext = NonNullable<Snapshot['restNext']>;
const SQUAT_NEXT: RestNext = {
  exerciseId: 'cable-squat',
  name: 'Cable Squat',
  sets: 3,
  repsLow: 8,
  weightLbs: 40,
  setNumber: 2,
  move: 'stay',
};
const TO_ROW: RestNext = {
  exerciseId: 'cable-row',
  name: 'Cable Row',
  sets: 3,
  repsLow: 8,
  weightLbs: 80,
  weightReading: { counts: 'total', eachLbs: 40 },
  setNumber: 1,
  move: 'next_exercise',
};
/** A rest after one set of Cable Squat, with Cable Row planned after it. */
const resting = (over: Partial<Snapshot> = {}): Snapshot =>
  rest({
    devices: [{ ...unit('left', 35), sets: DONE }],
    sets: DONE,
    unitCoupling: undefined,
    offeredLoad: { ...OFFER, slots: ['left'] },
    nextExercise: { id: 'cable-row', name: 'Cable Row' },
    restNext: TO_ROW,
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
/** A rest in which the server says this comes next. The plan and the log beside it stay the same. */
async function showRest(
  restNext: Snapshot['restNext'],
  over: Partial<Snapshot> = {},
): Promise<void> {
  await act(async () => store.getState().applyHistorical({ prescription: planOf(3) }));
  await show(resting({ restNext, ...over }));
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
  taps = await import('../../ui/control/load-taps.js');
  lock = await import('../../ui/control/control-lock.js');
  workoutTaps = await import('../../ui/control/workout-taps.js');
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
    await showRest(SQUAT_NEXT);
    expect(text('rest-countdown')).toContain('Next: Cable Squat, set 2 of 3Rest');
    expect(text('load-card')).toContain('Planned40lb');
    expect(text('rest-countdown')).not.toContain(HINT);
  });

  it('gives the planned load where there is no card', async () => {
    await showRest(SQUAT_NEXT, { control: 'workout' });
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
    await showRest(TO_ROW);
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
    await showRest(TO_ROW, over);
    expect(text('rest-countdown')).toContain(NEXT);
    expect(text('rest-countdown')).not.toContain(HINT);
  });

  it('has the load of the bar in hand in the header, not the plan', async () => {
    await showRest(TO_ROW, BAR);
    expect(find('load-card')).toBeNull();
    expect(text('exercise-header')).toContain('35 + 35 lbs');
  });

  it('says when the new lift has no planned load', async () => {
    const { weightLbs: _load, weightReading: _reading, ...bare } = TO_ROW;
    await showRest(bare);
    expect(text('rest-countdown')).toContain('3 × 8 @ — lbNo planned load');
  });

  it('keeps "Do not lift" up', async () => {
    await showRest(SQUAT_NEXT);
    await act(async () => button('Apply')!.click());
    await pass(0);
    expect(find('load-unconfirmed')).not.toBeNull();
    await showRest(TO_ROW);
    expect(find('load-unconfirmed')).not.toBeNull();
    expect(text('rest-countdown')).not.toContain(HINT);
  });
});

describe.each([
  ['an iPad', 1180, 820],
  ['a phone', 390, 844],
] as const)('the server alone says where the plan is, on %s', (_name, w, h) => {
  beforeEach(() => useDevice(w, h));
  const isToldToMove = () =>
    text('rest-countdown')!.includes(HINT) || find('next-lift-card') !== null;
  /** Every planned squat done, by any count a page could make. */
  const ALL_DONE = {
    ...DONE,
    completed: ['a', 'b', 'c', 'd'].map((setId) => ({
      ...DONE.completed[0]!,
      set: { ...DONE.completed[0]!.set, setId, purposeStated: true as const },
      device: { connected: true, weightLbs: 100 },
    })),
  };
  const done = { sets: ALL_DONE, devices: [{ ...unit('left', 35), sets: ALL_DONE }] };

  it.each([
    ['says it is not certain', null],
    ['is older and says nothing', undefined],
  ])('keeps the card and names nothing when the server %s', async (_what, restNext) => {
    await showRest(restNext, done);
    expect(find('load-card')).not.toBeNull();
    expect(text('rest-countdown')).not.toContain('Next:');
    expect(isToldToMove()).toBe(false);
  });

  it('keeps the card for another set, whatever the log says', async () => {
    await showRest(SQUAT_NEXT, done);
    expect(find('load-card')).not.toBeNull();
    expect(text('rest-countdown')).toContain('Next: Cable Squat, set 2 of 3');
    expect(isToldToMove()).toBe(false);
  });

  it('keeps the card before a lift the button does not go to, with its load', async () => {
    await showRest({ ...TO_ROW, name: 'Dumbbell Press', move: 'stay' }, done);
    expect(find('load-card')).not.toBeNull();
    expect(text('rest-countdown')).toContain('Next: Dumbbell Press, set 1 of 33 × 8 @ 80 lb');
    expect(isToldToMove()).toBe(false);
  });

  it('moves on when told to, whatever the log says', async () => {
    await showRest(TO_ROW);
    expect(find('load-card')).toBeNull();
    expect(isToldToMove()).toBe(true);
  });
});

describe('a rest before a new lift, on a phone', () => {
  const card = () => text('next-lift-card');
  beforeEach(() => useDevice(390, 844));

  it('has a locked Next exercise button with the lift, under +30 s and Skip', async () => {
    await showRest(TO_ROW);
    expect(card()).toContain('Next: Cable Row, set 1 of 33 × 8 @ 80 lb total (40 each)');
    expect(card()).toContain('Hold 1 second for Next exercise');
    expect(button('Next exercise')).toBeNull();
    expect(text('rest-countdown')).not.toContain(HINT);
    const follows = find('next-lift-card')!.compareDocumentPosition(button('Skip')!);
    expect(follows & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
  });

  it('asks, then sends the same command as the list', async () => {
    await showRest(TO_ROW);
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
    await showRest(TO_ROW, over);
    expect(card()).toBeNull();
    expect(text('rest-countdown')).toContain('Next: Cable Row, set 1 of 3');
  });

  it('has no button before another set of the same lift', async () => {
    await showRest(SQUAT_NEXT);
    expect(card()).toBeNull();
  });

  it('has no button while a load is in doubt', async () => {
    await showRest(SQUAT_NEXT);
    await act(async () => lock.unlock());
    await act(async () => button('Apply')!.click());
    await pass(400);
    await act(async () => button('Set 40 lb')!.click());
    await pass(0);
    expect(find('load-unconfirmed')).not.toBeNull();
    await showRest(TO_ROW);
    expect(find('load-unconfirmed')).not.toBeNull();
    expect(card()).toBeNull();
  });
});
