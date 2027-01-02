// @vitest-environment happy-dom
//
// Continue and End on the start screen after a restart (VW-1282), on the real app: `main.tsx`
// mounted with synthetic snapshots and a stand-in server. What the commands do is in
// `continue-workout.test.ts`.
//
// MUTATION CONTROL: `spa-continue-dom.test.mutations.json`.

import { act } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { UnfinishedWorkout } from '../../control/continue-workout.js';
import type { Snapshot } from '../spa/adapter.js';
import type * as ConnectTaps from '../../ui/control/connect-taps.js';
import type * as Lock from '../../ui/control/control-lock.js';
import type * as Taps from '../../ui/control/workout-taps.js';
import type * as Store from '../spa/store.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Node 25 ships its own global `localStorage`, unusable without a file flag, and it
// shadows the DOM one; the store reads it at import, so this runs before any import.
vi.hoisted(() => {
  if (typeof globalThis.localStorage?.getItem === 'function') return;
  const storage = { getItem: () => null, setItem: () => undefined };
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });
});

type Side = 'left' | 'right';
const NO_SETS = { active: null, completed: [] };
const FRESH = { bootId: 'boot-1', sessionId: null, exercise: null, lastSetId: null, serverTime: 1 };
const lift = (order: number, sets: number) => ({
  ...{ exerciseId: `lift-${order}`, name: `Lift ${order}`, order, active: false, sets },
  ...{ repsLow: 8, weightLbs: 100, history: { isBarTotal: false, weeks: [], last: null } },
});
const TODAY = {
  id: 'day-a',
  name: 'Day A',
  exercises: [lift(0, 3), lift(1, 5)],
  plannedMinutes: 40,
  look: { muscles: [], lastTime: null },
};
const CUT_OFF: UnfinishedWorkout = {
  id: 'sess-1',
  workoutId: 'day-a',
  name: 'Day A',
  startedAt: '2026-03-20T12:00:00.000Z',
  setsDone: 3,
  isGuest: false,
  mayHaveLostSet: false,
  canContinue: true,
  blocked: null,
};
const LOST_RIGHT = {
  error: 'unit_missing',
  message: 'Connect the right unit, then continue.',
};
const OFFER = { id: 'day-a', name: 'Day A', exercises: 2, sets: 8 };

let store: typeof Store.dashboardStore;
let taps: typeof Taps;
let connectTaps: typeof ConnectTaps;
let lock: typeof Lock;
let served: Snapshot;
let today: object | null;
/** Every command posted. */
let sent: { path: string; body: Record<string, unknown> }[] = [];
let answer: () => Promise<Response>;

function serve(url: string, init?: RequestInit): Promise<Response> {
  if (url === '/api/bootstrap') return Promise.resolve(Response.json({ token: 't' }));
  if (url === '/api/snapshot') return Promise.resolve(Response.json(served));
  if (url === '/api/todays-workout') return Promise.resolve(Response.json({ workout: today }));
  if (init?.method !== 'POST') return Promise.reject(new Error('gone'));
  const path = url.slice('/api/control/'.length);
  const { actionId: _, ...body } = JSON.parse(String(init.body)) as Record<string, unknown>;
  sent.push({ path, body });
  return answer();
}

const cutOff = (
  sides: Side[],
  workout: Partial<UnfinishedWorkout> = {},
  over: Partial<Snapshot> = {},
): Snapshot => ({
  session: null,
  devices: sides.map((slotId) => ({ slotId, device: { connected: true }, sets: NO_SETS })),
  sets: NO_SETS,
  control: 'load',
  freshness: FRESH,
  connecting: null,
  workoutOffer: null,
  unfinishedWorkout: { ...CUT_OFF, ...workout },
  ...over,
});
const old = (sides: Side[]) =>
  cutOff(sides, { canContinue: false }, { workoutOffer: sides.length > 0 ? OFFER : null });
const opened = (): Snapshot =>
  cutOff(
    ['left', 'right'],
    {},
    {
      session: { sessionId: 'sess-1', exerciseName: 'Lift 1' },
      unfinishedWorkout: null,
    },
  );

const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
async function show(snapshot: Snapshot): Promise<void> {
  served = snapshot;
  await act(async () => store.getState().applySnapshot(snapshot, Date.now()));
  await pass(0);
}
const find = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const text = (id: string) => find(id)?.textContent ?? null;
const inBar = (id = 'start-bar') => [
  ...(find(id)?.querySelectorAll<HTMLElement>('[role="button"], button') ?? []),
];
const buttons = (id?: string) => inBar(id).map((one) => one.getAttribute('aria-label'));
const press = async (label: string) => {
  await act(async () =>
    inBar()
      .find((one) => one.getAttribute('aria-label') === label)!
      .click(),
  );
  await pass(0);
};
const respond = (body: object) => () => Promise.resolve(Response.json(body));

