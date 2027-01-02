// @vitest-environment happy-dom
//
// Connect on the start screen (VW-1303), on the real app: `main.tsx` mounted with synthetic
// snapshots and a stand-in server. What the command does is in `connect-units.test.ts`.
//
// MUTATION CONTROL: `spa-connect-dom.test.mutations.json`.

import { act } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ConnectResult, SideReport, SideResult } from '../../control/connect-units.js';
import type { Snapshot } from '../spa/adapter.js';
import type * as Taps from '../../ui/control/connect-taps.js';
import type * as Lock from '../../ui/control/control-lock.js';
import type * as Release from '../../ui/control/release-load.js';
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

type Side = 'left' | 'right';
const NO_SETS = { active: null, completed: [] };
const FRESH = { bootId: 'boot-1', sessionId: null, exercise: null, lastSetId: null, serverTime: 1 };
const TODAY = {
  id: 'day-a',
  name: 'Day A',
  exercises: [
    {
      exerciseId: 'lift-0',
      name: 'Lift 0',
      order: 0,
      active: false,
      sets: 3,
      repsLow: 8,
      weightLbs: 100,
      history: { isBarTotal: false, weeks: [], last: null },
    },
  ],
  plannedMinutes: 40,
  look: { muscles: [], lastTime: null },
};

let store: typeof Store.dashboardStore;
let taps: typeof Taps;
let lock: typeof Lock;
let release: typeof Release;
let workoutTaps: typeof WorkoutTaps;
let served: Snapshot;
let today: typeof TODAY | null = TODAY;
/** Every body posted to Connect. */
let sent: Record<string, unknown>[] = [];
/** What the server says of the command; `running` until a test sets it. */
let report: object;
let released: object;

function serve(url: string, init?: RequestInit): Promise<Response> {
  if (url === '/api/bootstrap') return Promise.resolve(Response.json({ token: 't' }));
  if (url === '/api/snapshot') return Promise.resolve(Response.json(served));
  if (url === '/api/todays-workout') return Promise.resolve(Response.json({ workout: today }));
  if (url === '/api/control/release-load') return Promise.resolve(Response.json(released));
  if (url === '/api/control/connect') {
    sent.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return Promise.resolve(Response.json(report));
  }
  if (url.startsWith('/api/control/')) return Promise.resolve(Response.json(report));
  return Promise.reject(new Error('gone'));
}

const unit = (slotId: Side, connected = true) => ({
  slotId,
  device: { connected },
  sets: NO_SETS,
  loadState: 'unknown' as const,
});
const withUnits = (sides: Side[], over: Partial<Snapshot> = {}): Snapshot => ({
  session: null,
  devices: sides.map((side) => unit(side)),
  sets: NO_SETS,
  control: 'load',
  freshness: FRESH,
  connecting: null,
  workoutOffer: sides.length > 0 ? { id: 'day-a', name: 'Day A', exercises: 1, sets: 3 } : null,
  ...over,
});

async function show(snapshot: Snapshot): Promise<void> {
  served = snapshot;
  await act(async () => store.getState().applySnapshot(snapshot, Date.now()));
}
const find = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const text = (id: string) => find(id)?.textContent ?? null;
const button = (label: string) =>
  find('start-bar')!.querySelector<HTMLElement>(`[aria-label="${label}"]`);
const buttons = () =>
  [...find('start-bar')!.querySelectorAll('[role="button"], button')].map((b) =>
    b.getAttribute('aria-label'),
  );
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const press = (label: string) => act(async () => button(label)!.click());

const side = (name: Side, result: SideResult, message: string | null = null): SideReport => ({
  side: name,
  result,
  mayBeLoaded: true,
  message,
});
const LOST_LEFT = 'The left unit was not found. Turn it on, then try again.';
const ended = (sides: SideReport[], over: Partial<ConnectResult> = {}) => {
  const result = { sides, unknownUnits: 0, ...over };
  const isOk = sides.every(({ message }) => message === null);
  return isOk
    ? { outcome: 'ok', result }
    : { outcome: 'failed', error: 'connect_incomplete', message: 'x', result };
};
/** Tap `label`, and have the command end at once with `answer` and the units in `after`. */
async function tapAndEnd(label: string, answer: object, after: Snapshot): Promise<void> {
  report = answer;
  served = after;
  await press(label);
  await pass(0);
}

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
  served = withUnits([]);
  ({ dashboardStore: store } = await import('../spa/store.js'));
  taps = await import('../../ui/control/connect-taps.js');
  lock = await import('../../ui/control/control-lock.js');
  release = await import('../../ui/control/release-load.js');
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
  report = { outcome: 'running' };
  released = { ok: true, sides: [{ slot: 'left', verdict: 'confirmed' }] };
  useDevice(1180, 820);
  await act(async () => {
    lock.lock();
    taps.connectStore.setState(taps.connectStore.getInitialState());
    release.releaseStore.setState(release.releaseStore.getInitialState());
    workoutTaps.workoutStore.setState(workoutTaps.workoutStore.getInitialState());
  });
  await show(withUnits([]));
  await pass(0);
});
afterEach(() => vi.useRealTimers());

