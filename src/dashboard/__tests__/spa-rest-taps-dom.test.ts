// @vitest-environment happy-dom
//
// +30 s and Skip from the live page's own store to the wire and back (VW-1128): the page is
// mounted for real, and a fake server answers `fetch`. Every value is synthetic.

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Snapshot } from '../spa/adapter.js';
import { LivePagePanel } from '../spa/panels/LivePagePanel.js';
import { mapStoreToLiveStrip } from '../spa/panels/live-strip-view.js';
import { dashboardStore } from '../spa/store.js';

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

const REST = {
  seconds: 120,
  source: 'explicit_plan' as const,
  intent: null,
  prevRepsToThreshold: null,
  currRepsToThreshold: null,
  extensionSeconds: 0,
  restId: 'set-1' as string | null,
  elapsedMs: 47_000 as number | null,
  addedSeconds: 0,
  skipped: false,
};

interface Tap {
  path: string;
  body: Record<string, unknown>;
}

let rest: typeof REST;
let taps: Tap[];
let refusal: { status: number; error: string } | null;
let snapshotReads: number;
let rev: number;
let root: Root;
let page: HTMLElement;

function snapshot(): Snapshot {
  const completed = [{ set: { setId: 'set-1', reps: [], repCount: 8 }, device: {} }];
  return {
    session: { sessionId: 's1', exerciseName: 'Cable Row' },
    devices: [
      { slotId: 'primary', device: { connected: true }, sets: { active: null, completed } },
    ],
    sets: { active: null, completed },
    rest,
    rev: ++rev,
  } as unknown as Snapshot;
}

function answer(url: string, init?: RequestInit): Response {
  if (url === '/api/bootstrap') return Response.json({ token: 't' });
  if (url === '/api/snapshot') {
    snapshotReads += 1;
    return Response.json(snapshot());
  }
  const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
  taps.push({ path: url, body });
  if (refusal !== null) {
    return Response.json(
      { ok: false, error: refusal.error, message: 'server words', actionId: body.actionId },
      { status: refusal.status },
    );
  }
  return Response.json({ ok: true, actionId: body.actionId, replayed: false, result: {} });
}

beforeEach(async () => {
  rest = { ...REST };
  taps = [];
  refusal = null;
  snapshotReads = 0;
  rev = 0;
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) =>
    Promise.resolve().then(() => answer(url, init)),
  );
  dashboardStore.setState(dashboardStore.getInitialState(), true);
  page = document.body.appendChild(document.createElement('div'));
  root = createRoot(page);
  await act(async () => {
    dashboardStore.getState().applySnapshot(snapshot(), 1_000_000);
    dashboardStore.getState().applyHistorical({ prescription: { sets: 4 } });
    root.render(createElement(LivePagePanel, {}));
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  page.remove();
  vi.unstubAllGlobals();
});

const button = (label: string): HTMLElement =>
  page.querySelector<HTMLElement>(`[aria-label="${label}"]`)!;

async function press(...labels: string[]): Promise<void> {
  await act(async () => {
    for (const label of labels) button(label).click();
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

async function push(over: Partial<typeof REST>): Promise<void> {
  rest = { ...rest, ...over };
  await act(async () => dashboardStore.getState().applySnapshot(snapshot(), 1_000_000));
}

describe('the rest ring (VW-1128)', () => {
  it('shows the remaining time on a page opened mid-rest', () => {
    expect(page.textContent).toContain('1:13');
  });

  it('counts on between snapshots', async () => {
    await act(async () => dashboardStore.getState().tick(1_003_000));
    expect(page.textContent).toContain('1:10');
  });

  it('agrees with the strip on the other pages after a tap', async () => {
    await push({ seconds: 150, addedSeconds: 30 });

    const strip = mapStoreToLiveStrip(dashboardStore.getState(), { name: 'goals' });
    expect(strip).toMatchObject({ restRemainingMs: 103_000, restDurationMs: 150_000 });
    expect(page.textContent).toContain('1:43');
    expect(page.textContent).toContain('Rest is now 2:30 (+30 s)');
  });

  it('has no buttons without a rest to change', async () => {
    await push({ restId: null });
    expect(button('+30 s')).toBeNull();
    expect(button('Skip')).toBeNull();
  });
});

describe('the rest buttons (VW-1128)', () => {
  it('sends what the screen shows', async () => {
    await press('+30 s');

    expect(taps).toEqual([
      {
        path: '/api/rest/extend',
        body: { restId: 'set-1', skipped: false, actionId: expect.any(String) as string },
      },
    ]);
  });

  it('sends two ids for two quick taps', async () => {
    await press('+30 s', '+30 s');

    expect(taps).toHaveLength(2);
    expect(taps[0].body.actionId).not.toBe(taps[1].body.actionId);
  });

  it('skips, then adds time from the skipped screen', async () => {
    await press('Skip');
    await push({ seconds: 47, skipped: true });
    expect(page.textContent).toContain('0:00');
    expect(page.textContent).toContain('Rest skipped');

    await press('+30 s');
    expect(taps.map(({ path, body }) => [path, body.skipped])).toEqual([
      ['/api/rest/skip', false],
      ['/api/rest/extend', true],
    ]);
  });

  it.each([
    ['rest_over', 'That rest is already over.'],
    ['rest_changed', 'The rest was skipped just before that tap.'],
    ['rest_limit', 'This rest is at its limit of added time.'],
  ])('re-reads the snapshot on a %s refusal, says so, and does not resend', async (error, line) => {
    refusal = { status: 409, error };
    await press('+30 s');

    expect(taps).toHaveLength(1);
    expect(snapshotReads).toBe(1);
    expect(page.textContent).toContain(line);
  });

  it('drops the refusal once the next rest starts', async () => {
    refusal = { status: 409, error: 'rest_limit' };
    await press('+30 s');
    await push({ restId: 'set-2', elapsedMs: 0 });

    expect(page.textContent).not.toContain('limit of added time');
  });
});