function useDevice(width: number, height: number): void {
  vi.stubGlobal('screen', { width, height });
  window.matchMedia = ((query: string) => ({
    matches:
      query.includes('coarse') ||
      width <= Number(/max-width: (\d+)/.exec(query)?.[1] ?? 0) ||
      width >= Number(/min-width: (\d+)/.exec(query)?.[1] ?? Infinity),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as unknown as typeof window.matchMedia;
}
beforeAll(async () => {
  vi.stubGlobal('fetch', serve);
  useDevice(1180, 820);
  document.body.innerHTML = '<div id="root"></div>';
  today = TODAY;
  served = cutOff([]);
  ({ dashboardStore: store } = await import('../spa/store.js'));
  connectTaps = await import('../../ui/control/connect-taps.js');
  lock = await import('../../ui/control/control-lock.js');
  taps = await import('../../ui/control/workout-taps.js');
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
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'Date'],
    now: new Date('2026-03-20T12:20:00.000Z'),
  });
  sent = [];
  today = TODAY;
  answer = respond({ outcome: 'ok', result: null });
  useDevice(1180, 820);
  await act(async () => {
    lock.lock();
    connectTaps.connectStore.setState(connectTaps.connectStore.getInitialState());
    taps.workoutStore.setState(taps.workoutStore.getInitialState());
  });
  // Another workout first, so that the page reads the plan again.
  await show(cutOff([], { id: 'none' }));
});
afterEach(() => vi.useRealTimers());

describe('a workout that can go on', () => {
  it('has Continue in place of Start, and goes on with one tap', async () => {
    await show(cutOff(['left', 'right']));
    expect(buttons()).toEqual(['Continue', 'End workout']);
    expect(text('unfinished-workout')).toBe('This workout is not finished.3 sets done.');
    expect(text('start-bar')).toContain('Continuing does not change the load.');
    expect(sent).toEqual([]);
    served = opened();
    await press('Continue');
    expect(sent).toEqual([{ path: 'continue-workout', body: { id: 'sess-1', freshness: FRESH } }]);
    expect(find('start-screen')).toBeNull();
    expect(find('workout-notice')).toBeNull();
  });

  it('is sent once, however often it is tapped', async () => {
    await show(cutOff(['left', 'right']));
    answer = () => new Promise(() => undefined);
    await press('Continue');
    await act(async () => void taps.tapContinue('sess-1'));
    await press('End workout');
    expect(sent).toHaveLength(1);
    expect(text('start-bar')).toContain('Sending. Wait.');
    expect(find('workout-question')).toBeNull();
  });

  it('counts its finished sets, and its time so far', async () => {
    await show(cutOff(['left', 'right']));
    expect(document.body.textContent).toContain('3/8 sets');
    expect(document.body.textContent).toContain('5 sets');
    expect(document.body.textContent).toContain('20:00');
  });

  it('says that a set may be lost, only when one may be', async () => {
    const line = 'If a set was open when Voltras stopped, it was not saved.';
    await show(cutOff(['left', 'right']));
    expect(text('start-bar')).not.toContain(line);
    await show(cutOff(['left', 'right'], { mayHaveLostSet: true }));
    expect(text('start-bar')).toContain(line);
  });

  it.each([
    ['unit_missing', 'A unit this workout used is not connected.'],
    ['unit_unclear', 'It is not known which unit this workout was on.'],
    ['workout_too_old', 'This workout stopped hours ago. End it instead.'],
    ['units_changed', 'This screen was out of date. Look again before you tap.'],
  ])('says why after a tap is refused with %s', async (error, words) => {
    await show(cutOff(['left', 'right']));
    answer = respond({ outcome: 'refused', error, message: 'raw' });
    await press('Continue');
    expect(text('workout-notice')).toBe(`Not changed.${words}`);
  });

  it('is not offered where a screen may not change a workout', async () => {
    await show(cutOff(['left'], {}, { control: 'release' }));
    expect(buttons()).toEqual([]);
    today = null;
    await show(cutOff(['left'], { id: 'sess-2' }, { control: 'release' }));
    expect(find('start-screen')).toBeNull();
    expect(find('workout-card')).toBeNull();
  });
});

