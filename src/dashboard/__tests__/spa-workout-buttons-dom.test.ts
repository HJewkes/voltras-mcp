// @vitest-environment happy-dom
//
// Start workout, Next exercise, End workout and the phone lock on the real app (VW-1143):
// `main.tsx` mounted with synthetic snapshots and a stand-in server. What the stores behind them do
// is in `spa-workout-taps.test.ts`.
//
// MUTATION CONTROL: `spa-workout-buttons-dom.test.mutations.json`.

import { act } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Snapshot } from '../spa/adapter.js';
import type * as Client from '../spa/api-client.js';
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

const FRESHNESS = {
  bootId: 'boot-1',
  sessionId: null,
  exercise: null,
  lastSetId: null,
  serverTime: 1,
};
const OFFER = { id: 'day-a', name: 'Day A · Base', exercises: 1, sets: 3 };
const NEXT = { id: 'cable-chest-fly', name: 'Cable Chest Fly' };

type Answer = () => Promise<Response>;
let store: typeof Store.dashboardStore;
let taps: typeof Taps;
let lock: typeof Lock;
let client: typeof Client;
/** Every command posted. */
let sent: { path: string; body: Record<string, unknown> }[];
/** What the server does with a command. It never knows the result of one that was cut off. */
let answer: Answer;
let served: Snapshot;

const reply =
  (body: unknown, status = 200): Answer =>
  () =>
    Promise.resolve(Response.json(body, { status }));
const ok = reply({ outcome: 'ok', result: { workoutId: null } });
const refused = (error: string) => reply({ outcome: 'refused', error, message: 'raw' }, 409);
const failed = (error: string) => reply({ outcome: 'failed', error, message: 'raw' });
const cutOff: Answer = () => Promise.reject(new Error('gone'));

function serve(url: string, init?: RequestInit): Promise<Response> {
  if (url === '/api/bootstrap') return Promise.resolve(Response.json({ token: 't' }));
  if (url === '/api/snapshot') return Promise.resolve(Response.json(served));
  if (!url.startsWith('/api/control/')) return cutOff();
  const path = url.slice('/api/control/'.length);
  if (init?.method === 'POST') {
    sent.push({ path, body: JSON.parse(String(init.body)) as Record<string, unknown> });
    return answer();
  }
  return reply({ outcome: 'unknown' })();
}

const NO_SETS = { active: null, completed: [] };
const idle = (over: Partial<Snapshot> = {}): Snapshot => ({
  session: null,
  devices: [{ slotId: 'left', device: { connected: true }, sets: NO_SETS }],
  sets: NO_SETS,
  control: 'workout',
  mayBeLoaded: false,
  freshness: FRESHNESS,
  workoutOffer: OFFER,
  nextExercise: null,
  ...over,
});
const open = (over: Partial<Snapshot> = {}): Snapshot =>
  idle({
    session: { sessionId: 'sess-1', exerciseName: 'Cable Row' },
    workoutOffer: null,
    nextExercise: NEXT,
    ...over,
  });
/** A set open on the second unit only, which the top-level `sets` does not show. */
const midSet = (): Snapshot => {
  const active = { setId: 'set-1', reps: [], repCount: 0 };
  const right = { slotId: 'right', device: { connected: true }, sets: { active, completed: [] } };
  return open({ devices: [...open().devices, right] });
};

async function show(snapshot: Snapshot): Promise<void> {
  served = snapshot;
  await act(async () => store.getState().applySnapshot(snapshot, Date.now()));
}

