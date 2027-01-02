// @vitest-environment happy-dom
//
// What a tap on a workout button asks, sends and remembers, and the phone lock in front of it
// (VW-1143). The stores alone, against a stand-in server: no button is drawn here.
//
// MUTATION CONTROL: `spa-workout-taps.test.mutations.json`.

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Node 25 ships its own global `localStorage`, unusable without a file flag, and it
// shadows the DOM one; the store reads it at import, so this runs before any import.
vi.hoisted(() => {
  if (typeof globalThis.localStorage?.getItem === 'function') return;
  const storage = { getItem: () => null, setItem: () => undefined };
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });
});

import type { Snapshot } from '../spa/adapter.js';
import { forgetWriteToken } from '../spa/api-client.js';
import { isLocked, lock, lockStore, unlock } from '../../ui/control/control-lock.js';
import {
  ask,
  cancelQuestion,
  confirmQuestion,
  isWorkoutBusy,
  workoutStore,
  type WorkoutQuestion,
} from '../../ui/control/workout-taps.js';
import { dashboardStore } from '../spa/store.js';

const FRESHNESS = {
  bootId: 'boot-1',
  sessionId: null,
  exercise: null,
  lastSetId: null,
  serverTime: 1,
};
const START: WorkoutQuestion = { kind: 'start', workoutId: 'day-a', name: 'Day A' };
const NEXT: WorkoutQuestion = { kind: 'next', exerciseId: 'cable-row', name: 'Cable Row' };
const END: WorkoutQuestion = { kind: 'end' };

type Answer = () => Promise<Response>;
/** Every command posted, and every result asked for. */
let sent: { path: string; body: Record<string, unknown> }[];
let asked: string[];
/** What the server does with a command, and with the nth question about its result. */
let answer: Answer;
let results: Answer[];
let isSnapshotStuck: boolean;

const reply =
  (body: unknown, status = 200): Answer =>
  () =>
    Promise.resolve(Response.json(body, { status }));
const ok = reply({ outcome: 'ok', result: null });
const refused = reply({ outcome: 'refused', error: 'set_open', message: 'raw' }, 409);
const failed = (error: string) => reply({ outcome: 'failed', error, message: 'raw' });
const cutOff: Answer = () => Promise.reject(new Error('gone'));
const never: Answer = () => new Promise(() => undefined);

const NO_SETS = { active: null, completed: [] };
const idle = (over: Partial<Snapshot> = {}): Snapshot => ({
  session: null,
  devices: [],
  sets: NO_SETS,
  mayBeLoaded: false,
  freshness: FRESHNESS,
  ...over,
});
const midSet = idle({ sets: { ...NO_SETS, active: { setId: 'set-1', reps: [], repCount: 0 } } });
let served: Snapshot;

/** Like `fetch`: whatever the server does, a cancelled request ends. */
const orAborted = (response: Promise<Response>, init?: RequestInit): Promise<Response> =>
  Promise.race([
    response,
    new Promise<never>((_resolve, reject) =>
      init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))),
    ),
  ]);

function serve(url: string, init?: RequestInit): Promise<Response> {
  if (url === '/api/bootstrap') return reply({ token: 't' })();
  if (url === '/api/snapshot') return orAborted((isSnapshotStuck ? never : reply(served))(), init);
  const path = url.slice('/api/control/'.length);
  if (init?.method === 'POST') {
    sent.push({ path, body: JSON.parse(String(init.body)) as Record<string, unknown> });
    return orAborted(answer(), init);
  }
  asked.push(path);
  return orAborted(results[Math.min(asked.length, results.length) - 1](), init);
}
vi.stubGlobal('fetch', serve);
afterAll(() => vi.unstubAllGlobals());

const show = (snapshot: Snapshot) => dashboardStore.getState().applySnapshot(snapshot, Date.now());
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const taps = () => workoutStore.getState();
const locked = () => isLocked(lockStore.getState());
/** Ask, wait out the double-tap guard, and confirm. */
async function tapThrough(question: WorkoutQuestion): Promise<void> {
  ask(question);
  await pass(400);
  void confirmQuestion();
  await pass(0);
}
function hidePage(): void {
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  document.dispatchEvent(new Event('visibilitychange'));
  visibility.mockRestore();
}
function useDevice(width: number, height: number): void {
  vi.stubGlobal('screen', { width, height });
  window.matchMedia = ((query: string) => ({
    matches: query.includes('coarse'),
  })) as unknown as typeof window.matchMedia;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  sent = [];
  asked = [];
  answer = ok;
  results = [reply({ outcome: 'unknown' })];
  isSnapshotStuck = false;
  served = idle();
  forgetWriteToken();
  useDevice(1180, 820);
  lock();
  workoutStore.setState(workoutStore.getInitialState());
  show(idle());
});
afterEach(() => vi.useRealTimers());

