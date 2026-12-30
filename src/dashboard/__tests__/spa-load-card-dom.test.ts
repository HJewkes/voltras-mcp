// @vitest-environment happy-dom
//
// The load card on the real app (VW-1143): `main.tsx` mounted with synthetic snapshots and a
// stand-in server. What the stores behind it do is in `spa-load-taps.test.ts`.
//
// MUTATION CONTROL: `spa-load-card-dom.test.mutations.json`.

import { act } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { PrescriptionView, Snapshot } from '../spa/adapter.js';
import {
  FRESHNESS,
  NO_OFFER,
  OFFER,
  rest,
  unit,
} from '../spa/control/__tests__/load-card-fixture.js';
import type * as Lock from '../spa/control/control-lock.js';
import type * as Taps from '../spa/control/load-taps.js';
import type * as Store from '../spa/store.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Node 25 ships its own global `localStorage`, unusable without a file flag, and it
// shadows the DOM one; the store reads it at import, so this runs before any import.
vi.hoisted(() => {
  if (typeof globalThis.localStorage?.getItem === 'function') return;
  const storage = { getItem: () => null, setItem: () => undefined };
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });
});

type Answer = () => Promise<Response>;
let store: typeof Store.dashboardStore;
let taps: typeof Taps;
let lock: typeof Lock;
let sent: { path: string; body: Record<string, unknown> }[];
let answer: Answer;
let served: Snapshot;

const reply =
  (body: unknown, status = 200): Answer =>
  () =>
    Promise.resolve(Response.json(body, { status }));
const ok = reply({ outcome: 'ok', result: null });
const notConfirmed = reply({ outcome: 'failed', error: 'load_changed' });

