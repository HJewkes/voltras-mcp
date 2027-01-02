// @vitest-environment happy-dom
//
// The start screen on the real app: `main.tsx` mounted with synthetic snapshots and a stand-in
// server. How its numbers are worked out is in `todays-workout.test.ts`.
//
// MUTATION CONTROL: `spa-today-dom.test.mutations.json`.

import { act } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { TodaysExercise, TodaysWorkout } from '../read-models/todays-workout.js';
import type { Snapshot } from '../spa/adapter.js';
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

const NO_SETS = { active: null, completed: [] };

let store: typeof Store.dashboardStore;
let taps: typeof Taps;
let lock: typeof Lock;
let workoutTaps: typeof WorkoutTaps;
/** Every command posted. */
let sent: { path: string; body: Record<string, unknown> }[] = [];
let served: Snapshot;
let today: TodaysWorkout | null;

function serve(url: string, init?: RequestInit): Promise<Response> {
  if (url === '/api/bootstrap') return Promise.resolve(Response.json({ token: 't' }));
  if (url === '/api/snapshot') return Promise.resolve(Response.json(served));
  if (url === '/api/todays-workout') return Promise.resolve(Response.json({ workout: today }));
  if (init?.method !== 'POST') return Promise.reject(new Error('gone'));
  sent.push({
    path: url.slice('/api/control/'.length),
    body: JSON.parse(String(init.body)) as Record<string, unknown>,
  });
  return Promise.resolve(Response.json({ outcome: 'failed', error: 'load_changed' }));
}

const NEW: TodaysExercise['history'] = { isBarTotal: false, weeks: [], last: null };
const lift = (order: number, over: Partial<TodaysExercise> = {}): TodaysExercise => ({
  exerciseId: `lift-${order}`,
  name: `Lift ${order}`,
  order,
  active: false,
  sets: 3,
  repsLow: 8,
  weightLbs: 100,
  history: NEW,
  ...over,
});
const workout = (exercises: TodaysExercise[], over: Partial<TodaysWorkout> = {}) => ({
  id: 'day-a',
  name: 'Day A',
  exercises,
  plannedMinutes: 40,
  look: { muscles: [], lastTime: null },
  ...over,
});
/** The offer's id is what makes the page read the list again. */
const idle = (id: string, over: Partial<Snapshot> = {}): Snapshot => ({
  session: null,
  devices: [{ slotId: 'left', device: { connected: true }, sets: NO_SETS }],
  sets: NO_SETS,
  control: 'load',
  workoutOffer: { id, name: 'Day A', exercises: 1, sets: 3 },
  ...over,
});

async function show(snapshot: Snapshot): Promise<void> {
  served = snapshot;
  await act(async () => store.getState().applySnapshot(snapshot, Date.now()));
}
let reads = 0;
async function start(next: TodaysWorkout | null, over: Partial<Snapshot> = {}): Promise<void> {
  const id = `day-${++reads}`;
  today = next === null ? null : { ...next, id };
  await show(idle(id, over));
  await pass(0);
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
beforeAll(async () => {
  vi.stubGlobal('fetch', serve);
  useDevice(1180, 820);
  document.body.innerHTML = '<div id="root"></div>';
  today = null;
  served = idle('day-0');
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
  vi.restoreAllMocks();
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
    store.setState({ displayUnit: 'lbs' });
    store.getState().applyHistorical({ prescription: null });
  });
});
afterEach(() => vi.useRealTimers());

const BAR = { weightLbs: 80, weightReading: { counts: 'total', eachLbs: 40 } as const };
const HELD = { slotId: 'left', device: { connected: true, weightLbs: 100 }, sets: NO_SETS };
const LAST = { startedAt: '2020-10-16T12:00:00Z', sets: 8, reps: 78, volumeLbs: 7290 };
const look = (over: Partial<TodaysWorkout['look']>) => ({
  look: { muscles: [], lastTime: null, ...over },
});
async function inKg(run: () => Promise<void>): Promise<void> {
  await act(async () => store.setState({ displayUnit: 'kg' }));
  await run();
}
const rail = () => document.querySelector('[data-testid="session-rail"]')?.textContent ?? null;