describe('a tap', () => {
  it.each([
    [START, 'start-workout', { workoutId: 'day-a' }],
    [NEXT, 'next-exercise', { exerciseId: 'cable-row' }],
    [END, 'end-workout', {}],
  ])('sends what was asked, with the freshness untouched: %o', async (question, path, fields) => {
    ask(question);
    await pass(400);
    expect(sent).toEqual([]);
    void confirmQuestion();
    await pass(0);
    const actionId = expect.any(String) as string;
    expect(sent).toEqual([{ path, body: { ...fields, freshness: FRESHNESS, actionId } }]);
    expect(isWorkoutBusy(taps())).toBe(false);
  });

  it('sends nothing for a double tap, or after a cancel', async () => {
    ask(START);
    await pass(399);
    await confirmQuestion();
    cancelQuestion();
    await pass(400);
    await confirmQuestion();
    expect(sent).toEqual([]);
  });

  it('sends once while the answer is out, and takes no other question', async () => {
    answer = never;
    await tapThrough(START);
    void confirmQuestion();
    ask(END);
    cancelQuestion();
    await pass(0);
    expect(taps()).toMatchObject({ isSending: true, question: START });
    expect(sent).toHaveLength(1);
  });

  it.each([
    ['a set opens', () => show(midSet)],
    ['the page is hidden', hidePage],
  ])('drops the question when %s', (_name, happen) => {
    ask(END);
    happen();
    expect(taps().question).toBeNull();
  });
});

describe('a question whose workout changed under it', () => {
  const on = (sessionId: string | null, exercise: string | null, bootId = 'boot-1') =>
    idle({ freshness: { ...FRESHNESS, bootId, sessionId, exercise } });
  const confirmAfter = async (question: WorkoutQuestion, changed: Snapshot): Promise<void> => {
    show(on('sess-1', 'cable-press'));
    ask(question);
    await pass(400);
    show(changed);
    await confirmQuestion();
  };

  it.each([
    ['End, once another session is open', END, on('sess-2', 'cable-press')],
    ['End, once the session has ended', END, on(null, null)],
    ['End, once the server started again', END, on('sess-1', 'cable-press', 'boot-2')],
    ['Next, once another session is open', NEXT, on('sess-2', 'cable-press')],
    ['Next, once the coach moved to another lift', NEXT, on('sess-1', 'cable-row')],
    ['Start, once another session is open', START, on('sess-2', 'cable-press')],
  ])('sends nothing for %s', async (_name, question, changed) => {
    await confirmAfter(question, changed);
    expect(taps().question).toBeNull();
    expect(sent).toEqual([]);
  });

  it('still ends the same workout after the lift changed', async () => {
    await confirmAfter(END, on('sess-1', 'cable-row'));
    expect(sent).toMatchObject([{ path: 'end-workout' }]);
  });
});

describe('what is left to read afterwards', () => {
  it('keeps a refusal for 8 seconds', async () => {
    answer = refused;
    await tapThrough(START);
    expect(taps().notice).toEqual({ outcome: 'refused', error: 'set_open' });
    await pass(7999);
    expect(taps().notice).not.toBeNull();
    await pass(1);
    expect(taps().notice).toBeNull();
  });

  it('keeps a failure until the next tap', async () => {
    answer = failed('end_failed');
    await tapThrough(END);
    await pass(60_000);
    expect(taps().notice).toMatchObject({ outcome: 'failed', error: 'end_failed' });
    ask(END);
    expect(taps().notice).toBeNull();
  });

  it('drops it when a set opens', async () => {
    answer = failed('half_moved');
    await tapThrough(NEXT);
    show(midSet);
    expect(taps().notice).toBeNull();
  });

  it('drops "may still be loaded" once every unit reads unloaded, and no other', async () => {
    served = idle({ mayBeLoaded: true });
    answer = failed('may_be_loaded');
    await tapThrough(END);
    expect(taps().notice).not.toBeNull();
    show(idle());
    expect(taps().notice).toBeNull();

    answer = failed('end_failed');
    await tapThrough(END);
    show(idle());
    expect(taps().notice).not.toBeNull();
  });

  it('keeps "may still be loaded" while the only unloaded snapshot is an old one', async () => {
    show(idle());
    answer = failed('may_be_loaded');
    isSnapshotStuck = true;
    await tapThrough(END);
    await pass(3000);
    expect(taps().isSending).toBe(false);
    dashboardStore.getState().tick(Date.now());
    expect(taps().notice).not.toBeNull();
    show(idle());
    expect(taps().notice).toBeNull();
  });

  it('waits 3 seconds at most for the new snapshot', async () => {
    isSnapshotStuck = true;
    await tapThrough(START);
    await pass(2999);
    expect(taps().isSending).toBe(true);
    await pass(1);
    expect(taps().isSending).toBe(false);
  });
});

