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
  MID_SET,
  NO_OFFER,
  OFFER,
  rest,
  unit,
} from '../../ui/control/__tests__/load-card-fixture.js';
import type { LiveModel } from '../spa/live-stream.js';
import type * as Lock from '../../ui/control/control-lock.js';
import type * as Taps from '../../ui/control/load-taps.js';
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

/** Give each unit one finished set, lifted at 30 on a cable. */
function afterASet(snapshot: Snapshot, setPurpose: 'working' | 'warmup' = 'working'): Snapshot {
  const isBar = snapshot.devices!.length > 1;
  const devices = snapshot.devices!.map((held) => {
    const set = { setId: `done-${held.slotId}`, reps: [], repCount: 8, setPurpose };
    const side = held.slotId as 'left' | 'right';
    const pair = isBar ? ({ bilateralGroupId: 'pair', side, coupling: 'rigid' } as const) : {};
    const done = { set, device: { connected: true, weightLbs: 30 }, ...pair };
    return { ...held, sets: { active: null, completed: [done] } };
  });
  return { ...snapshot, devices, sets: devices[0].sets };
}

const MOVING: LiveModel = {
  connected: true,
  phase: 'con',
  phaseElapsedMs: 0,
  velocity: 0.5,
  position: 100,
  force: 60,
  repInProgress: 1,
  lastRep: null,
  peakForce: 0,
};

/** Then one lighter set on each unit, at 20 on a cable, that the list does not count. */
function thenTechnique(snapshot: Snapshot): Snapshot {
  const devices = snapshot.devices!.map((held) => {
    const first = held.sets!.completed![0];
    const set = { ...first.set, setId: `light-${held.slotId}`, setPurpose: 'technique' as const };
    const pair = first.side === undefined ? {} : { bilateralGroupId: 'light-pair' };
    const light = { ...first, ...pair, set, device: { connected: true, weightLbs: 20 } };
    return { ...held, sets: { active: null, completed: [first, light] } };
  });
  return { ...snapshot, devices, sets: devices[0].sets };
}

function withOpenSet(snapshot: Snapshot): Snapshot {
  const active = { setId: 'open', reps: [], repCount: 0 };
  const devices = snapshot.devices!.map((held) => ({ ...held, sets: { ...held.sets!, active } }));
  return { ...snapshot, devices, sets: devices[0].sets };
}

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
  taps = await import('../../ui/control/load-taps.js');
  lock = await import('../../ui/control/control-lock.js');
  served = resting();
  // The app's own 2 s poll goes on a clock that never moves. The page shows the time it opened
  // at, and some tests look for a stray 35 on it.
  vi.useFakeTimers({
    toFake: ['setInterval', 'clearInterval', 'Date'],
    now: new Date('2026-01-05T10:00:00Z'),
  });
  await act(async () => void (await import('../spa/main.js')));
  vi.useRealTimers();
});
afterAll(() => vi.unstubAllGlobals());