describe('the session rail before a workout', () => {
  it("has today's lifts, all to come, with the clock a start now would have", async () => {
    await start(workout([lift(0, { repsHigh: 10 }), lift(1, BAR)]));
    expect(rail()).toContain('Day A');
    expect(rail()).toContain('0/6 sets');
    expect(rail()).toContain('40:00');
    expect(rail()).toContain('Lift 03 × 8–10 @ 100 lbs');
    expect(text('rail-bar-captions')).toBe('Lift 1 · 80 lbs total (40 each)');
  });

  it('is not there when nothing is planned', async () => {
    await start(null, { workoutOffer: null });
    expect(rail()).toBeNull();
    expect(find('start-screen')).toBeNull();
    expect(text('exercise-header')).toContain('Waiting for a set');
  });

  it('keeps its place once the workout is open', async () => {
    await start(workout([lift(0)]));
    await show(opened());
    expect(find('start-screen')).toBeNull();
    expect(rail()).toContain('Lift 0');
    expect(text('exercise-header')).toContain('Lift 0');
  });
});

describe('the main area before a workout', () => {
  it('says how each load moved, and names what it cannot compare', async () => {
    await start(
      workout([
        lift(0, { changeLbs: 5 }),
        lift(1, { changeLbs: 0 }),
        lift(2, { changeLbs: -5 }),
        lift(3),
        lift(4, { weightLbs: undefined }),
      ]),
    );
    expect(text('start-changed')).toBe(
      'What changed' +
        'Lift 0up 5 lb from last time' +
        'Lift 1same as last time' +
        'Lift 2down 5 lb from last time' +
        'Lift 4No planned load' +
        'Nothing to compare with yet: Lift 3',
    );
    expect(find('exercise-header')).toBeNull();
    expect(find('todays-list')).toBeNull();
  });

  it('says how each load moved in kg, as the difference between the loads shown', async () => {
    const bar = { ...BAR, weightLbs: 81 };
    const lifts = [
      lift(0, { weightLbs: 140, changeLbs: 5 }),
      lift(1, { changeLbs: -5 }),
      lift(2, { changeLbs: 0 }),
      lift(3, { ...bar, changeLbs: 10 }),
      lift(4, { weightLbs: 102, changeLbs: 1 }),
    ];
    await inKg(() => start(workout(lifts)));
    // 140 and 135 lb show as 64 and 61 kg; 80 and 70 lb on the bar as 36 and 32.
    expect(text('start-changed')).toBe(
      'What changed' +
        'Lift 0up 3 kg from last time' +
        'Lift 1down 3 kg from last time' +
        'Lift 2same as last time' +
        'Lift 3up 4 kg from last time' +
        'Lift 4up less than 1 kg from last time',
    );
  });

  it('gives the last time its date and totals', async () => {
    await start(workout([lift(0)], look({ lastTime: { ...LAST, leftOutSets: 0 } })));
    expect(text('start-last-time')).toMatch(/Oct 16, 2020.*8.*Sets.*78.*Reps.*7,290.*lb.*Total/);
    expect(text('start-last-time')).not.toContain('leaves out');
  });

  it('says what the total leaves out, and has none when no set gives a load', async () => {
    const lastTime = { ...LAST, volumeLbs: null, leftOutSets: 1 };
    await start(workout([lift(0)], look({ lastTime })));
    expect(text('start-last-time')).not.toContain('Total');
    expect(text('start-last-time')).toContain('The total leaves out 1 set with no load');
  });

  it('says so when this workout has no last time', async () => {
    await start(workout([lift(0)]));
    expect(text('start-last-time')).toContain('Not done before in this plan.');
  });

  it('draws only the face that has a muscle of today', async () => {
    await start(workout([lift(0)], look({ muscles: [{ muscle: 'lats', sets: 3 }] })));
    expect(text('start-muscles')).toContain('Lats 3 sets');
    expect(document.querySelectorAll('[data-testid="body-map-svg"]')).toHaveLength(1);
    await start(
      workout(
        [lift(0)],
        look({
          muscles: [
            { muscle: 'lats', sets: 3 },
            { muscle: 'chest', sets: 1 },
          ],
        }),
      ),
    );
    expect(document.querySelectorAll('[data-testid="body-map-svg"]')).toHaveLength(2);
  });

  it('leaves the figure out when no muscle is on record', async () => {
    await start(workout([lift(0)]));
    expect(find('start-muscles')).toBeNull();
  });

  it('gives an old plan its date', async () => {
    await start(workout([lift(0)], { oldPlanFrom: '2020-10-16' }));
    expect(text('start-screen')).toContain('Plan made Oct 16, 2020');
  });
});

