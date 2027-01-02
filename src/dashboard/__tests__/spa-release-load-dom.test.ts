// @vitest-environment happy-dom
//
// "Release load" on the real app (VW-848): `main.tsx` mounted with synthetic snapshots and a
// stand-in server. Mounting the app is what catches a route that leaves the button out.

import { act } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { RELEASE_LINES } from '../../coach-copy/dashboard.js';
import type { Snapshot, SnapshotDeviceEntry } from '../spa/adapter.js';
import type * as Client from '../spa/api-client.js';
import type * as Release from '../spa/control/release-load.js';
import { routeHash, type Route } from '../spa/routing.js';
import type * as Store from '../spa/store.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Node 25 ships its own global `localStorage`, unusable without a file flag, and it
// shadows the DOM one; the store reads it at import, so this runs before any import.
vi.hoisted(() => {
  if (typeof globalThis.localStorage?.getItem === 'function') return;
  const items = new Map<string, string>();
  const storage = {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, String(value)),
  };
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });
});

const RELEASE_URL = '/api/control/release-load';
const NOT_CONFIRMED = "Not confirmed. Use the unit's controls.";
const LIVE: Route = { name: 'live' };
/** One route per name; the `Record` makes a new route name fail to compile here. */
const EVERY_ROUTE: Record<Route['name'], Route> = {
  live: LIVE,
  plan: { name: 'plan' },
  summary: { name: 'summary', sessionId: 'latest' },
  goals: { name: 'goals' },
  body: { name: 'body' },
  days: { name: 'days' },
  checkin: { name: 'checkin' },
  weight: { name: 'weight' },
  devices: { name: 'devices' },
};

type Verdict = 'confirmed' | 'unconfirmed' | 'failed' | 'offline';
const side = (slot: string, verdict: Verdict) => ({ slot, verdict });
const CONFIRMED = { ok: true, sides: [side('left', 'confirmed'), side('right', 'confirmed')] };

interface Sent {
  body: Record<string, unknown>;
  signal: AbortSignal | null | undefined;
}

let store: typeof Store.dashboardStore;
let release: typeof Release;
let client: typeof Client;
let sent: Sent[];
/** What the server does with the nth release; the last entry repeats. */
let answers: (() => Promise<Response>)[];

const reply =
  (body: unknown, status = 200) =>
  () =>
    Promise.resolve(Response.json(body, { status }));
const never = () => new Promise<Response>(() => undefined);

function serve(url: string, init?: RequestInit): Promise<Response> {
  if (url === '/api/bootstrap') return Promise.resolve(Response.json({ token: 't' }));
  if (url !== RELEASE_URL) return Promise.reject(new Error('offline'));
  sent.push({ body: JSON.parse(String(init?.body)) as Sent['body'], signal: init?.signal });
  return answers[Math.min(sent.length, answers.length) - 1]();
}

function snapshot(
  setId: string | null,
  control?: Snapshot['control'],
  mayBeLoaded?: boolean,
): Snapshot {
  const active = setId === null ? null : { setId, reps: [], repCount: 0 };
  const unit = (slotId: string): SnapshotDeviceEntry => ({
    slotId,
    device: { connected: true },
    sets: { active: slotId === 'right' ? active : null, completed: [] },
  });
  return {
    session: { sessionId: 'sess-1', exerciseName: 'Cable Row' },
    devices: [unit('left'), unit('right')],
    sets: { active: null, completed: [] },
    ...(control === undefined ? {} : { control }),
    ...(mayBeLoaded === undefined ? {} : { mayBeLoaded }),
  };
}

async function show(route: Route, snap: Snapshot): Promise<void> {
  await act(async () => {
    window.location.hash = routeHash(route);
    store.getState().setRoute(route);
    store.getState().applySnapshot(snap, Date.now());
  });
}

