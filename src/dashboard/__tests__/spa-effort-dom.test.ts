// @vitest-environment happy-dom
//
// The effort question from the live page's own store to the wire and back (VW-499): the page is
// mounted for real, and a fake server keeps the answer. Every value is synthetic.

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Snapshot } from '../spa/adapter.js';
import { LivePagePanel } from '../spa/panels/LivePagePanel.js';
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
  effort: { reported: null } as { reported: number | string | null } | null,
};

interface Tap {
  path: string;
  body: { actionId: string; input: { setId: string; rir: number | string | null } };
}

let rest: typeof REST;
let taps: Tap[];
let isRefusing: boolean;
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
  if (url === '/api/snapshot') return Response.json(snapshot());
  const body = JSON.parse(String(init?.body)) as Tap['body'];
  taps.push({ path: url, body });
  if (isRefusing) return Response.json({ ok: false, error: 'INVALID' }, { status: 400 });
  rest = { ...rest, effort: { reported: body.input.rir } };
  return Response.json({ ok: true, actionId: body.actionId, replayed: false, result: {} });
}

beforeEach(async () => {
  rest = { ...REST };
  taps = [];
  isRefusing = false;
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

const QUESTION = 'How many more reps could you do?';
const sent = () => taps.map(({ path, body }) => [path, body.input]);

describe('the effort question (VW-499)', () => {
  it.each([
    ['0 reps in reserve', 0],
    ['1 rep in reserve', 1],
    ['3 reps in reserve', 3],
    ['4+ reps in reserve', '4+'],
  ])('saves %s and shows it in place of the question', async (label, rir) => {
    expect(page.textContent).toContain(QUESTION);

    await press(label);

    expect(sent()).toEqual([['/api/actions/set.report_effort', { setId: 'set-1', rir }]]);
    expect(page.textContent).not.toContain(QUESTION);
    expect(page.querySelector('[data-testid="effort-answer"]')?.textContent).toContain(
      `${label.replace(' ', '')}Saved to set 1`,
    );
  });

  it('clears the answer on Undo and asks again', async () => {
    await press('2 reps in reserve');
    await press('Undo');

    expect(sent()[1]).toEqual(['/api/actions/set.clear_effort', { setId: 'set-1', rir: null }]);
    expect(page.textContent).toContain(QUESTION);
  });

  it('takes the undo away after 8 seconds and keeps the answer', async () => {
    await press('2 reps in reserve');
    expect(button('Undo')).not.toBeNull();

    await act(async () => dashboardStore.getState().tick(Date.now() + 9_000));

    expect(button('Undo')).toBeNull();
    expect(page.textContent).toContain('Saved to set 1');
  });

  it('sends one answer for two quick taps', async () => {
    await press('2 reps in reserve', '3 reps in reserve');
    expect(taps).toHaveLength(1);
  });

  it('says a refused answer was not saved, and still asks', async () => {
    isRefusing = true;
    await press('2 reps in reserve');

    expect(page.textContent).toContain('Your last answer was not saved.');
    expect(page.textContent).toContain(QUESTION);
  });

  it('still says so when the next rest has begun', async () => {
    isRefusing = true;
    rest = { ...rest, restId: 'set-2' };
    await press('2 reps in reserve');
    expect(page.textContent).toContain('Your last answer was not saved.');

    await push({ restId: 'set-3' });
    expect(page.textContent).not.toContain('Your last answer was not saved.');
  });

  it('asks again about the next set', async () => {
    await press('2 reps in reserve');
    await push({ restId: 'set-2', effort: { reported: null } });

    expect(page.textContent).toContain(QUESTION);
  });

  it('is absent for a set that takes no answer, and leaves the rest running', async () => {
    await push({ effort: null });

    expect(page.textContent).not.toContain(QUESTION);
    expect(page.textContent).toContain('1:13');
  });
});
