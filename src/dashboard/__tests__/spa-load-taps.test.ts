// @vitest-environment happy-dom
//
// What a tap on the load card sends, and how long "Not confirmed" lasts
// (VW-1143). The logic alone, against a stand-in server: no card is drawn here.
//
// MUTATION CONTROL: `spa-load-taps.test.mutations.json`.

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
import { lock, unlock } from '../../ui/control/control-lock.js';
import {
  confirmLoad,
  cancelLoad,
  loadStore,
  resumeLoad,
  tapLoad,
} from '../../ui/control/load-taps.js';
import { firstTarget, readLoadView, retryLoad } from '../../ui/control/load-view.js';
import { dashboardStore } from '../spa/store.js';
import {
  FRESHNESS,
  MID_SET,
  NO_OFFER,
  OFFER,
  rest,
  unit,
  view,
} from '../../ui/control/__tests__/load-card-fixture.js';

type Answer = () => Promise<Response>;
let sent: { path: string; body: Record<string, unknown> }[];
let asked: string[];
let answer: Answer;
let result: Answer;
let served: Snapshot;
/** While set, a refresh of the snapshot waits for it. */
let hold: Promise<void> | null;

const reply =
  (body: unknown, status = 200): Answer =>
  () =>
    Promise.resolve(Response.json(body, { status }));
const ok = reply({ outcome: 'ok', result: null });
const refused = (error: string) => reply({ outcome: 'refused', error, message: 'raw' }, 409);
const failed = reply({ outcome: 'failed', error: 'READ_BACK_MISMATCH', message: 'raw' });
const cutOff: Answer = () => Promise.reject(new Error('gone'));
const never: Answer = () => new Promise(() => undefined);

function serve(url: string, init?: RequestInit): Promise<Response> {
  if (url === '/api/bootstrap') return reply({ token: 't' })();
  if (url === '/api/snapshot') return (hold ?? Promise.resolve()).then(reply(served));
  const path = url.slice('/api/control/'.length);
  if (init?.method !== 'POST') {
    asked.push(path);
    const aborted = new Promise<never>((_resolve, reject) =>
      init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))),
    );
    return Promise.race([result(), aborted]);
  }
  sent.push({ path, body: JSON.parse(String(init.body)) as Record<string, unknown> });
  return answer();
}
vi.stubGlobal('fetch', serve);
afterAll(() => vi.unstubAllGlobals());

function show(snapshot: Snapshot): void {
  served = snapshot;
  dashboardStore.getState().applySnapshot(snapshot, Date.now());
}
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const taps = () => loadStore.getState();
const apply = view().apply!;
const heavier = view().heavier!;
async function tap(target = apply): Promise<void> {
  tapLoad(target);
  await pass(0);
}
/** The page is loaded again: its memory is gone, and the tab's storage is not. */
function reload(): void {
  loadStore.setState(loadStore.getInitialState());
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
  hold = null;
  answer = ok;
  result = reply({ outcome: 'unknown' });
  forgetWriteToken();
  sessionStorage.clear();
  useDevice(1180, 820);
  lock();
  reload();
  show(rest());
});
afterEach(() => vi.useRealTimers());

describe('a tap', () => {
  const actionId = expect.any(String) as string;
  it('sends the offer it showed, on the first tap on an iPad', async () => {
    await tap();
    const body = { offerId: 'offer-1', shownLbs: 40, freshness: FRESHNESS, actionId };
    expect(sent).toEqual([{ path: 'apply-offered-load', body }]);
  });

  it('sends a step with the load it started from', async () => {
    await tap(heavier);
    const body = { deltaLbs: 5, shownLbs: 35, freshness: FRESHNESS, actionId };
    expect(sent).toEqual([{ path: 'step-load', body }]);
  });

  it('is sent once while the answer is out', async () => {
    answer = never;
    await tap();
    await tap(heavier);
    expect(sent).toHaveLength(1);
    expect(taps()).toMatchObject({ sending: apply, answer: null });
  });

  it('needs the lock off and a second tap on a phone', async () => {
    useDevice(390, 844);
    await tap();
    expect(taps().question).toBeNull();
    unlock();
    await tap();
    await confirmLoad();
    expect(sent).toEqual([]);
    await pass(400);
    await confirmLoad();
    expect(sent).toHaveLength(1);
  });

  it.each([
    ['a cancel', cancelLoad],
    ['the phone locks', lock],
    ['a set opens', () => show(MID_SET)],
  ])('sends nothing after %s', async (_name, happen) => {
    useDevice(390, 844);
    unlock();
    await tap();
    happen();
    unlock();
    await pass(400);
    await confirmLoad();
    expect(sent).toEqual([]);
  });
});