beforeEach(async () => {
  // The page shows the time, which must hold none of the loads looked for.
  const now = new Date('2026-03-20T12:00:00.000Z');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now });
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

  it('asks how the two units are joined, in place of the load, and sends the answer', async () => {
    const ask = { exerciseId: 'cable-squat', options: ['each_side', 'one_bar'] as const };
    const offeredLoad = { kind: 'none', reason: 'units_not_stated', message: 'raw', ask } as const;
    await show(resting({ offeredLoad: offeredLoad as never }));
    expect(text('load-card')).toBe(
      'How are the two units joined for this lift?One each sidelb eachOne barlb total' +
        'You are asked once. You can change it later on the lift.',
    );
    answer = reply({ outcome: 'failed', error: 'answer_not_saved' });
    await tap('One bar, lb total');
    await pass(0);
    expect(sent).toMatchObject([
      { path: 'set-units-joined', body: { exerciseId: 'cable-squat', joined: 'one_bar' } },
    ]);
    expect(text('units-joined-message')).toBe('Your answer was not saved. Tap it again.');
  });

  it('lets the lifter pick a first weight, and sends nothing before Apply', async () => {
    const first = { id: 'first-1', slots: ['left', 'right'], minLbs: 5, maxLbs: 17 };
    const none = { ...NO_OFFER.offeredLoad!, first };
    served = resting({ offeredLoad: none as never });
    await show(served);
    expect(text('load-card')).toContain(
      'First weight10lb total(5 each)−5each unit+5each unitApply',
    );
    expect(text('load-card')).toContain('On the units now70lb total(35 each)');
    expect([isOff('First weight −5'), isOff('First weight +5')]).toEqual([true, false]);
    await tap('First weight +5');
    await tap('First weight +5');
    expect(isOff('First weight +5')).toBe(true);
    await pass(0);
    expect(sent).toEqual([]);

    await tap('Apply');
    await pass(0);
    expect(sent).toMatchObject([
      { path: 'set-first-load', body: { firstId: 'first-1', perUnitLbs: 15 } },
    ]);
    expect(text('load-message')).toBe('Set and confirmed30 lb total (15 each)');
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

describe('the page before the first set', () => {
  const ready = (over: Partial<Snapshot> = {}) => resting({ rest: null, ...over });
  const offering = (none: object, over: Partial<Snapshot> = {}) =>
    ready({ offeredLoad: { ...NO_OFFER.offeredLoad!, ...none } as never, ...over });
  const ask = { exerciseId: 'cable-squat', options: ['each_side', 'one_bar'] };
  const FIRST = { id: 'first-1', slots: ['left', 'right'], minLbs: 5, maxLbs: 200 };
  const withPlan = (weightLbs: number | null) =>
    act(async () => store.getState().applyHistorical({ prescription: planOf(weightLbs, true) }));
  const free = [unit('left', 35), unit('right', 35)].map((entry) => ({
    ...entry,
    loadState: 'unloaded' as const,
  }));

  it.each([
    ['while it asks how the units are joined', { ask }],
    ['before a first weight is applied', { first: { ...FIRST, isApplied: false } }],
  ])('says weight to find, and not what the units hold or the plan says, %s', async (_, none) => {
    for (const planned of [null, 80]) {
      await withPlan(planned);
      await show(offering(none));
      expect(text('exercise-header')).toContain('@ weight to find');
      expect(text('exercise-header')).not.toMatch(/35|80|lbs/);
    }
  });

  it('gives the first weight once it is applied, whatever the plan said', async () => {
    await withPlan(80);
    await show(offering({ first: { ...FIRST, isApplied: true } }));
    expect(text('exercise-header')).not.toContain('weight to find');
    expect(text('exercise-header')).toContain('35 + 35 lbs');
  });

  it('says nothing of free cables while it asks, and a lot of loaded ones', async () => {
    await show(offering({ ask, slots: undefined }, { devices: free }));
    expect(find('idle-load')).toBeNull();
    await show(offering({ ask, slots: undefined }));
    expect(find('idle-load')).not.toBeNull();
  });

  it('has the card above the stage, and the weight on the card alone', async () => {
    await show(ready());
    expect(text('load-card')).toContain('On the units now70lb total(35 each)');
    expect(text('empty-live-stage')).toContain('Start the first set');
    expect(find('idle-load')).toBeNull();
    expect(text('exercise-header')).toContain('35 + 35 lbs');
  });

  it('keeps the word on a bar whose load the card cannot give', async () => {
    await show(ready({ devices: [unit('left', 35), unit('right')] }));
    expect(find('load-card')).not.toBeNull();
    expect(text('empty-live-stage')).toContain('treat the bar as loaded');
  });

  it('has no card where the page may not set a load', async () => {
    await show(ready({ control: 'workout' }));
    expect(find('load-card')).toBeNull();
    expect(find('idle-load')).not.toBeNull();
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

  it('is not there in a set of that lift, unless the set runs on the unit', async () => {
    const active = MID_SET.sets.active;
    const inSet = (slotId: string): Snapshot => ({
      ...MID_SET,
      ...onRight,
      devices: [unit('left', 35), unit('right', 35)].map((entry) =>
        entry.slotId === slotId ? { ...entry, sets: { ...entry.sets, active } } : entry,
      ),
    });
    await show(inSet('right'));
    expect(find('load-card')).toBeNull();
    await show(inSet('left'));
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

  it.each([
    ['the next lift has no planned load', resting({ ...NEXT_LIFT, ...NO_OFFER })],
    ['a set is open', { ...MID_SET, rest: null }],
    ['no workout is open', resting({ session: null, rest: null })],
  ])('has no button when %s', async (_name, snapshot) => {
    await show(snapshot);
    expect(text('load-unconfirmed')).toContain("Check both units' screens.");
    expect(document.querySelectorAll('[data-testid="load-card"]')).toHaveLength(1);
    expect(find('load-card')!.querySelector('[role="button"], button')).toBeNull();
  });

  it.each([true, false])('names the release only while its button is up (%s)', async (isUp) => {
    await show(resting({ ...NEXT_LIFT, ...NO_OFFER, mayBeLoaded: isUp }));
    expect(button('Release load') !== null).toBe(isUp);
    expect(text('load-unconfirmed')!.includes('Or release the load.')).toBe(isUp);
  });

  it('leaves no word about starting a set under it', async () => {
    const before = { ...rest(), rest: null };
    await show(before);
    expect(text('empty-live-stage')).not.toContain('Start the first set');
    await act(async () => taps.loadStore.setState({ unconfirmed: null }));
    expect(text('empty-live-stage')).toContain('Start the first set');
  });

  it.each([
    ['one unit', oneUnit({ rest: null })],
    ['a shared bar', resting({ rest: null })],
  ])('shows no weight on the waiting page, for %s', async (_name, snapshot) => {
    const unnamed: Partial<Snapshot> = { offeredLoad: undefined };
    await show({ ...snapshot, ...unnamed });
    expect(find('idle-load')).toBeNull();
    await act(async () => taps.loadStore.setState({ unconfirmed: null }));
    expect(find('idle-load')).not.toBeNull();
  });

  describe.each([
    ['a bar', resting, 80, '80 lbs total (40 each)', '70', 60, '30 + 30 lbs · cables only'],
    ['one unit', oneUnit, 40, null, '35', 30, null],
  ] as const)('on %s', (_name, page, weightLbs, caption, held, lifted, liftedCaption) => {
    const showPlan = async (planned: number | null, over: Partial<Snapshot>): Promise<void> => {
      const prescription = planOf(planned, caption !== null);
      await act(async () => store.getState().applyHistorical({ prescription }));
      await show(page(over));
    };
    const rail = () => document.body.textContent!.replace(text('load-card')!, '');

    it.each([
      ['a rest', {}],
      ['the page before the first set', { rest: null }],
    ])('gives the plan above the card and in the list, in %s', async (_when, over) => {
      await showPlan(weightLbs, over);
      expect(text('exercise-header')).toContain(`3 × 8 @ ${weightLbs}`);
      expect(rail()).toContain(`3 × 8 @ ${weightLbs}`);
      expect(rail()).not.toContain('35');
      expect(rail()).not.toContain('70');
      expect(text('rail-bar-captions')).toBe(caption && `Cable Squat · ${caption}`);
      // The list keeps the plan until a set is logged (VW-1273), and the header has the units' load.
      await act(async () => taps.loadStore.setState({ unconfirmed: null }));
      const list = document.querySelector('[data-testid="session-rail"]')!.textContent;
      expect(list).toContain(`3 × 8 @ ${weightLbs}`);
      expect(list).not.toContain(held);
    });

    it.each([
      ['a planned weight', weightLbs, String(weightLbs)],
      ['no planned weight', null, '—'],
    ])(
      'keeps the weight of a finished set in the list, with %s',
      async (_plan, planned, header) => {
        const prescription = planOf(planned, true);
        await act(async () => store.getState().applyHistorical({ prescription }));
        await show(afterASet(page()));
        expect(text('exercise-header')).toContain(`3 × 8 @ ${header}`);
        expect(rail()).toContain(`1 × 8 @ ${lifted}`);
        if (liftedCaption === null) expect(text('rail-bar-captions')).toBeNull();
        else expect(text('rail-bar-captions')).toContain(`Cable Squat · ${liftedCaption}`);
        expect(text('rail-bar-captions') ?? '').not.toContain('80');
      },
    );

    it('gives the plan after a warm-up, which the list does not count', async () => {
      await showPlan(weightLbs, {});
      await show(afterASet(page(), 'warmup'));
      expect(rail()).toContain(`3 × 8 @ ${weightLbs}`);
      expect(text('rail-bar-captions')).toBe(caption && `Cable Squat · ${caption}`);
    });

    it('gives a dash with no planned weight', async () => {
      await showPlan(null, { rest: null });
      expect(text('exercise-header')).toContain('3 × 8 @ —');
      expect(rail()).toContain('3 × 8 @ —');
      expect(rail()).not.toContain('35');
      expect(rail()).not.toContain('70');
    });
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

describe.each([
  ['a bar', resting, 60, 70, '30 + 30 lbs', '35 + 35 lbs'],
  ['one unit', oneUnit, 30, 35, null, null],
] as const)(
  'the list after a set, with the load changed since, on %s',
  (_name, page, lifted, held, liftedCaption, heldCaption) => {
    afterEach(() => act(async () => store.getState().setLive(null, 'left')));

    it('keeps the weight the set was lifted at', async () => {
      await show(afterASet(page()));
      expect(document.body.textContent).toContain(`1 × 8 @ ${lifted}`);
      if (liftedCaption !== null) expect(text('rail-bar-captions')).toContain(liftedCaption);
    });

    it.each([false, true])(
      'keeps it after a lighter set the list does not count, with the load in doubt %s',
      async (isInDoubt) => {
        if (isInDoubt) {
          answer = notConfirmed;
          await tap('Apply');
          await pass(0);
        }
        await show(thenTechnique(afterASet(page())));
        expect(find('load-unconfirmed') !== null).toBe(isInDoubt);
        expect(document.body.textContent).toContain(`1 × 8 @ ${lifted}`);
        if (liftedCaption !== null) expect(text('rail-bar-captions')).toContain(liftedCaption);
      },
    );

    it('heads the set just completed with its own weight, or with the planned one', async () => {
      await show(afterASet(page()));
      expect(document.body.textContent).toContain(`Cable Squat1 × — @ ${lifted} lbs`);
      const prescription = planOf(held + 10, true);
      await act(async () => store.getState().applyHistorical({ prescription }));
      expect(document.body.textContent).toContain(`Cable Squat3 × 8 @ ${held + 10} lbs`);
    });

    it('gives the weight in use once the next set is open', async () => {
      await show(withOpenSet(afterASet(page({ rest: null }))));
      await act(async () => store.getState().setLive(MOVING, 'left'));
      expect(document.body.textContent).toContain(`2 × 8 @ ${held}`);
      if (heldCaption !== null) expect(text('rail-bar-captions')).toContain(heldCaption);
    });

    it('counts one set in the rest after it, with its last reading still up', async () => {
      await act(async () => store.getState().setLive(MOVING, 'left'));
      await show(afterASet(page()));
      expect(document.body.textContent).toContain(`1 × 8 @ ${lifted}`);
    });

    it('gives the weight in use after a warm-up, which the list does not count', async () => {
      await show(afterASet(page(), 'warmup'));
      expect(document.body.textContent).toContain(`0 × 8 @ ${held}`);
    });
  },
);