describe('the Start button', () => {
  it('stays under the scrolling part, and asks before it starts', async () => {
    await start(workout([lift(0)]));
    const isInScroll = find('start-screen')!.firstElementChild!.contains(button('Start workout'));
    expect(isInScroll).toBe(false);
    await act(async () => button('Start workout')!.click());
    expect(text('start-bar')).toContain('Start');
    expect(find('workout-question')).not.toBeNull();
    expect(sent).toEqual([]);
    await pass(400);
    await act(async () => button('Start')!.click());
    await pass(0);
    expect(sent).toMatchObject([{ path: 'start-workout', body: { workoutId: `day-${reads}` } }]);
  });

  it('is not there with no unit connected, and the plan still is', async () => {
    await start(workout([lift(0)]));
    await show(idle('none', { devices: [], workoutOffer: null }));
    expect(rail()).toContain('Lift 0');
    expect(button('Start workout')).toBeNull();
    expect(button('Connect')).not.toBeNull();
  });

  it('is not there for a workout the page is not showing', async () => {
    await start(workout([lift(0)]));
    today = { ...today!, id: 'another' };
    await show(idle('newer'));
    await pass(0);
    expect(button('Start workout')).toBeNull();
  });
});

describe('the start screen on a phone', () => {
  beforeEach(() => useDevice(390, 844));

  it('has the list first, then the blocks, with Start under both', async () => {
    await start(workout([lift(0, { changeLbs: 5 }), lift(1, { ...BAR, changeLbs: 0 }), lift(2)]));
    expect([...find('todays-list')!.children].map((row) => row.textContent)).toEqual([
      'Lift 03 × 8 @ 100 lbup 5 lb from last time',
      'Lift 13 × 8 @ 80 lb total (40 each)same as last time',
      'Lift 23 × 8 @ 100 lb',
    ]);
    expect(find('start-changed')).toBeNull();
    const isAfter = (a: string, b: string) =>
      Boolean(find(a)!.compareDocumentPosition(find(b)!) & Node.DOCUMENT_POSITION_PRECEDING);
    expect(isAfter('start-last-time', 'todays-list')).toBe(true);
    expect(isAfter('start-bar', 'start-last-time')).toBe(true);
    expect(text('start-bar')).toContain('Hold 1 second');
  });

  it('says how a load moved in pounds, as the load beside it, with kg selected', async () => {
    await inKg(() => start(workout([lift(0, { changeLbs: 5 })])));
    expect(text('todays-list')).toBe('Lift 03 × 8 @ 100 lbup 5 lb from last time');
  });
});

const weeksOf = (n: number): TodaysExercise['history']['weeks'] =>
  Array.from({ length: n }, (_, i) => ({ startsAt: `2026-03-0${i + 1}T00:00:00Z`, lbs: 100 + i }));

describe("the lifts' charts", () => {
  const slides = () =>
    [...document.querySelectorAll('[data-testid^="carousel-slide-"]')].map((s) => s.textContent);

  it("has one for each lift in the plan's order, starting at the first", async () => {
    const twice = { ...lift(2), exerciseId: 'lift-0', name: 'Lift 0' };
    const known = lift(0, { history: { ...NEW, weeks: weeksOf(3) } });
    await start(workout([known, lift(1, { history: { ...NEW, weeks: weeksOf(2) } }), twice]));
    expect(slides()).toHaveLength(2);
    expect(slides()[1]).toBe('Lift 1, last 12 weeks2 weeks on record so far. A trend needs three.');
    expect(text('start-trends')).toContain('1 of 2');
  });

  it('moves on a tap, and never by itself', async () => {
    await start(workout([lift(0), lift(1)]));
    await pass(60_000);
    expect(text('start-trends')).toContain('1 of 2');
    await act(async () => button('Next slide')!.click());
    expect(text('start-trends')).toContain('2 of 2');
  });

  it('says so in one line for a lift with no history', async () => {
    await start(workout([lift(0)]));
    expect(text('start-trend')).toBe(
      'Lift 0, last 12 weeksNo sets on record in the last 12 weeks.',
    );
  });
});