describe('what is left to read afterwards', () => {
  it('says set only for an ok, and for 8 seconds', async () => {
    await tap();
    expect(taps()).toMatchObject({ answer: { outcome: 'ok', target: apply }, unconfirmed: null });
    await pass(8000);
    expect(taps().answer).toBeNull();
  });

  it('says why nothing was sent, with no doubt about the units', async () => {
    answer = refused('extra_load');
    await tap();
    const answered = { outcome: 'refused', error: 'extra_load' };
    expect(taps()).toMatchObject({ answer: answered, unconfirmed: null });
  });

  it.each([
    ['a failure', failed, ok],
    ['no answer and no result', cutOff, reply({ outcome: 'unknown' })],
    ['an answer nobody can read', reply({}), ok],
  ])('is not confirmed after %s, through time and a set', async (_name, sentAnswer, asking) => {
    answer = sentAnswer;
    result = asking;
    await tap();
    await pass(600_000);
    show(MID_SET);
    show(rest());
    await pass(0);
    expect(taps()).toMatchObject({ unconfirmed: apply, answer: null, sending: null });
    expect(sent).toHaveLength(1);
  });

  it.each([
    ['an ok', ok, null],
    ['one load on every unit', refused('load_changed'), null],
    ['a refusal that says nothing about the units', refused('may_be_loaded'), apply],
    ['another failure', failed, apply],
  ])('stays not confirmed until an answer about the units: %s', async (_name, second, left) => {
    answer = failed;
    await tap();
    answer = second;
    await tap();
    if (left === null) expect(taps().unconfirmed).toBeNull();
    else expect(taps().unconfirmed).toMatchObject(left);
  });
});

