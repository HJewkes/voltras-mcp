// @vitest-environment happy-dom
//
// The live page keeps the screen on (VW-1127): held while visible, taken again after the page
// was hidden, given back on leaving, and silent where the browser has no lock or refuses it.

import { act, createElement, Fragment } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Node ships its own global `localStorage`, unusable without a file flag; the store reads it at import.
vi.hoisted(() => {
  const storage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });
});

import { LivePagePanel } from '../spa/panels/LivePagePanel.js';
import type { Snapshot } from '../spa/adapter.js';
import { dashboardStore } from '../spa/store.js';
import { UnitToggle } from '../spa/UnitToggle.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class FakeLock {
  released = false;
  release = vi.fn(async () => {
    this.released = true;
  });
}

let root: Root;
let locks: FakeLock[];
let request: ReturnType<typeof vi.fn>;

function installWakeLock(value: unknown): void {
  Object.defineProperty(navigator, 'wakeLock', { value, configurable: true });
}

function setVisibility(state: 'visible' | 'hidden'): void {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
}

/** The browser drops every lock before it tells the page it is hidden. */
async function hidePage(): Promise<void> {
  for (const lock of locks) lock.released = true;
  setVisibility('hidden');
  await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
}

async function showPage(): Promise<void> {
  setVisibility('visible');
  await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
}

const tapPage = (): Promise<void> => act(async () => document.body.click());
const openLivePage = (): Promise<void> =>
  act(async () => root.render(createElement(LivePagePanel)));
const showSet = (active: Snapshot['sets']['active'], control: Snapshot['control']): Promise<void> =>
  act(async () => {
    const sets = { active, completed: [] };
    dashboardStore
      .getState()
      .applySnapshot({ session: null, devices: [], sets, control }, Date.now());
  });
const leaveLivePage = (): Promise<void> => act(async () => root.render(null));

beforeEach(() => {
  locks = [];
  request = vi.fn(async () => {
    const lock = new FakeLock();
    locks.push(lock);
    return lock;
  });
  installWakeLock({ request });
  setVisibility('visible');
  const host = document.createElement('div');
  document.body.replaceChildren(host);
  root = createRoot(host);
});

afterEach(() => act(async () => root.unmount()));

describe('the live page screen wake lock', () => {
  it('asks for the screen lock when the page opens', async () => {
    await openLivePage();

    expect(request).toHaveBeenCalledExactlyOnceWith('screen');
  });

  it('waits for a page that opens hidden to be shown', async () => {
    setVisibility('hidden');
    await openLivePage();
    expect(request).not.toHaveBeenCalled();

    await showPage();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('takes the lock again when a hidden page comes back', async () => {
    await openLivePage();
    await hidePage();
    expect(request).toHaveBeenCalledTimes(1);

    await showPage();
    expect(request).toHaveBeenCalledTimes(2);
    expect(locks[1]?.released).toBe(false);
  });

  it('releases the lock on leaving the live page and does not take it back', async () => {
    await openLivePage();
    await leaveLivePage();
    expect(locks[0]?.release).toHaveBeenCalledTimes(1);

    await showPage();
    await tapPage();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('releases a lock granted after the live page was left', async () => {
    const lock = new FakeLock();
    let grant: (value: FakeLock) => void = () => {};
    request.mockImplementationOnce(() => new Promise<FakeLock>((resolve) => (grant = resolve)));
    await openLivePage();
    await leaveLivePage();
    await act(async () => grant(lock));

    expect(lock.release).toHaveBeenCalledTimes(1);
  });

  it('survives a refusal and asks again on the next tap, as Safari requires', async () => {
    request.mockRejectedValueOnce(new DOMException('Permission was denied', 'NotAllowedError'));
    await openLivePage();
    expect(locks).toHaveLength(0);

    await tapPage();
    expect(locks).toHaveLength(1);

    await tapPage();
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('asks again when the tap lands on a button, which stops its click from bubbling', async () => {
    request.mockRejectedValueOnce(new DOMException('Permission was denied', 'NotAllowedError'));
    const toggle = createElement(UnitToggle, { unit: 'lbs', onChange: () => {} });
    await act(async () =>
      root.render(createElement(Fragment, null, createElement(LivePagePanel), toggle)),
    );
    const kg = [...document.querySelectorAll<HTMLElement>('[role="button"]')].find(
      (button) => button.textContent?.toLowerCase() === 'kg',
    );
    expect(kg).toBeDefined();

    await act(async () => kg?.click());

    expect(locks).toHaveLength(1);
  });

  it.each([
    ['a phone', 'workout', 390, 844, 'gives the lock up', true],
    ['a phone', 'load', 390, 844, 'gives the lock up', true],
    ['a phone', 'off', 390, 844, 'keeps the lock', false],
    ['a phone', 'release', 390, 844, 'keeps the lock', false],
    ['an iPad', 'workout', 1180, 820, 'keeps the lock', false],
  ] as const)('during a set, %s at level %s (%i x %i) %s', async (...row) => {
    const [, control, width, height, , isReleased] = row;
    vi.stubGlobal('screen', { width, height });
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('coarse'),
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    await openLivePage();
    await showSet({ setId: 'set-1', reps: [], repCount: 0 }, control);
    expect(locks[0]?.released).toBe(isReleased);

    await showSet(null, control);
    expect(locks.at(-1)?.released).toBe(false);
    vi.unstubAllGlobals();
  });

  it('does nothing where the browser has no wake lock', async () => {
    installWakeLock(undefined);

    await openLivePage();
    await tapPage();
    await expect(leaveLivePage()).resolves.toBeUndefined();
  });
});