function serve(url: string, init?: RequestInit): Promise<Response> {
  if (url === '/api/bootstrap') return Promise.resolve(Response.json({ token: 't' }));
  if (url === '/api/snapshot') return Promise.resolve(Response.json(served));
  if (init?.method !== 'POST') return Promise.reject(new Error('gone'));
  const path = url.slice('/api/control/'.length);
  sent.push({ path, body: JSON.parse(String(init.body)) as Record<string, unknown> });
  return answer();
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
/** Two units on one bar in a rest: 80 planned in total, 70 on the units. */
const resting = (over: Partial<Snapshot> = {}) => rest({ rest: TIMER, ...over });
const oneUnit = (over: Partial<Snapshot> = {}) =>
  resting({
    devices: [unit('left', 35)],
    offeredLoad: { ...OFFER, slots: ['left'] },
    ...over,
  });
const NEXT_LIFT: Partial<Snapshot> = {
  freshness: { ...FRESHNESS, exercise: 'cable-fly' },
  offeredLoad: { ...OFFER, id: 'offer-2', perUnitLbs: 25, totalLbs: 50, slots: ['left', 'right'] },
};

/** Three sets of 8. A bar's weight counts both cables. */
function planOf(weightLbs: number | null, isBar: boolean): PrescriptionView {
  const row = {
    exerciseId: 'cable-squat',
    name: 'Cable Squat',
    order: 0,
    active: true,
    sets: 3,
    repsLow: 8,
    ...(weightLbs === null ? {} : { weightLbs }),
    ...(isBar && weightLbs !== null
      ? { weightReading: { counts: 'total', eachLbs: weightLbs / 2 } as const }
      : {}),
  };
  const { sets, repsLow } = row;
  return { sets, repsLow, ...(weightLbs === null ? {} : { weightLbs }), exercises: [row] };
}

async function show(snapshot: Snapshot): Promise<void> {
  served = snapshot;
  await act(async () => store.getState().applySnapshot(snapshot, Date.now()));
}
function useDevice(width: number, height: number): void {
  vi.stubGlobal('screen', { width, height });
  window.matchMedia = ((query: string) => ({
    matches: query.includes('coarse'),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as unknown as typeof window.matchMedia;
}

const find = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const text = (id: string) => find(id)?.textContent ?? null;
const button = (label: string) =>
  document.querySelector<HTMLButtonElement>(
    `[role="button"][aria-label="${label}"], button[aria-label="${label}"]`,
  );
const isOff = (label: string) =>
  button(label)!.getAttribute('aria-disabled') === 'true' || button(label)!.disabled;
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const tap = (label: string) => act(async () => button(label)!.click());

beforeAll(async () => {
  vi.stubGlobal('fetch', serve);
  document.body.innerHTML = '<div id="root"></div>';
  ({ dashboardStore: store } = await import('../spa/store.js'));
  taps = await import('../spa/control/load-taps.js');
  lock = await import('../spa/control/control-lock.js');
  served = resting();
  // The app's own 2 s poll goes on a clock that never moves.
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  await act(async () => void (await import('../spa/main.js')));
  vi.useRealTimers();
});
afterAll(() => vi.unstubAllGlobals());

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  sent = [];
  answer = ok;
  useDevice(1180, 820);
  await act(async () => {
    lock.lock();
    taps.loadStore.setState(taps.loadStore.getInitialState());
    store.getState().applyHistorical({ prescription: null });
  });
  await show(resting());
});
afterEach(() => vi.useRealTimers());

describe('the load card', () => {
  it('gives a bar its total and each share, and says what a step does', () => {
    expect(text('load-card')).toContain('Planned80lb total(40 each)Apply');
    expect(text('load-card')).toContain('On the units now70lb total(35 each)');
    expect(text('load-card')).toContain('5 lb on each unit is 10 lb in total.');
    expect(button('+5 each unit')).not.toBeNull();
  });

  it('gives one unit its own number', async () => {
    await show(oneUnit());
    expect(text('load-card')).toBe('Planned40lbApplyOn the unit now35lb−5+5');
  });

  it('calls a load under the plan after a break a lighter start', async () => {
    await show(resting({ offeredLoad: { ...OFFER, basis: 'return_load', slots: ['left'] } }));
    expect(text('load-card')).toContain('Lighter start40');
  });

  it('says why there is no planned load, and lets the lifter go lighter only', async () => {
    await show(resting(NO_OFFER));
    expect(text('load-message')).toBe('No planned loadAsk the coach.');
    expect([isOff('Apply'), isOff('+5 each unit'), isOff('−5 each unit')]).toEqual([
      true,
      true,
      false,
    ]);
  });

  it('has nothing to apply once the units hold the plan', async () => {
    await show(resting({ devices: [unit('left', 40), unit('right', 40)] }));
    expect(isOff('Applied')).toBe(true);
  });

  it.each(['off', 'release', 'workout'] as const)('is not there at level %s', async (control) => {
    await show(resting({ control }));
    expect(find('load-card')).toBeNull();
    expect(button('Skip')).not.toBeNull();
  });
});

describe('the line above the card', () => {
  const plan = planOf(80, true);
  const header = () => text('exercise-header');

  it('gives the plan while the card is there, and the units without it', async () => {
    await act(async () => store.getState().applyHistorical({ prescription: plan }));
    expect(header()).toContain('80 lbs total (40 each)');
    await show(resting({ control: 'workout' }));
    expect(header()).toContain('35 + 35 lbs');
  });
});

describe('a tap', () => {
  it('sends the load that was shown on an iPad, and says it is confirmed', async () => {
    served = resting({ devices: [unit('left', 40), unit('right', 40)] });
    await tap('Apply');
    await pass(0);
    expect(sent).toMatchObject([
      { path: 'apply-offered-load', body: { offerId: 'offer-1', shownLbs: 40 } },
    ]);
    expect(text('load-message')).toBe('Set and confirmed80 lb total (40 each)');
  });

  it('turns every button off while it is on its way', async () => {
    answer = () => new Promise(() => undefined);
    await tap('−5 each unit');
    expect(text('load-message')).toBe('Setting 60 lb total (30 each). Wait.');
    expect([isOff('Apply'), isOff('+5 each unit')]).toEqual([true, true]);
  });

  it('says why a load was refused, in words for a lifter', async () => {
    answer = reply({ outcome: 'refused', error: 'extra_load', message: 'raw' }, 409);
    await tap('Apply');
    await pass(0);
    expect(text('load-message')).toBe(
      'Not changed.A unit has chains or eccentric set. Ask the coach.',
    );
  });

  it('is asked about on a phone, once it is unlocked', async () => {
    useDevice(390, 844);
    await show(resting());
    expect(button('Apply')).toBeNull();
    await act(async () => lock.unlock());
    await tap('Apply');
    expect(text('load-question')).toContain('Set 80 lb total (40 each)?Now 70 lb total (35 each).');
    await pass(400);
    expect(sent).toEqual([]);
    await tap('Set 80 lb');
    expect(sent).toHaveLength(1);
  });
});

describe('a doubt about a unit the next lift does not use', () => {
  const onLeft = { ...NEXT_LIFT, offeredLoad: { ...OFFER, id: 'offer-2', slots: ['left'] } };
  const onRight = { ...NEXT_LIFT, offeredLoad: { ...OFFER, id: 'offer-3', slots: ['right'] } };
  beforeEach(async () => {
    await show(oneUnit({ devices: [unit('left', 35), unit('right', 35)] }));
    answer = notConfirmed;
    await tap('Apply');
    await pass(0);
    expect(find('load-unconfirmed')).not.toBeNull();
  });

  it('gives way to that lift, and is back with the next one that uses it', async () => {
    await show(resting(onRight));
    expect(find('load-unconfirmed')).toBeNull();
    expect(text('load-card')).toContain('Planned');
    await show(resting(onLeft));
    expect(find('load-unconfirmed')).not.toBeNull();
  });

  it.each([
    ['the server cannot name the units', { kind: 'none', reason: 'x', message: 'Ask.' } as const],
    ['there is no word about them', undefined],
  ])('stays while %s', async (_name, offeredLoad) => {
    await show(resting({ ...NEXT_LIFT, offeredLoad }));
    expect(find('load-unconfirmed')).not.toBeNull();
  });
});

describe('a load nobody could confirm', () => {
  beforeEach(async () => {
    answer = notConfirmed;
    await tap('Apply');
    await pass(0);
  });

  it('takes the place of the card, and offers the same load again', () => {
    expect(text('load-unconfirmed')).toBe("Not confirmed. Do not lift.Check both units' screens.");
    expect(text('load-card')).toContain('Tried to set 80 lb total (40 each).');
    expect(text('load-card')).not.toContain('Planned');
    expect(button('Set 80 lb total again')).not.toBeNull();
  });

  it('offers the load of the next lift, in full', async () => {
    await show(resting(NEXT_LIFT));
    expect(button('Set 80 lb total again')).toBeNull();
    await tap('Set 50 lb total (25 each)');
    expect(sent[1].body).toMatchObject({ offerId: 'offer-2', shownLbs: 25 });
  });

  it.each([true, false])('names the release only while its button is up (%s)', async (isUp) => {
    await show(resting({ ...NEXT_LIFT, ...NO_OFFER, mayBeLoaded: isUp }));
    expect(button('Release load') !== null).toBe(isUp);
    expect(text('load-unconfirmed')!.includes('Or release the load.')).toBe(isUp);
  });

  it('speaks of one unit when only one is in doubt', async () => {
    await show(oneUnit());
    answer = notConfirmed;
    await act(async () => taps.loadStore.setState(taps.loadStore.getInitialState()));
    await tap('Apply');
    await pass(0);
    expect(text('load-unconfirmed')).toContain("Check the unit's screen.");
    expect(button('Set 40 lb again')).not.toBeNull();
  });
});