describe('a page that was loaded again', () => {
  it('is not confirmed until it hears, asks by the id, and never sends again', async () => {
    answer = never;
    await tap();
    reload();
    result = never;
    void resumeLoad();
    await pass(0);
    expect(taps().unconfirmed).toMatchObject(apply);
    result = ok;
    await pass(4000);
    expect(taps()).toMatchObject({ unconfirmed: null, answer: { outcome: 'ok' } });
    expect(new Set(asked)).toEqual(new Set([sent[0].body.actionId]));
    expect(sent).toHaveLength(1);
  });

  it('has no doubt left when that tap was refused', async () => {
    answer = never;
    await tap();
    reload();
    result = reply({ outcome: 'refused', error: 'set_open', message: 'raw' });
    await resumeLoad();
    expect(taps().unconfirmed).toBeNull();
  });

  it('keeps a doubt from before the refused tap', async () => {
    answer = failed;
    await tap();
    answer = never;
    await tap(heavier);
    reload();
    result = reply({ outcome: 'refused', error: 'set_open', message: 'raw' });
    await resumeLoad();
    expect(taps().unconfirmed).toMatchObject(apply);
  });

  it('leaves a tap made while it asks to its own answer', async () => {
    answer = never;
    await tap();
    reload();
    result = never;
    void resumeLoad();
    await pass(0);
    await tap(heavier);
    result = ok;
    await pass(4000);
    expect(taps()).toMatchObject({ sending: heavier, answer: null, unconfirmed: apply });
  });

  describe('and is tapped while the old answer waits for the snapshot', () => {
    /** The old tap was `outcome`. Its page refresh is held, and `heavier` is tapped meanwhile. */
    async function tapInTheWait(outcome: Answer, second: Answer): Promise<() => Promise<void>> {
      answer = never;
      await tap();
      reload();
      result = outcome;
      let release: () => void = () => undefined;
      hold = new Promise((resolve) => (release = resolve));
      void resumeLoad();
      await pass(0);
      const held = hold;
      hold = null;
      answer = second;
      await tap(heavier);
      return async () => {
        release();
        await held;
        await pass(0);
      };
    }

    it.each([
      ['set', ok],
      ['not confirmed', failed],
    ])('keeps the new tap as it is, when the old one was %s', async (_name, outcome) => {
      const release = await tapInTheWait(outcome, never);
      await release();
      expect(taps()).toMatchObject({ sending: heavier, answer: null, unconfirmed: apply });
      await tap();
      expect(sent).toHaveLength(2);
      reload();
      asked = [];
      result = failed;
      await resumeLoad();
      expect(asked).toEqual([sent[1].body.actionId]);
      expect(taps().unconfirmed).toMatchObject({ toLbs: heavier.toLbs });
    });

    it('keeps the doubt of a new tap that has failed by then', async () => {
      const release = await tapInTheWait(ok, failed);
      expect(taps()).toMatchObject({ sending: null, unconfirmed: { toLbs: heavier.toLbs } });
      await release();
      expect(taps()).toMatchObject({ answer: null, unconfirmed: { toLbs: heavier.toLbs } });
    });
  });

  it('still names the load in doubt, not one refused later, when nobody can tell', async () => {
    answer = failed;
    await tap();
    answer = refused('extra_load');
    await tap(heavier);
    reload();
    await resumeLoad();
    expect(taps().unconfirmed).toMatchObject(apply);
    expect(asked).toEqual([]);
  });

  it('asks nothing after a load that was confirmed', async () => {
    await tap();
    reload();
    await resumeLoad();
    expect(asked).toEqual([]);
    expect(taps().unconfirmed).toBeNull();
  });
});

/** The next lift: 25 planned, on the same bar, which still says 35. */
const onNextLift = (over: Partial<Snapshot> = {}): Snapshot =>
  rest({
    session: { sessionId: 'sess-1', exerciseName: 'Cable Row' },
    freshness: { ...FRESHNESS, exercise: 'cable-row' },
    offeredLoad: { ...OFFER, slots: ['left', 'right'], id: 'offer-row', perUnitLbs: 25 },
    ...over,
  });
const inNewSession = onNextLift({
  session: { sessionId: 'sess-2', exerciseName: 'Cable Squat' },
  freshness: { ...FRESHNESS, sessionId: 'sess-2' },
});
const idleOf = (next: Snapshot): Snapshot => ({ ...next, session: null });
const button = () => retryLoad(taps().unconfirmed!, readLoadView(served)!);