describe('with no unit connected', () => {
  it('has Connect, and sends nothing until it is tapped', async () => {
    expect(buttons()).toEqual(['Connect']);
    expect(text('start-bar')).toBe('ConnectTurn on your units, then tap Connect.');
    await show(withUnits(['left']));
    await show(withUnits([], { freshness: { ...FRESH, bootId: 'boot-2' } }));
    await pass(300_000);
    expect(sent).toEqual([]);
  });

  it('only says so where a screen may not connect', async () => {
    await show(withUnits([], { control: 'release' }));
    expect(buttons()).toEqual([]);
    expect(text('start-bar')).toBe('No unit is connected.');
  });
});

describe('while the units connect', () => {
  it('says what it is doing, from the server, with no button to tap', async () => {
    await press('Connect');
    expect(text('connect-progress')).toBe('Looking for your units…');
    expect(buttons()).toEqual([]);
    await show(withUnits([], { connecting: { side: 'left' } }));
    expect(text('connect-progress')).toBe(
      'Connecting the left unit…If it asks, accept on the unit.',
    );
    await show(withUnits(['left'], { connecting: { side: 'right' } }));
    expect(text('connect-progress')).toContain('Connecting the right unit…');
    expect(button('Start workout')).toBeNull();
    expect(sent).toHaveLength(1);
  });

  it('waits out the whole 140 seconds, and sends nothing again', async () => {
    await press('Connect');
    await pass(140_000);
    expect(find('connect-progress')).not.toBeNull();
    expect(find('connect-notes')).toBeNull();
    report = ended([side('left', 'connected'), side('right', 'connected')]);
    served = withUnits(['left', 'right']);
    await pass(1000);
    expect(buttons()).toEqual(['Start workout']);
    expect(sent).toHaveLength(1);
  });

  it('shows on a screen that did not tap', async () => {
    await show(withUnits([], { connecting: { side: null } }));
    expect(text('connect-progress')).toBe('Looking for your units…');
    await show(withUnits([]));
    expect(buttons()).toEqual(['Connect']);
  });

  it('never says that a unit is free', async () => {
    await press('Connect');
    await show(withUnits(['left'], { connecting: { side: 'right' }, mayBeLoaded: true }));
    expect(text('start-bar')).not.toMatch(/load|free|released/i);
    expect(find('release-load')).not.toBeNull();
  });
});

describe('a release while the units connect', () => {
  const tapRelease = async () => {
    await act(async () => void release.sendRelease());
    await pass(0);
  };

  it('names the one unit it reached', async () => {
    await show(withUnits(['left'], { connecting: { side: 'right' }, mayBeLoaded: true }));
    await tapRelease();
    expect(text('release-result')).toBe('Left released');
  });

  it('says only Released at any other time', async () => {
    await show(withUnits(['left'], { mayBeLoaded: true }));
    await tapRelease();
    expect(text('release-result')).toBe('Released');
  });
});

