// @vitest-environment happy-dom
//
// The stop line on the real app (VW-1130): `main.tsx` mounted with synthetic snapshots, walked
// through every route. Mounting the app rather than the chrome is what catches a route that
// brings its own frame and leaves the line out.

import { act } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Snapshot, SnapshotActiveSet, SnapshotDeviceEntry } from '../spa/adapter.js';
import type * as Store from '../spa/store.js';
import { routeHash, type Route } from '../spa/routing.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Node 25 ships its own global `localStorage`, unusable without a file flag, and it
// shadows the DOM one; the store reads it at import, so this runs before any import.
vi.hoisted(() => {
  if (typeof globalThis.localStorage?.getItem === 'function') return;
  const items = new Map<string, string>();
  const storage = {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, String(value)),
    removeItem: (key: string) => void items.delete(key),
    clear: () => items.clear(),
  };
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });
});

const LINE = "Stop: use the unit's controls";
const OPEN_SET: SnapshotActiveSet = { setId: 'open', reps: [], repCount: 0 };

/** One route per name; the `Record` makes a new route name fail to compile here. */
const EVERY_ROUTE: Record<Route['name'], Route> = {
  live: { name: 'live' },
  plan: { name: 'plan' },
  summary: { name: 'summary', sessionId: 'latest' },
  goals: { name: 'goals' },
  body: { name: 'body' },
  days: { name: 'days' },
  checkin: { name: 'checkin' },
  weight: { name: 'weight' },
  devices: { name: 'devices' },
};
const ROUTES = Object.values(EVERY_ROUTE);

function unit(slotId: string, active: SnapshotActiveSet | null): SnapshotDeviceEntry {
  return { slotId, device: { connected: true }, sets: { active, completed: [] } };
}

function snapshot(left: SnapshotActiveSet | null, right: SnapshotActiveSet | null): Snapshot {
  return {
    session: { sessionId: 'sess-1', exerciseName: 'Cable Row' },
    devices: [unit('left', left), unit('right', right)],
    sets: { active: left, completed: [] },
  };
}

let store: typeof Store.dashboardStore;

/** The window width react-native-web reads; happy-dom lays nothing out, so it is always 0. */
async function resizeTo(width: number): Promise<void> {
  Object.defineProperty(document.documentElement, 'clientWidth', {
    value: width,
    configurable: true,
  });
  await act(async () => void window.dispatchEvent(new Event('resize')));
}

async function show(route: Route, snap: Snapshot): Promise<void> {
  await act(async () => {
    window.location.hash = routeHash(route);
    store.getState().setRoute(route);
    store.getState().applySnapshot(snap, Date.now());
  });
}

const band = (): HTMLElement | null => document.querySelector('[data-testid="stop-line"]');

beforeAll(async () => {
  // Every read fails, so the pages show their own empty states and the store keeps the
  // snapshots the tests push.
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new Error('offline');
    }),
  );
  document.body.innerHTML = '<div id="root"></div>';
  ({ dashboardStore: store } = await import('../spa/store.js'));
  await act(async () => {
    await import('../spa/main.js');
  });
});

afterEach(() => resizeTo(1920));

describe('the stop line', () => {
  it.each(ROUTES)('shows on the $name route while a set is open', async (route) => {
    await show(route, snapshot(OPEN_SET, null));

    expect(band()?.textContent).toBe(LINE);
  });

  it.each(ROUTES)(
    'shows on the $name route when only the second unit is mid-set',
    async (route) => {
      await show(route, snapshot(null, OPEN_SET));

      expect(band()?.textContent).toBe(LINE);
    },
  );

  it.each(ROUTES)('is absent on the $name route with no set open', async (route) => {
    await show(route, snapshot(null, null));

    expect(document.querySelector('[aria-label="Goals"]')).not.toBeNull();
    expect(document.body.textContent).not.toContain('Stop:');
  });

  it.each([
    { width: 390, fontSize: '18px' },
    { width: 820, fontSize: '24px' },
    { width: 1920, fontSize: '30px' },
  ])('is plain $fontSize text at $width px', async ({ width, fontSize }) => {
    await resizeTo(width);
    await show(EVERY_ROUTE.live, snapshot(OPEN_SET, null));

    const line = band();
    expect(line?.textContent).toBe(LINE);
    expect(line?.closest('[role="button"], a, button')).toBeNull();
    expect(line?.querySelector('svg, [role], [tabindex]')).toBeNull();
    expect((line?.firstElementChild as HTMLElement).style.fontSize).toBe(fontSize);
  });
});

describe('the load banner', () => {
  const loadBanner = (): HTMLElement | null =>
    document.querySelector('[data-testid="load-banner"]');
  const away = { side: 'left', weightLbs: 40, ageMs: 0 } as const;

  it.each(ROUTES)('is above all else on the $name route while a unit is away', async (route) => {
    await show(route, { ...snapshot(OPEN_SET, null), rememberedLoads: [away] });

    expect(loadBanner()?.textContent).toBe(
      'Left may still be loaded: 40 lbLast seen just now. Check the unit, then reconnect.',
    );
    const order = loadBanner()!.compareDocumentPosition(band()!);
    expect(order & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
  });

  it('is under the top bar, which marks the same unit as lost and in doubt', async () => {
    const left = { ...unit('left', null), device: { connected: true, weightLbs: 40 } };
    await show(EVERY_ROUTE.live, {
      ...snapshot(null, null),
      devices: [{ ...left, loadState: 'loaded' }],
      mayBeLoaded: true,
      rememberedLoads: [{ ...away, side: 'right' }],
    });

    const bar = document.querySelector('[data-testid="unit-status"]')!;
    expect(bar.textContent).toBe('40 lb?');
    expect(bar.querySelectorAll('[data-testid="unit-logo-crossed"]')).toHaveLength(1);
    const order = bar.compareDocumentPosition(loadBanner()!);
    expect(order & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
  });

  it('goes by itself when the unit is back, and cannot be closed', async () => {
    await show(EVERY_ROUTE.live, { ...snapshot(null, null), rememberedLoads: [away] });
    expect(loadBanner()?.querySelector('[role="button"], button')).toBeNull();
    await show(EVERY_ROUTE.live, { ...snapshot(null, null), rememberedLoads: [] });

    expect(loadBanner()).toBeNull();
  });
});