describe('a tap the server turned away', () => {
  it.each([
    [400, 'invalid_input'],
    [403, 'control_off'],
    [404, 'not_found'],
  ])('did not run, and says why, on %i %s', async (status, error) => {
    answer = reply({ error, message: 'x' }, status);
    await tapThrough(START);
    expect(taps()).toMatchObject({ isSending: false, notice: { outcome: 'refused', error } });
    expect(asked).toEqual([]);
  });

  it.each([
    ['a 404 with no words of its own', () => Promise.resolve(new Response('', { status: 404 }))],
    ['a server error', reply({ error: 'internal', message: 'x' }, 500)],
  ])('may have run after %s, so its result is asked for', async (_name, response) => {
    answer = response;
    results = [ok];
    await tapThrough(START);
    expect(asked).toEqual([sent[0].body.actionId]);
    expect(taps().notice).toBeNull();
  });
});

describe('a request that was cut off', () => {
  it('asks for the result by its id, and never sends the command again', async () => {
    answer = cutOff;
    results = [cutOff, reply({ outcome: 'running' }), ok];
    await tapThrough(START);
    expect(taps().isSending).toBe(true);
    await pass(2000);
    expect(isWorkoutBusy(taps())).toBe(false);
    expect(asked).toEqual(Array(3).fill(sent[0].body.actionId));
    expect(sent).toHaveLength(1);
  });

  it('is given up after 10 seconds, and then asked about', async () => {
    answer = never;
    results = [failed('start_failed')];
    await tapThrough(START);
    await pass(9999);
    expect(asked).toEqual([]);
    await pass(1);
    expect(taps().notice).toMatchObject({ outcome: 'failed', error: 'start_failed' });
    expect(sent).toHaveLength(1);
  });

  it.each([
    ['the server does not know', reply({ outcome: 'unknown' })],
    ['nobody answers', cutOff],
    ['every connection is dead', never],
    ['it is still running', reply({ outcome: 'running' })],
    ['the answer cannot be read', reply({})],
  ])('is never taken as done when %s', async (_name, result) => {
    answer = cutOff;
    results = [result];
    await tapThrough(START);
    await pass(20_000);
    expect(taps()).toMatchObject({ isSending: false, notice: { outcome: 'unknown' } });
    expect(sent).toHaveLength(1);
  });
});

describe('the phone lock', () => {
  beforeEach(() => useDevice(390, 844));

  it('takes no question until it is unlocked', () => {
    ask(START);
    expect(taps().question).toBeNull();
    unlock();
    ask(START);
    expect(taps().question).toEqual(START);
  });

  it('locks again 15 seconds after the last touch, and drops the question', async () => {
    unlock();
    ask(START);
    await pass(14_000);
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    await pass(14_999);
    expect(taps().question).toEqual(START);
    await pass(1);
    expect(locked()).toBe(true);
    expect(taps().question).toBeNull();
  });

  it.each([
    ['the page is hidden', hidePage],
    ['a set opens', () => show(midSet)],
  ])('locks again when %s', (_name, happen) => {
    unlock();
    happen();
    expect(locked()).toBe(true);
  });

  it('keeps waiting for an answer when it locks', async () => {
    answer = never;
    unlock();
    await tapThrough(START);
    hidePage();
    expect(taps()).toMatchObject({ isSending: true, question: START });
  });

  it('is not there on an iPad', () => {
    useDevice(820, 1180);
    expect(locked()).toBe(false);
  });
});