describe('another lift while a load is not confirmed', () => {
  const cases = [
    ['the lift changed', onNextLift()],
    ['the session ended and a new one started', inNewSession],
  ] as const;

  it.each(cases)('keeps the doubt, and sets the load planned now, when %s', async (_name, next) => {
    for (const target of [apply, heavier]) {
      show(rest());
      answer = failed;
      await tap(target);
      show(idleOf(next));
      show(next);
      expect(taps().unconfirmed).toMatchObject(target);
      expect(button()).toMatchObject({ kind: 'apply', offerId: 'offer-row', toLbs: 25 });
    }
  });

  it.each(cases)('has no button with nothing planned, when %s', async (_name, next) => {
    answer = failed;
    await tap(heavier);
    show({ ...next, ...NO_OFFER });
    expect(taps().unconfirmed).toMatchObject(heavier);
    expect(button()).toBeNull();
  });

  it.each(cases)('sends nothing drawn before %s', async (_name, next) => {
    show(next);
    await tap(heavier);
    await tap(apply);
    expect(sent).toEqual([]);
  });

  it.each(cases)('sends nothing for the question a phone asked before %s', async (_name, next) => {
    useDevice(390, 844);
    for (const target of [apply, heavier]) {
      show(rest());
      unlock();
      await tap(target);
      await pass(400);
      show(next);
      await confirmLoad();
      expect(taps().question).toBeNull();
    }
    expect(sent).toEqual([]);
  });

  it.each(cases)('shows no answer from before %s', async (_name, next) => {
    for (const second of [ok, refused('extra_load')]) {
      answer = second;
      show(rest());
      await tap();
      expect(taps().answer).not.toBeNull();
      show(next);
      expect(taps().answer).toBeNull();
    }
  });

  it.each(cases)('shows no answer that comes in after %s', async (_name, next) => {
    let settle: (res: Response) => void = () => undefined;
    answer = () => new Promise((resolve) => (settle = resolve));
    await tap();
    show(next);
    settle(Response.json({ outcome: 'ok', result: null }));
    await pass(0);
    expect(taps()).toMatchObject({ sending: null, answer: null, unconfirmed: null });
  });

  it('sends the load the question showed, so the server can refuse one that moved', async () => {
    useDevice(390, 844);
    unlock();
    await tap(heavier);
    await pass(400);
    show(rest({ devices: [unit('left', 45), unit('right', 45)] }));
    void confirmLoad();
    await pass(0);
    expect(sent).toMatchObject([{ path: 'step-load', body: { deltaLbs: 5, shownLbs: 35 } }]);
  });

  it('is asked about, and offers the new load, on a phone that reloads after it', async () => {
    answer = never;
    await tap(heavier);
    reload();
    show(onNextLift());
    result = failed;
    await resumeLoad();
    expect(taps().unconfirmed).toMatchObject(heavier);
    expect(button()).toMatchObject({ offerId: 'offer-row', toLbs: 25 });
    expect(sent).toHaveLength(1);
  });

  it('stays about both units when the next lift uses one, and that one fails too', async () => {
    answer = failed;
    await tap();
    const offeredLoad = { ...OFFER, id: 'offer-row', perUnitLbs: 25, slots: ['left'] };
    show(onNextLift({ offeredLoad }));
    await tap(button()!);
    expect(taps().unconfirmed).toMatchObject({ toLbs: 25, slots: ['left', 'right'] });
  });

  it('stays about the unit that has not answered, when the next lift uses one unit', async () => {
    answer = failed;
    await tap();
    const offeredLoad = { ...OFFER, id: 'offer-row', perUnitLbs: 25, slots: ['left'] };
    show(onNextLift({ offeredLoad }));
    answer = ok;
    await tap(button()!);
    expect(taps()).toMatchObject({ answer: { outcome: 'ok' }, unconfirmed: { slots: ['right'] } });
    reload();
    result = ok;
    await resumeLoad();
    expect(taps().unconfirmed).toMatchObject({ slots: ['right'] });
  });
});