/** The workout is open and no set of it is done. */
const opened = (over: Partial<Snapshot> = {}): Snapshot =>
  idle('none', {
    session: { sessionId: 's', exerciseName: 'Lift 0' },
    devices: [{ ...HELD, loadState: 'unloaded' }],
    workoutOffer: null,
    offeredLoad: { kind: 'offer', basis: 'planned', perUnitLbs: 140, slots: ['left'] },
    ...over,
  } as Partial<Snapshot>);
const PLAN = {
  sets: 3,
  repsLow: 8,
  repsHigh: 10,
  weightLbs: 140,
  exercises: [{ ...lift(0, { repsHigh: 10, weightLbs: 140 }), active: true }, lift(1)],
};
const DONE_SET = {
  set: { setId: 'set-1', reps: [], repCount: 9, setPurpose: 'working' as const },
  device: { connected: true, weightLbs: 100 },
};

describe.each([
  ['an iPad', 1180, 820],
  ['a phone', 390, 844],
] as const)('between Start and the first set, on %s', (_name, w, h) => {
  const STAND_INS = ['empty-live-stage', 'idle-fatigue-card'];
  const openWorkout = async (first: TodaysExercise, over: Partial<Snapshot> = {}) => {
    useDevice(w, h);
    await start(workout([first, lift(1)]));
    await act(async () => store.getState().applyHistorical({ prescription: PLAN }));
    await show(opened(over));
    await pass(0);
  };

  it('has the load card, then how that lift went before, and no stand-ins', async () => {
    const last = { ...LAST, leftOutSets: 0 };
    await openWorkout(lift(0, { history: { ...NEW, weeks: weeksOf(2), last } }));
    expect(find('load-card')).not.toBeNull();
    expect(text('ready-screen')).toContain('Lift 0, last 12 weeks2 weeks on record');
    expect(text('ready-screen')).toMatch(/Lift 0, last time.*Oct 16, 2020.*8.*Sets/);
    const isAfter = find('load-card')!.compareDocumentPosition(find('ready-screen')!);
    expect(isAfter & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(STAND_INS.map(find)).toEqual([null, null]);
    expect(text('session-state-pill')).toBe('IDLE');
    expect(document.body.textContent).not.toMatch(/VELOCITY|FATIGUE|TEMPO/);
  });

  it('has no stand-ins for a lift that is not in the plan either', async () => {
    const session = { sessionId: 's', exerciseName: 'Another lift' };
    await openWorkout(lift(0), { session });
    expect(find('ready-screen')).toBeNull();
    expect(text('empty-live-stage')).toContain('Another lift');
    expect(document.body.textContent).not.toMatch(/VELOCITY|FATIGUE|TEMPO/);
  });

  it('keeps the unit state on the page where there is no load card', async () => {
    await openWorkout(lift(0), { control: 'workout', offeredLoad: null });
    expect(find('ready-screen')).toBeNull();
    expect(find('idle-load')).not.toBeNull();
  });
});

describe('the row of the lift in hand', () => {
  const PLANNED = 'Lift 03 × 8–10 @ 140 lbs';
  const showSets = async (sets: Snapshot['sets']) => {
    await act(async () => store.getState().applyHistorical({ prescription: PLAN }));
    await show(opened({ sets, devices: [{ ...HELD, sets }] } as Partial<Snapshot>));
  };

  it('keeps the plan after Start, until a set is logged', async () => {
    await showSets(NO_SETS);
    expect(rail()).toContain(PLANNED);
    await showSets({ active: null, completed: [DONE_SET] } as unknown as Snapshot['sets']);
    expect(rail()).not.toContain(PLANNED);
    expect(rail()).toContain('Lift 01 × 9 @ 100 lbs');
  });
});

describe('the unit state before a workout', () => {
  it('is in the top bar and not in the page', async () => {
    await start(null, { workoutOffer: null, devices: [{ ...HELD, loadState: 'unloaded' }] });
    expect(find('idle-load')).toBeNull();
    expect(text('unit-status')).toBe('–');
  });
});