describe('after a connect', () => {
  it('offers the other side beside Start with one unit here', async () => {
    const after = withUnits(['left']);
    await tapAndEnd('Connect', ended([side('left', 'connected')]), after);
    expect(buttons()).toEqual(['Start workout', 'Connect right']);
    expect(find('connect-notes')).toBeNull();
    await tapAndEnd('Connect right', ended([side('left', 'already_connected')]), after);
    expect(text('connect-notes')).toBe('No other unit was found. Turn it on, then try again.');
    expect(sent[1]).not.toHaveProperty('onlySide');
  });

  it('says it once when neither unit was found', async () => {
    const answer = ended([side('left', 'not_found', LOST_LEFT), side('right', 'not_found', 'b')]);
    await tapAndEnd('Connect', answer, withUnits([]));
    expect(text('start-bar')).toBe(
      'No unit was found. Turn on your units, then tap Connect.Connect',
    );
  });

  it.each(['units_in_use', 'bluetooth_not_ready', 'failed'] as const)(
    'gives what the server says to do after %s, once',
    async (result) => {
      const both = [side('left', result, 'Do this.'), side('right', result, 'Do this.')];
      await tapAndEnd('Connect', ended(both), withUnits([]));
      expect(text('connect-notes')).toBe('Do this.');
      expect(buttons()).toEqual(['Connect']);
    },
  );

  it('names the unit that was not accepted', async () => {
    const answer = ended([side('left', 'not_accepted', 'a'), side('right', 'connected')]);
    await tapAndEnd('Connect', answer, withUnits(['right']));
    expect(text('connect-notes')).toBe('Accept on the left unit, then try again.');
    expect(buttons()).toEqual(['Start workout', 'Connect left']);
  });

  it('drops what it said of a unit that connects later', async () => {
    const answer = ended([side('left', 'connected'), side('right', 'failed', 'No answer yet.')]);
    await tapAndEnd('Connect', answer, withUnits(['left']));
    expect(text('connect-notes')).toBe('No answer yet.');
    await show(withUnits(['left', 'right']));
    expect(find('connect-notes')).toBeNull();
    await show(withUnits(['left']));
    expect(find('connect-notes')).toBeNull();
  });

  it('drops an answer from before the server restarted', async () => {
    await tapAndEnd('Connect', ended([side('left', 'not_found', LOST_LEFT)]), withUnits([]));
    expect(text('connect-notes')).toBe(LOST_LEFT);
    await show(withUnits([], { freshness: { ...FRESH, bootId: 'boot-2' } }));
    expect(find('connect-notes')).toBeNull();
  });
});

describe('a unit with no saved side', () => {
  const ASK = 'Turn on only the left unit, then tap Left.';

  it('is named by the lifter, with only that one on', async () => {
    const both = [side('left', 'side_unknown', 'a'), side('right', 'side_unknown', 'b')];
    await tapAndEnd('Connect', ended(both, { unknownUnits: 2 }), withUnits([]));
    expect(text('connect-notes')).toBe(
      'Which unit is left, and which is right? Turn on only one, then tap its side.',
    );
    expect(buttons()).toEqual(['Left', 'Right']);
    await tapAndEnd('Left', ended([side('left', 'connected')]), withUnits(['left']));
    expect(sent[1]).toMatchObject({ onlySide: 'left' });
    expect(buttons()).toEqual(['Start workout', 'Connect right']);
  });

  it('is asked about beside the one that is here, without turning that one off', async () => {
    const answer = [side('left', 'already_connected'), side('right', 'side_unknown', 'only right')];
    await show(withUnits(['left']));
    await tapAndEnd('Connect right', ended(answer, { unknownUnits: 1 }), withUnits(['left']));
    expect(text('connect-notes')).toBe(
      'If the other unit that is on is your right one, tap Right.',
    );
    expect(buttons()).toEqual(['Start workout', 'Right']);
    await tapAndEnd('Right', ended(answer, { unknownUnits: 2 }), withUnits(['left']));
    expect(sent[1]).toMatchObject({ onlySide: 'right' });
  });

  it('can be tried again by name, or by looking for both', async () => {
    const unknown = [side('left', 'side_unknown', ASK), side('right', 'not_found', 'b')];
    await tapAndEnd('Connect', ended(unknown, { unknownUnits: 1 }), withUnits([]));
    expect(text('connect-notes')).toBe(`${ASK}b`);
    const other = [side('left', 'other_side', 'Saved as right.')];
    await tapAndEnd('Left', ended(other), withUnits([]));
    expect(text('connect-notes')).toBe('Saved as right.');
    expect(buttons()).toEqual(['Connect', 'Left']);
  });
});

describe('a tap that did not run, or that nobody can answer for', () => {
  it.each([
    ['connecting', 'The units were already being connected. Try again if one is missing.'],
    ['set_open', 'Finish the set first.'],
    ['command_in_flight', 'The coach or another screen is changing something. Try again soon.'],
    ['already_lent', 'The coach or another screen is changing something. Try again soon.'],
    ['transferring', 'The coach or another screen is changing something. Try again soon.'],
    ['screen_too_old', 'This screen was out of date. Look again before you tap.'],
  ])('says why after %s, for a while', async (error, words) => {
    await tapAndEnd('Connect', { outcome: 'refused', error }, withUnits([]));
    expect(text('connect-notes')).toBe(words);
    await pass(8000);
    expect(find('connect-notes')).toBeNull();
  });

  it('does not call an unknown end a failure of the units', async () => {
    await tapAndEnd('Connect', { outcome: 'unknown' }, withUnits([]));
    expect(text('connect-notes')).toBe(
      'No answer came back. If a unit is still missing, try again.',
    );
  });

  it('says that another coach session has the units', async () => {
    await tapAndEnd('Connect', { outcome: 'failed', error: 'LEASE_LOST' }, withUnits([]));
    expect(text('connect-notes')).toBe('Another coach session took the units.');
  });
});