function useDevice(width: number, height: number, isTouch: boolean): void {
  vi.stubGlobal('screen', { width, height });
  window.matchMedia = ((query: string) => ({
    matches: query.includes('coarse') && isTouch,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as unknown as typeof window.matchMedia;
}
const usePhone = () => useDevice(390, 844, true);

const button = (label: string) =>
  document.querySelector<HTMLElement>(`[role="button"][aria-label="${label}"]`) ??
  document.querySelector<HTMLElement>(`button[aria-label="${label}"]`);
const unlockButton = () => document.querySelector<HTMLElement>('[aria-label^="Unlock"]');
const text = (id: string) => document.querySelector(`[data-testid="${id}"]`)?.textContent ?? null;
const question = () => text('workout-question');
const notice = () => text('workout-notice');
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const tap = (label: string) => act(async () => button(label)!.click());
const touch = (target: EventTarget, type: string) =>
  act(
    async () =>
      void target.dispatchEvent(new PointerEvent(type, { bubbles: true, isPrimary: true })),
  );
/** Tap a button, then its question once the double-tap guard is over. */
async function tapThrough(label: string, yes: string): Promise<void> {
  await tap(label);
  await pass(400);
  await tap(yes);
}
async function unlock(): Promise<void> {
  await touch(unlockButton()!, 'pointerdown');
  await pass(1000);
}
async function hidePage(): Promise<void> {
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
  visibility.mockRestore();
}

beforeAll(async () => {
  vi.stubGlobal('fetch', serve);
  document.body.innerHTML = '<div id="root"></div>';
  ({ dashboardStore: store } = await import('../spa/store.js'));
  taps = await import('../../ui/control/workout-taps.js');
  lock = await import('../../ui/control/control-lock.js');
  client = await import('../spa/api-client.js');
  served = idle();
  // The app's own 2 s poll goes on a clock that never moves.
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  await act(async () => void (await import('../spa/main.js')));
  vi.useRealTimers();
});
// The page is still mounted here, and its next read must not go out on the real `fetch`.
afterAll(() => act(async () => void (window.location.hash = '#/')));

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  sent = [];
  answer = ok;
  client.forgetWriteToken();
  useDevice(1180, 820, true);
  await act(async () => {
    lock.lock();
    taps.workoutStore.setState(taps.workoutStore.getInitialState());
  });
  await show(idle());
});
afterEach(() => vi.useRealTimers());

describe('where the buttons show', () => {
  it('offers the planned workout while none is open', async () => {
    expect(text('workout-card')).toContain("Today's workoutDay A · Base1 exercise, 3 sets");
    expect(button('End workout')).toBeNull();
  });

  it('offers Next exercise by name and End workout once one is open', async () => {
    await show(open());
    expect(button('Start workout')).toBeNull();
    expect(button('Next exercise')!.textContent).toContain('Cable Chest Fly');
    expect(button('End workout')).not.toBeNull();
  });

  it('leaves out Next exercise when a tap would be refused', async () => {
    await show(open({ nextExercise: null }));
    expect(button('Next exercise')).toBeNull();
    expect(button('End workout')).not.toBeNull();
  });

  it('shows none of them while a set is open on any unit', async () => {
    await show(midSet());
    expect(button('Next exercise')).toBeNull();
    expect(button('End workout')).toBeNull();
  });

  it.each(['off', 'release', undefined] as const)('shows none at level %s', async (control) => {
    const level = { control } as Partial<Snapshot>;
    await show(idle(level));
    expect(button('Start workout')).toBeNull();
    await show(open(level));
    expect(button('End workout')).toBeNull();
  });
});

describe('a tap', () => {
  it('asks first, and sends the workout that was shown, with the freshness untouched', async () => {
    await tap('Start workout');
    expect(question()).toContain('Start Day A · Base?');
    expect(sent).toEqual([]);
    await pass(400);
    await show(idle({ workoutOffer: { ...OFFER, id: 'day-b' } }));
    await tap('Start');
    const body = {
      workoutId: 'day-a',
      freshness: FRESHNESS,
      actionId: expect.any(String) as string,
    };
    expect(sent).toEqual([{ path: 'start-workout', body }]);
  });

  it('sends the next exercise that was shown, and nothing more to end', async () => {
    await show(open());
    await tapThrough('Next exercise', 'Move');
    await tapThrough('End workout', 'End');
    expect(sent.map(({ path }) => path)).toEqual(['next-exercise', 'end-workout']);
    expect(sent[0].body).toMatchObject({ exerciseId: 'cable-chest-fly' });
    expect(Object.keys(sent[1].body).sort()).toEqual(['actionId', 'freshness']);
  });

  it('sends nothing after Cancel, or for a double tap', async () => {
    await tap('Start workout');
    await tap('Start');
    expect(sent).toEqual([]);
    await tap('Cancel');
    expect(question()).toBeNull();
    expect(sent).toEqual([]);
  });

  it('is sent once, and stays "sending" until the answer', async () => {
    let settle: (res: Response) => void = () => undefined;
    answer = () => new Promise((resolve) => (settle = resolve));
    await tapThrough('Start workout', 'Start');
    await act(async () => void taps.confirmQuestion());
    expect(question()).toContain('Sending. Wait.');
    expect(sent).toHaveLength(1);
    served = open();
    await act(async () => settle(Response.json({ outcome: 'ok', result: null })));
    expect(question()).toBeNull();
    expect(notice()).toBeNull();
    expect(button('End workout')).not.toBeNull();
  });
});

describe('what it says afterwards', () => {
  it('says nothing changed after a refusal, for 8 seconds', async () => {
    answer = refused('screen_too_old');
    await tapThrough('Start workout', 'Start');
    expect(notice()).toBe('Not changed.This screen was out of date. Look again before you tap.');
    await pass(8000);
    expect(notice()).toBeNull();
  });

  it('keeps the words for a failed end above the next Start card, until the next tap', async () => {
    await show(open());
    answer = failed('still_done');
    served = idle();
    await tapThrough('End workout', 'End');
    await pass(60_000);
    const words = 'The workout ended with no set recorded.The plan still counts it as done.';
    expect(notice()).toBe(`${words} Ask the coach.`);
    await tap('Start workout');
    expect(notice()).toBeNull();
  });

  it('says not confirmed when nobody can tell', async () => {
    answer = cutOff;
    await tapThrough('Start workout', 'Start');
    expect(notice()).toBe('Not confirmed.Look at this screen before you try again.');
    expect(sent).toHaveLength(1);
  });
});

describe('the phone lock', () => {
  beforeEach(async () => {
    usePhone();
    await show(idle());
    await show(idle({ workoutOffer: { ...OFFER } }));
  });

  it('starts locked, and opens after a hold of one second', async () => {
    expect(button('Start workout')).toBeNull();
    await act(async () => unlockButton()!.click());
    await pass(2000);
    expect(button('Start workout')).toBeNull();
    await unlock();
    expect(button('Start workout')).not.toBeNull();
    expect(sent).toEqual([]);
  });

  it.each([
    ['the page is hidden', hidePage],
    ['a set opens', () => show(midSet())],
  ])('locks again when %s', async (_name, leave) => {
    await unlock();
    await leave();
    await show(idle());
    expect(unlockButton()).not.toBeNull();
  });

  it('is not there on an iPad', async () => {
    useDevice(1180, 820, true);
    await show(idle({ workoutOffer: { ...OFFER } }));
    expect(unlockButton()).toBeNull();
    expect(button('Start workout')).not.toBeNull();
  });
});

describe('after a workout', () => {
  const summary = '#/summary';
  /** The page knows a workout ended from the rest it was showing when the session went. */
  async function endAWorkout(): Promise<void> {
    const rest = {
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
    await show(open({ rest }));
    await show(idle());
  }

  it('calls the workout on offer the next one', async () => {
    await endAWorkout();
    expect(text('session-ended-stage')).toContain('Session complete');
    expect(text('workout-card')).toContain('Next workout');
  });

  it('does not move to the summary from under a question', async () => {
    window.location.hash = '#/';
    await endAWorkout();
    await tap('Start workout');
    await pass(20_000);
    expect(window.location.hash).toBe('#/');
    await tap('Cancel');
    await pass(8000);
    expect(window.location.hash).toBe(summary);
  });
});
