// @vitest-environment happy-dom
//
// +30 s and Skip from the live page's own store to the wire and back (VW-1128): the page is
// mounted for real, and a stand-in server answers `fetch` by the real rest rules
// (`RestAdjustment`), so it can refuse only what the server would. Every value is synthetic.

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RestAdjustment, adjustRest, type CurrentRest } from '../../state/rest-adjustment.js';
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

const PLANNED = {
  seconds: 120,
  source: 'explicit_plan' as const,
  intent: null,
  prevRepsToThreshold: null,
  currRepsToThreshold: null,
  extensionSeconds: 0,
};
const ELAPSED_MS = 47_000;

interface Tap {
  path: string;
  body: { actionId: string; restId: string; skipped: boolean };
}

let adjustment: RestAdjustment;
/** The rest the server is in; undefined while a set is open. */
let current: CurrentRest | undefined;
let taps: Tap[];
let snapshotReads: number;
let rev: number;
let root: Root;
let page: HTMLElement;

function snapshot(): Snapshot {
  const completed = [{ set: { setId: 'set-1', reps: [], repCount: 8 }, device: {} }];
  const active = current === undefined ? { setId: 'set-open', reps: [] } : null;
  return {
    session: { sessionId: 's1', exerciseName: 'Cable Row' },
    devices: [{ slotId: 'primary', device: { connected: true }, sets: { active, completed } }],
    sets: { active, completed },
    rest: adjustRest(PLANNED, adjustment.read(current)),
    rev: ++rev,
  } as unknown as Snapshot;
}

function answer(url: string, init?: RequestInit): Response {
  if (url === '/api/bootstrap') return Response.json({ token: 't' });
  if (url === '/api/snapshot') {
    snapshotReads += 1;
    return Response.json(snapshot());
  }
  const body = JSON.parse(String(init?.body)) as Tap['body'];
  taps.push({ path: url, body });
  const kind = url === '/api/rest/skip' ? 'skip' : 'extend';
  const error = tapOnServer(kind, body);
  if (error === null) {
    return Response.json({ ok: true, actionId: body.actionId, replayed: false, result: {} });
  }
  return Response.json(
    { ok: false, error, message: 'server words', actionId: body.actionId },
    { status: 409 },
  );
}

/** Apply a tap as the server does, whichever screen sent it. */
function tapOnServer(kind: 'extend' | 'skip', body: Partial<Tap['body']> = {}): string | null {
  const { actionId = 'other-screen', restId = 'set-1', skipped = false } = body;
  return adjustment.apply({ kind, actionId, restId, sawSkip: skipped }, current);
}

const restAfter = (restId: string): CurrentRest => ({ restId, endedAtMs: 0 });

beforeEach(async () => {
  adjustment = new RestAdjustment(() => ELAPSED_MS);
  current = restAfter('set-1');
  taps = [];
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

/** Tell the page what the server holds now. */
const push = (): Promise<void> =>
  act(async () => dashboardStore.getState().applySnapshot(snapshot(), 1_000_000));

describe('the rest ring (VW-1128)', () => {
  it('shows the remaining time on a page opened mid-rest', () => {
    expect(page.textContent).toContain('1:13');
  });

  it('counts on between snapshots', async () => {
    await act(async () => dashboardStore.getState().tick(1_003_000));
    expect(page.textContent).toContain('1:10');
  });

  it('agrees with the strip on the other pages after a tap', async () => {
    tapOnServer('extend');
    await push();

    const strip = mapStoreToLiveStrip(dashboardStore.getState(), { name: 'goals' });
    expect(strip).toMatchObject({ restRemainingMs: 103_000, restDurationMs: 150_000 });
    expect(page.textContent).toContain('1:43');
    expect(page.textContent).toContain('Rest is now 2:30 (+30 s)');
  });

  it('has no buttons while a set is open', async () => {
    current = undefined;
    await push();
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
    await push();
    expect(page.textContent).toContain('0:00');
    expect(page.textContent).toContain('Rest skipped');

    await press('+30 s');
    expect(taps.map(({ path, body }) => [path, body.skipped])).toEqual([
      ['/api/rest/skip', false],
      ['/api/rest/extend', true],
    ]);
  });

  it.each<[string, () => void, string]>([
    ['the next rest began', () => (current = restAfter('set-2')), 'That rest is already over.'],
    ['a set was opened', () => (current = undefined), 'That rest is already over.'],
    [
      'another screen skipped it',
      () => void tapOnServer('skip'),
      'The rest was skipped just before that tap.',
    ],
    [
      'other screens added the most time allowed',
      () => Array.from({ length: 20 }, () => tapOnServer('extend')),
      'This rest is at its limit of added time.',
    ],
  ])('says why a tap did not count after %s, and does not resend', async (_name, change, line) => {
    change();
    await press('+30 s');

    expect(taps).toHaveLength(1);
    expect(snapshotReads).toBe(1);
    expect(page.textContent).toContain(line);
  });

  it('drops the line once a later rest starts', async () => {
    current = restAfter('set-2');
    await press('+30 s');
    await push();
    expect(page.textContent).toContain('already over');

    current = restAfter('set-3');
    await push();
    expect(page.textContent).not.toContain('already over');
  });
});