describe('on a phone', () => {
  beforeEach(async () => {
    useDevice(390, 844);
    await show(withUnits([]));
  });

  it('is behind the lock', async () => {
    expect(buttons()).toEqual(['Unlock. Hold 1 second to connect']);
    await act(async () => void taps.tapConnect());
    expect(sent).toEqual([]);
    await act(async () => lock.unlock());
    await press('Connect');
    expect(sent).toHaveLength(1);
  });

  it('has one lock for Start and Connect', async () => {
    await show(withUnits(['left']));
    expect(buttons()).toEqual(['Unlock. Hold 1 second']);
    await act(async () => lock.unlock());
    expect(buttons()).toEqual(['Start workout', 'Connect right']);
  });

  it('has short words on three buttons, and says them in full', async () => {
    await show(withUnits(['left']));
    await act(async () => lock.unlock());
    const unknown = [side('right', 'side_unknown', 'Which one?')];
    await tapAndEnd('Connect right', ended(unknown), withUnits(['left']));
    const other = [side('right', 'other_side', 'Saved as left.')];
    await tapAndEnd('Right', ended(other), withUnits(['left']));
    expect(buttons()).toEqual(['Start workout', 'Connect right', 'Right']);
    expect(text('start-bar')).toContain('StartConnectRight');
  });
});

describe('on a day with nothing planned', () => {
  const unplanned = (sides: Side[], over: Partial<Snapshot> = {}) =>
    withUnits(sides, { workoutOffer: null, ...over });
  let reads = 0;
  /** A new offer and its end make the page read the plan again, as the next refresh would. */
  const plan = async (workout: typeof TODAY | null) => {
    today = workout;
    const workoutOffer = { id: `read-${String((reads += 1))}`, name: 'A', exercises: 1, sets: 1 };
    await show(withUnits([], { workoutOffer }));
    await pass(0);
  };
  beforeEach(async () => {
    await plan(null);
    await show(unplanned([]));
  });
  afterEach(() => plan(TODAY));

  it('has the same Connect, and sends nothing until it is tapped', async () => {
    expect(find('start-screen')).toBeNull();
    expect(buttons()).toEqual(['Connect']);
    expect(text('start-bar')).toBe('ConnectTurn on your units, then tap Connect.');
    await pass(300_000);
    expect(sent).toEqual([]);
  });

  it('has only a title above the bar, and says how to connect where there is no bar', async () => {
    expect(text('empty-live-stage')).toContain('No Voltra connected');
    expect(text('empty-live-stage')).not.toContain('Connect a Voltra');
    await show(unplanned(['left']));
    expect(text('empty-live-stage')).toContain('Waiting for a set');
    expect(text('empty-live-stage')).not.toContain('MCP');
    await show(unplanned([], { control: 'release' }));
    expect(text('empty-live-stage')).toContain('Connect a Voltra');
  });

  it('says the same while the units connect, and is gone once both are here', async () => {
    await press('Connect');
    expect(text('start-bar')).toBe('Looking for your units…');
    await show(unplanned(['left'], { connecting: { side: 'right' } }));
    expect(text('start-bar')).toBe('Connecting the right unit…If it asks, accept on the unit.');
    report = ended([side('left', 'connected'), side('right', 'connected')]);
    served = unplanned(['left', 'right']);
    await pass(1000);
    expect(find('start-bar')).toBeNull();
    expect(document.body.textContent).not.toContain('Start workout');
  });

  it('offers only the other side with one unit here', async () => {
    await tapAndEnd('Connect', ended([side('left', 'connected')]), unplanned(['left']));
    expect(buttons()).toEqual(['Connect right']);
  });

  it('says what went wrong in the same words', async () => {
    const answer = ended([side('left', 'not_found', LOST_LEFT), side('right', 'not_found', 'b')]);
    await tapAndEnd('Connect', answer, unplanned([]));
    expect(text('connect-notes')).toBe('No unit was found. Turn on your units, then tap Connect.');
    expect(buttons()).toEqual(['Connect']);
  });

  it('is behind the lock on a phone', async () => {
    useDevice(390, 844);
    await show(unplanned([]));
    expect(buttons()).toEqual(['Unlock. Hold 1 second to connect']);
  });

  it('is not there where a screen may not connect', async () => {
    await show(unplanned([], { control: 'release' }));
    expect(find('start-bar')).toBeNull();
  });

  it('leaves a workout that is offered before its list is read to its own card', async () => {
    await show(withUnits(['left']));
    expect(find('workout-card')).not.toBeNull();
    expect(find('start-bar')).toBeNull();
  });
});