describe('a load confirmed since, whoever set it', () => {
  const END = 1000;
  const ended = reply({ outcome: 'failed', error: 'X', message: 'raw', result: { endedAt: END } });
  /** Unit A, and unit B, each on its slot, with the time its load was last confirmed. */
  const on = (slotId: string, deviceId: string, loadConfirmedAt?: number, connected = true) => {
    const entry = unit(slotId, 35, connected);
    const at = loadConfirmedAt === undefined ? {} : { loadConfirmedAt };
    return { ...entry, device: { ...entry.device, deviceId }, ...at };
  };
  const units = (a?: number, b?: number) =>
    rest({ devices: [on('left', 'A', a), on('right', 'B', b)] });
  const swapped = (a?: number, b?: number) =>
    rest({ devices: [on('left', 'B', b), on('right', 'A', a)] });
  const slots = () => taps().unconfirmed?.slots;

  beforeEach(async () => {
    show(units());
    answer = ended;
    await tap();
  });

  it('ends the doubt about each unit it was confirmed on', () => {
    show(units(END + 1));
    expect(slots()).toEqual(['right']);
    show(units(END + 1, END + 2));
    expect(taps().unconfirmed).toBeNull();
  });

  it('leaves the doubt when it was confirmed before the tap was over', () => {
    show(units(END, END - 1));
    expect(slots()).toEqual(['left', 'right']);
  });

  it('leaves the doubt while nobody can say that the tap is over', async () => {
    for (const unsure of [cutOff, failed, reply({ outcome: 'unknown' })]) {
      reload();
      show(units());
      answer = unsure;
      await tap();
      await pass(60_000);
      show(units(END + 1, END + 1));
      expect(slots()).toEqual(['left', 'right']);
    }
  });

  it('leaves an older doubt that is not over, when a newer tap is', async () => {
    reload();
    answer = failed;
    await tap();
    answer = ended;
    await tap();
    show(units(END + 1, END + 1));
    expect(slots()).toEqual(['left', 'right']);
  });

  it('is about the unit, not the slot, once the two have swapped', () => {
    show(swapped());
    show(swapped(undefined, END + 1));
    expect(taps().unconfirmed?.doubted).toMatchObject([{ slot: 'right', deviceId: 'A' }]);
    show(swapped(END + 1, END + 1));
    expect(taps().unconfirmed).toBeNull();
  });

  it('is about the unit that answers a tap after a swap', async () => {
    show(units(undefined, END + 1));
    show(swapped());
    expect(slots()).toEqual(['right']);
    answer = ok;
    await tap({ ...apply, slots: ['left'] });
    expect(slots()).toEqual(['right']);
  });

  it('says nothing about a unit that is gone, when another has its slot', () => {
    show(rest({ devices: [on('left', 'C', END + 1), on('right', 'B', END + 1)] }));
    expect(taps().unconfirmed?.doubted).toMatchObject([{ slot: 'left', deviceId: 'A' }]);
  });

  it('is read where the unit is connected, not where it was', () => {
    const offline = on('left', 'A', undefined, false);
    show(rest({ devices: [offline, on('right', 'A', END + 1)] }));
    expect(taps().unconfirmed?.doubted).toMatchObject([{ deviceId: 'B' }]);
  });

  it('is asked about no more after a reload', async () => {
    show(units(END + 1, END + 1));
    reload();
    await resumeLoad();
    expect(asked).toEqual([]);
  });

  it('counts after a reload too, once the server says when the tap was over', async () => {
    reload();
    result = ended;
    show(units(END + 1));
    await resumeLoad();
    expect(slots()).toEqual(['right']);
  });

  it('counts after a reload for a doubt that outlived a refused tap', async () => {
    answer = refused('extra_load');
    await tap(heavier);
    reload();
    await resumeLoad();
    expect(asked).toEqual([]);
    show(units(END + 1));
    expect(slots()).toEqual(['right']);
  });

  it('does not lose the tap that is out', async () => {
    answer = never;
    await tap(heavier);
    show(units(END + 1, END + 1));
    expect(taps()).toMatchObject({ unconfirmed: null, sending: heavier });
    reload();
    result = failed;
    await resumeLoad();
    expect(taps().unconfirmed).toMatchObject({ toLbs: heavier.toLbs });
  });
});

describe('trying a first weight again', () => {
  const withFirst = (maxLbs: number, over: Partial<Snapshot> = {}) => {
    const first = { id: 'first-1', slots: ['left', 'right'], minLbs: 5, maxLbs };
    return view({ offeredLoad: { ...NO_OFFER.offeredLoad!, first } as never, ...over });
  };

  it('is the same weight, while the card still allows it on the same lift', () => {
    const tried = firstTarget(withFirst(200), 15)!;
    expect(retryLoad(tried, withFirst(200))).toMatchObject({ kind: 'first', toLbs: 15 });
    expect(retryLoad(tried, withFirst(10))).toBeNull();
    const nextLift = { freshness: { ...FRESHNESS, exercise: 'cable-fly' } };
    expect(retryLoad(tried, withFirst(200, nextLift))).toBeNull();
  });
});