/** What the browser reports: a phone and an iPad are touch screens, a laptop is not. */
function useDevice(width: number, height: number, isTouch: boolean): void {
  vi.stubGlobal('screen', { width, height });
  window.matchMedia = ((query: string) => ({
    matches: query.includes('coarse') && isTouch,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as unknown as typeof window.matchMedia;
}
const UNLOADED = snapshot(null, 'release', false);
const usePhone = () => useDevice(390, 844, true);
const useIpad = () => useDevice(1180, 820, true);

const button = () => document.querySelector<HTMLElement>('[aria-label^="Release load"]');
const result = () => document.querySelector('[data-testid="release-result"]')?.textContent ?? null;
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const tap = () => act(async () => button()!.click());
const point = (type: string, at = 0, isPrimary = true) =>
  act(
    async () =>
      void button()!.dispatchEvent(
        new PointerEvent(type, { bubbles: true, isPrimary, clientX: at, clientY: at }),
      ),
  );

beforeAll(async () => {
  vi.stubGlobal('fetch', serve);
  document.body.innerHTML = '<div id="root"></div>';
  ({ dashboardStore: store } = await import('../spa/store.js'));
  release = await import('../spa/control/release-load.js');
  client = await import('../spa/api-client.js');
  // The app polls every 2 s, and no snapshot is served here, so a poll between two lines of a test
  // marks the feed as down and brings the button back (VW-1234). Its intervals go on a clock that
  // never moves; a test that wants the feed down says so itself.
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  await act(async () => void (await import('../spa/main.js')));
  vi.useRealTimers();
});
afterAll(() => vi.unstubAllGlobals());

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  sent = [];
  answers = [reply(CONFIRMED)];
  client.forgetWriteToken();
  useIpad();
  await act(async () => release.releaseStore.setState(release.releaseStore.getInitialState()));
  await show(LIVE, snapshot('set-1', 'release'));
});
afterEach(() => vi.useRealTimers());

describe('where the button shows', () => {
  it.each(Object.values(EVERY_ROUTE))('is on the $name page during a set', async (route) => {
    await show(route, snapshot('set-1', 'release'));
    expect(button()).not.toBeNull();
    expect(document.body.textContent!.match(/Stop: use the unit's controls/g)).toHaveLength(1);
  });

  it('stays while the live feed is down', async () => {
    await act(async () => store.getState().markError());
    expect(button()).not.toBeNull();
  });

  it.each(['workout', 'load'] as const)('is there at the %s level too', async (level) => {
    await show(LIVE, snapshot('set-1', level));
    expect(button()).not.toBeNull();
  });

  it.each(['off', undefined] as const)('is absent when control is %s', async (level) => {
    await show(LIVE, snapshot('set-1', level));
    expect(button()).toBeNull();
    expect(document.body.textContent).toContain("Stop: use the unit's controls");
  });

  it.each(Object.values(EVERY_ROUTE))(
    'is on the $name page between sets while a unit may be loaded',
    async (route) => {
      await show(route, snapshot(null, 'release', true));
      expect(button()).not.toBeNull();
      expect(document.body.textContent!.match(/Stop: use the unit's controls/g)).toHaveLength(1);
    },
  );

  it('is absent between sets once every unit reads unloaded', async () => {
    await show(LIVE, UNLOADED);
    expect(button()).toBeNull();
  });

  it('stays during a set that reads unloaded', async () => {
    await show(LIVE, snapshot('set-1', 'release', false));
    expect(button()).not.toBeNull();
  });

  it('stays between sets when the server does not say', async () => {
    await show(LIVE, snapshot(null, 'release'));
    expect(button()).not.toBeNull();
  });

  it.each([
    ['the last poll failed', () => store.getState().markError()],
    ['the snapshot is stale', () => store.getState().tick(Date.now() + 6000)],
  ])('comes back when %s, and goes again with a fresh snapshot', async (_name, lose) => {
    await show(LIVE, UNLOADED);
    await act(async () => lose());
    expect(button()).not.toBeNull();
    await show(LIVE, UNLOADED);
    expect(button()).toBeNull();
  });

  it('is absent when control is off, with a unit loaded or the feed down', async () => {
    await show(LIVE, snapshot(null, 'off', true));
    await act(async () => store.getState().markError());
    expect(button()).toBeNull();
  });
});

describe('a tap on an iPad or a laptop', () => {
  it.each([
    ['iPad', 1180, 820, true],
    ['laptop', 1440, 900, false],
    ['laptop with a short screen', 1024, 560, false],
  ] as const)('releases at once on the %s', async (_name, width, height, isTouch) => {
    useDevice(width, height, isTouch);
    await show(LIVE, snapshot('set-2', 'release'));
    await tap();
    expect(sent.map(({ body }) => body)).toEqual([{ actionId: expect.any(String) as string }]);
    expect(result()).toBe('Released both units');
  });

  it('sends one release while one is out', async () => {
    answers = [never];
    await tap();
    await act(async () => void release.sendRelease());
    expect(sent).toHaveLength(1);
    expect(result()).toBe('Releasing…');
  });
});

describe('a hold on a phone', () => {
  beforeEach(async () => {
    usePhone();
    await show(LIVE, snapshot('set-2', 'release'));
  });
  const bar = () => document.querySelector<HTMLElement>('[data-testid="hold-progress"]')!.style;

  it('releases after one second, and shows the progress', async () => {
    await point('pointerdown');
    expect(bar()).toMatchObject({ width: '100%', transition: 'width 1000ms linear' });
    await pass(999);
    expect(sent).toHaveLength(0);
    await pass(1);
    expect(sent).toHaveLength(1);
    expect(result()).toBe('Released both units');
  });

  it('needs the hold with the phone on its side', async () => {
    useDevice(844, 390, true);
    await show(LIVE, snapshot('set-3', 'release'));
    await tap();
    expect(sent).toHaveLength(0);
  });

  it('does nothing on a tap', async () => {
    await tap();
    await pass(2000);
    expect(sent).toHaveLength(0);
    expect(result()).toBeNull();
  });

  it.each([
    ['letting go early', () => point('pointerup')],
    ['a cancelled touch', () => point('pointercancel')],
    ['sliding off', () => point('pointermove', 100)],
    ['a second finger', () => point('pointerdown', 0, false)],
    [
      'hiding the page',
      () => act(async () => void document.dispatchEvent(new Event('visibilitychange'))),
    ],
  ])('does nothing after %s', async (_name, interrupt) => {
    await point('pointerdown');
    await pass(900);
    await interrupt();
    expect(bar().width).toBe('0%');
    await pass(2000);
    expect(sent).toHaveLength(0);
    expect(result()).toBeNull();
  });

  it('is not cut short by the set closing under it', async () => {
    await point('pointerdown');
    await pass(500);
    await show(LIVE, UNLOADED);
    await pass(500);
    expect(sent).toHaveLength(1);
  });
});

describe('what it says afterwards', () => {
  it.each([
    ['one side unconfirmed', { ok: false, sides: [side('left', 'unconfirmed')] }],
    ['one side failed', { ok: false, sides: [side('left', 'failed')] }],
    ['one side offline', { ok: false, sides: [side('left', 'offline')] }],
    ['no sides', { ok: false, sides: [] }],
    ['ok with no sides', { ok: true, sides: [] }],
    ['ok over an open side', { ok: true, sides: [side('left', 'unconfirmed')] }],
    ['not ok over confirmed sides', { ok: false, sides: [side('left', 'confirmed')] }],
    ['an unreadable answer', { ok: true }],
    ['an empty answer', null],
  ])('says not confirmed for %s', async (_name, body) => {
    answers = [reply(body)];
    await tap();
    expect(result()).toBe(NOT_CONFIRMED);
  });

  it.each([
    ['a refusal', reply({ error: 'control_off' }, 403)],
    ['a refused device', reply({ error: 'device_not_allowed' }, 403)],
    ['a server error', reply({ ok: true, sides: CONFIRMED.sides }, 500)],
    ['a network error', () => Promise.reject(new Error('gone'))],
    ['an answer that is not JSON', () => Promise.resolve(new Response('<html>'))],
  ])('says not confirmed after %s, and does not try again', async (_name, answer) => {
    answers = [answer];
    await tap();
    await pass(10_000);
    expect(result()).toBe(NOT_CONFIRMED);
    expect(sent).toHaveLength(1);
  });

  it.each([
    [[side('right', 'offline'), side('left', 'confirmed')], 'Right unit may be loaded'],
    [[side('left', 'failed'), side('right', 'confirmed')], 'Left unit may be loaded'],
    [[side('left', 'failed'), side('right', 'offline')], 'Left and right units may be loaded'],
  ])('names the side that is not confirmed', async (sides, line) => {
    answers = [reply({ ok: false, sides })];
    await tap();
    expect(result()).toBe(NOT_CONFIRMED + line);
  });

  it('keeps the answer on screen when the release ends the set', async () => {
    answers = [never];
    await tap();
    await show(LIVE, UNLOADED);
    expect(result()).toBe('Releasing…');
    await pass(3000);
    expect(result()).toBe(NOT_CONFIRMED);
    expect(button()).not.toBeNull();
  });

  it('shows "Released" for its full time on units that now read unloaded', async () => {
    await tap();
    await show(LIVE, UNLOADED);
    await pass(5999);
    expect(result()).toBe('Released both units');
    await pass(1);
    expect(button()).toBeNull();
  });

  it('drops "Released" after a few seconds, and "not confirmed" only for a new set', async () => {
    await tap();
    await pass(6000);
    expect(result()).toBeNull();
    answers = [reply({ ok: false, sides: [] })];
    await tap();
    await pass(60_000);
    expect(result()).toBe(NOT_CONFIRMED);
    await show(LIVE, snapshot('set-9', 'release'));
    expect(result()).toBeNull();
  });
});

describe('a release that somebody else asked for (VW-1326)', () => {
  const told = (id: string, ...sides: ReturnType<typeof side>[]): Snapshot => ({
    ...snapshot('set-1', 'release'),
    barRelease: { id, atMs: 0, sides },
  });
  const BOTH = [side('left', 'confirmed'), side('right', 'confirmed')];

  it('says that both units were released, once', async () => {
    await show(LIVE, told('r-1', ...BOTH));
    expect(result()).toBe('Released both units');
    await pass(6000);
    await show(LIVE, told('r-1', ...BOTH));
    expect(result()).toBeNull();
  });

  it('names the unit that may be loaded', async () => {
    await show(LIVE, told('r-2', side('left', 'confirmed'), side('right', 'offline')));
    expect(result()).toBe(NOT_CONFIRMED + 'Right unit may be loaded');
  });

  it('does not answer for a release this screen is still waiting on', async () => {
    answers = [never];
    await tap();
    await show(LIVE, told('r-3', ...BOTH));
    expect(result()).toBe('Releasing…');
  });
});

describe('a tap that reached one unit', () => {
  it('says only that it was released', async () => {
    answers = [reply({ ok: true, sides: [side('left', 'confirmed')] })];
    await tap();
    expect(result()).toBe('Released');
  });
});

describe('an answer from an earlier set', () => {
  it.each([
    ['not confirmed', { ok: false, sides: [side('left', 'failed')] }],
    ['released', CONFIRMED],
  ])('does not come back in the next rest when it was %s', async (_name, body) => {
    answers = [reply(body)];
    await tap();
    expect(result()).not.toBeNull();

    await show(LIVE, snapshot('set-2', 'release'));
    await show(LIVE, UNLOADED);

    expect(result()).toBeNull();
    expect(button()).toBeNull();
  });

  it('stays through the rest after its own set', async () => {
    answers = [reply({ ok: false, sides: [side('left', 'failed')] })];
    await tap();
    await show(LIVE, UNLOADED);
    expect(result()).toBe(NOT_CONFIRMED);
  });
});

describe('three seconds without an answer', () => {
  it('gives up, cancels the request and never sends another', async () => {
    let answerLate: (res: Response) => void = () => undefined;
    answers = [() => new Promise((resolve) => (answerLate = resolve))];
    await tap();
    await pass(2999);
    expect(result()).toBe('Releasing…');
    expect(sent[0].signal?.aborted).toBe(false);
    await pass(1);
    expect(result()).toBe(NOT_CONFIRMED);
    expect(sent[0].signal?.aborted).toBe(true);
    await act(async () => answerLate(Response.json(CONFIRMED)));
    await pass(60_000);
    expect(result()).toBe(NOT_CONFIRMED);
    expect(sent).toHaveLength(1);
  });

  it('retries a stale token once, with the same id', async () => {
    answers = [reply({ error: 'stale_token' }, 403), reply(CONFIRMED)];
    await tap();
    expect(result()).toBe('Released both units');
    expect(sent).toHaveLength(2);
    expect(sent[1].body).toEqual(sent[0].body);
  });

  it('counts the retry inside the same three seconds', async () => {
    const staleAfter2s = () =>
      new Promise<Response>((resolve) =>
        setTimeout(() => resolve(Response.json({ error: 'stale_token' }, { status: 403 })), 2000),
      );
    answers = [staleAfter2s, never];
    await tap();
    await pass(2000);
    expect(sent).toHaveLength(2);
    await pass(1000);
    expect(result()).toBe(NOT_CONFIRMED);
  });

  it('sends nothing once it has given up, even for a stale token', async () => {
    let answerLate: (res: Response) => void = () => undefined;
    answers = [() => new Promise((resolve) => (answerLate = resolve))];
    await tap();
    await pass(3000);
    await act(async () => answerLate(Response.json({ error: 'stale_token' }, { status: 403 })));
    await pass(1000);
    expect(sent).toHaveLength(1);
  });
});

describe('its words', () => {
  it('never call it a way to stop', async () => {
    const words = Object.values(RELEASE_LINES).map(({ text }) => text);
    const band = document.querySelector('[data-testid="release-load"]')!;
    const all = [...words, band.outerHTML.replace("Stop: use the unit's controls", '')].join(' ');
    expect(all).not.toMatch(/stop(?!-line)|emergency|safety|octagon/i);
  });
});

describe('with no unit connected', () => {
  const away = { side: 'left', weightLbs: 40, ageMs: 0 } as const;
  const remembered = (connected: string[] = []): Snapshot => {
    const base = snapshot(null, 'release', true);
    const devices = base.devices.map((unit) => ({
      ...unit,
      device: { connected: connected.includes(unit.slotId) },
    }));
    return { ...base, devices, rememberedLoads: [away] };
  };
  const stopLine = () => document.querySelector('[data-testid="stop-line"]')?.textContent;

  it('hides the button and keeps the stop line', async () => {
    await show(LIVE, remembered());
    expect(button()).toBeNull();
    expect(stopLine()).toBe("Stop: use the unit's controls");
    await show(LIVE, { ...remembered(), rememberedLoads: [], isStopping: true });
    expect(button()).toBeNull();
  });

  it('brings the button back as soon as one unit is connected', async () => {
    await show(LIVE, remembered());
    await show(LIVE, remembered(['right']));
    expect(button()).not.toBeNull();
  });

  it('brings the button back when the server stops answering', async () => {
    await show(LIVE, remembered());
    await act(async () => store.setState({ status: 'error' }));
    expect(button()).not.toBeNull();
  });

  it('keeps a release that is on its way', async () => {
    answers = [never];
    await show(LIVE, snapshot(null, 'release', true));
    await tap();
    await show(LIVE, remembered());
    expect(button()).not.toBeNull();
  });
});
