// @vitest-environment happy-dom
//
// The unit state beside the Bluetooth icon, on the real page frame (VW-1273). Its words are in
// `unit-status.test.ts`.
//
// MUTATION CONTROL: `spa-top-bar-dom.test.mutations.json`.

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { getSemanticColors } from '@titan-design/react-ui';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Snapshot } from '../spa/adapter.js';
import type * as Chrome from '../spa/panels/DashboardChrome.js';
import type { Route } from '../spa/routing.js';
import type * as Store from '../spa/store.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Node 25 ships its own global `localStorage`, unusable without a file flag, and it
// shadows the DOM one; the store reads it at import, so this runs before any import.
vi.hoisted(() => {
  if (typeof globalThis.localStorage?.getItem === 'function') return;
  const storage = { getItem: () => null, setItem: () => undefined };
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });
});

let store: typeof Store.dashboardStore;
let DashboardChrome: typeof Chrome.DashboardChrome;
let root: Root | null = null;

const UNIT = { connected: true, weightLbs: 40 };
const at = (devices: Snapshot['devices'], over: Partial<Snapshot> = {}): Snapshot => ({
  session: null,
  devices,
  sets: { active: null },
  ...over,
});

async function show(snapshot: Snapshot, route: Route = { name: 'live' }): Promise<void> {
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => {
    store.getState().applySnapshot(snapshot, Date.now());
    root!.render(createElement(DashboardChrome, { route, children: null }));
  });
}
const logos = () =>
  [...document.querySelectorAll('[data-testid="unit-status"] [role="img"]')].map((logo) => ({
    label: logo.getAttribute('aria-label'),
    shown: logo.textContent,
    isCrossed: logo.querySelector('[data-testid="unit-logo-crossed"]') !== null,
  }));
const strokes = () =>
  [...document.querySelectorAll('[data-testid="unit-logo-crossed"]')].map((logo) =>
    logo.getAttribute('stroke'),
  );
const COLORS = getSemanticColors('dark');
const switches = () =>
  [...document.querySelectorAll('[role="button"]')].filter((b) => b.textContent === 'LBS').length;

beforeAll(async () => {
  ({ dashboardStore: store } = await import('../spa/store.js'));
  ({ DashboardChrome } = await import('../spa/panels/DashboardChrome.js'));
}, 30_000);
afterEach(async () => {
  await act(async () => root?.unmount());
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('a logo for each unit', () => {
  it.each<Route>([{ name: 'live' }, { name: 'plan' }])('is on the $name page', async (route) => {
    const pair: Snapshot['devices'] = [
      { slotId: 'left', device: UNIT, loadState: 'loaded' },
      { slotId: 'right', device: UNIT, loadState: 'unloaded' },
    ];
    await show(at(pair), route);
    expect(logos()).toEqual([
      { label: 'Left unit connected, 40 lb loaded', shown: '40 lb', isCrossed: false },
      { label: 'Right unit connected, not loaded', shown: '–', isCrossed: false },
    ]);
  });

  it('is crossed and grey with no unit, and never green', async () => {
    await show(at([{ slotId: 'primary', device: { connected: false } }], { mayBeLoaded: false }));
    expect(logos()).toEqual([{ label: 'No unit connected', shown: '', isCrossed: true }]);
    expect(strokes()).toEqual([COLORS['text-tertiary']]);
  });

  it('is crossed and red for a unit that dropped off', async () => {
    const gone = { connected: false, deviceId: 'unit-1' };
    await show(at([{ slotId: 'left', device: gone, loadState: 'unloaded' }]));
    expect(logos()[0]).toMatchObject({ shown: '', isCrossed: true });
    expect(strokes()).toEqual([COLORS['status-error-vivid']]);
  });

  it('has an amber question mark when a cable may be loaded and no unit is connected', async () => {
    await show(at([], { mayBeLoaded: true }));
    expect(logos()).toEqual([
      { label: 'No unit connected, may be loaded', shown: '?', isCrossed: true },
    ]);
    const mark = document.querySelector<HTMLElement>('[data-testid="unit-status"] [dir="auto"]')!;
    const [red, green, blue] = [1, 3, 5].map((i) =>
      parseInt(COLORS['status-warning'].slice(i, i + 2), 16),
    );
    expect(getComputedStyle(mark).color).toContain(`${red}, ${green}, ${blue}`);
  });
});

describe('the lb and kg switch', () => {
  const free: Snapshot['devices'] = [{ slotId: 'left', device: UNIT, loadState: 'unloaded' }];

  it('is in the top bar of a live page that can set a load, and of no other', async () => {
    await show(at(free, { control: 'load' }));
    expect(switches()).toBe(1);
    await act(async () => root!.unmount());
    await show(at(free, { control: 'load' }), { name: 'plan' });
    expect(switches()).toBe(0);
    await act(async () => root!.unmount());
    await show(at(free, { control: 'workout' }));
    expect(switches()).toBe(0);
  });
});
