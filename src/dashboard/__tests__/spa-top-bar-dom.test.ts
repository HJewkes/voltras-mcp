// @vitest-environment happy-dom
//
// The unit state beside the Bluetooth icon, on the real page frame (VW-1273). Its words are in
// `unit-status.test.ts`.
//
// MUTATION CONTROL: `spa-top-bar-dom.test.mutations.json`.

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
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
const text = (id: string) => document.querySelector(`[data-testid="${id}"]`)?.textContent ?? null;
const icon = () => document.querySelector<HTMLElement>('[aria-label^="Devices, "]')!;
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

describe('the unit state in the top bar', () => {
  it.each<Route>([{ name: 'live' }, { name: 'plan' }])('is on the $name page', async (route) => {
    await show(at([{ slotId: 'left', device: UNIT, loadState: 'loaded' }]), route);
    expect(text('unit-status')).toBe('Loaded 40 lb');
    expect(icon().getAttribute('aria-label')).toBe('Devices, Connected');
  });

  it.each([
    ['there is none', []],
    ['the only one is off', [{ slotId: 'primary', device: { connected: false } }]],
  ])('has no green icon when %s', async (_name, devices) => {
    await show(at(devices));
    expect(text('unit-status')).toBe('No unit');
    expect(icon().getAttribute('aria-label')).toBe('Devices, Disconnected');
    expect(icon().className).not.toContain('text-status-success');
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