describe('with a unit missing', () => {
  it('says which one, with Connect and End beside a Continue that cannot be tapped', async () => {
    await show(cutOff(['left'], { blocked: LOST_RIGHT }));
    expect(text('connect-notes')).toBe('Connect the right unit, then continue.');
    expect(buttons()).toEqual(['Continue', 'Connect right', 'End workout']);
    await press('Continue');
    expect(sent).toEqual([]);
    await show(cutOff(['left', 'right']));
    expect(find('connect-notes')).toBeNull();
    await press('Continue');
    expect(sent).toHaveLength(1);
  });

  it('says it once when Connect has just failed', async () => {
    const message = 'The right unit was not found. Turn it on, then try again.';
    const right = { side: 'right', result: 'not_found', mayBeLoaded: true, message };
    const result = { sides: [right], unknownUnits: 0 };
    await show(cutOff(['left'], { blocked: LOST_RIGHT }));
    answer = respond({ outcome: 'failed', error: 'connect_incomplete', message: 'raw', result });
    await press('Connect right');
    expect(text('connect-notes')).toBe(message);
    expect(buttons()).toEqual(['Continue', 'Connect right', 'End workout']);
  });

  it('can be ended with no unit at all', async () => {
    await show(cutOff([], { blocked: LOST_RIGHT }));
    expect(buttons()).toEqual(['Continue', 'Connect', 'End workout']);
    await press('End workout');
    expect(text('workout-question')).toContain('End the workout?3 sets done.');
    expect(sent).toEqual([]);
    await pass(400);
    await press('End');
    expect(sent).toEqual([
      { path: 'end-workout', body: { unfinishedId: 'sess-1', freshness: FRESH } },
    ]);
  });

  it('drops the End question when the workout is no longer that one', async () => {
    await show(cutOff(['left']));
    await press('End workout');
    await show(cutOff(['left'], { id: 'sess-2' }));
    expect(find('workout-question')).toBeNull();
  });
});

describe('a workout that stopped hours ago', () => {
  it('can only be ended, beside Start for the next one', async () => {
    await show(old(['left', 'right']));
    expect(buttons()).toEqual(['Start workout', 'End earlier one']);
    expect(text('start-bar')).toContain('An earlier workout was never ended.');
    expect(document.body.textContent).toContain('0/8 sets');
    await press('End earlier one');
    expect(text('workout-question')).toContain('End the earlier workout?');
  });

  it('can be ended with no unit connected', async () => {
    await show(old([]));
    expect(buttons()).toEqual(['Connect', 'End earlier one']);
  });
});

describe('with no plan to show', () => {
  beforeEach(() => void (today = null));

  it('has a card that names an unplanned workout', async () => {
    await show(cutOff(['left'], { workoutId: null, name: 'Cable Row' }));
    expect(find('start-screen')).toBeNull();
    expect(text('unfinished-workout')).toBe('Cable Row is not finished.3 sets done.');
    expect(buttons('workout-card')).toEqual(['Continue', 'Connect right', 'End workout']);
  });

  it("says that a guest's is a guest's", async () => {
    await show(cutOff(['left', 'right'], { isGuest: true }));
    expect(text('unfinished-workout')).toBe("A guest's workout is not finished.3 sets done.");
    expect(buttons('workout-card')).toEqual(['Continue', 'End workout']);
  });

  it('has one Connect with a unit missing, in the card and not in a bar under it', async () => {
    await show(cutOff(['left'], { workoutId: null }));
    expect(inBar('workout-card').map((b) => b.getAttribute('aria-label'))).toContain(
      'Connect right',
    );
    expect(find('start-bar')).toBeNull();
  });
});

describe('on a phone', () => {
  it('has Continue, Connect and End behind one lock', async () => {
    useDevice(390, 844);
    await show(cutOff(['left']));
    expect(buttons()).toEqual(['Unlock. Hold 1 second']);
    await act(async () => void taps.tapContinue('sess-1'));
    expect(sent).toEqual([]);
    await act(async () => lock.unlock());
    expect(buttons()).toEqual(['Continue', 'Connect right', 'End workout']);
  });

  it('asks before it ends, from the row under a full row of buttons too', async () => {
    useDevice(390, 844);
    await show(cutOff(['left']));
    await act(async () => lock.unlock());
    await press('End workout');
    expect(buttons()).toEqual(['Cancel', 'End']);
    expect(sent).toEqual([]);
  });
});
