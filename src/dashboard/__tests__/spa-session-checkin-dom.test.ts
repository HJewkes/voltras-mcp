// @vitest-environment happy-dom
//
// The optional check-in on the session summary (VW-1131), mounted with `react-dom/client` and
// `fetch` stubbed to answer the summary route and the action route.

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { SessionCheckinView } from '../read-models/session-summary-view.js';
import { loadSummary } from './fixtures/session-summary/load.js';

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

const { SessionSummaryPage } = await import('../../ui/summary/SessionSummaryPage.js');
const { dashboardStore } = await import('../spa/store.js');

const EMPTY: SessionCheckinView = { answers: {}, notes: null, gatedOpen: true };
const SAVED: SessionCheckinView = {
  answers: { felt: 'Strong.', soreness: 'low', feel: '+2' },
  notes: 'Left knee is fine.',
  gatedOpen: true,
};

interface Posted {
  actionId: string;
  input: { sessionId: string; answers: { code: string; value: string }[] };
}

let root: Root | null = null;
let container: HTMLElement;
let posted: Posted[] = [];

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  posted = [];
  vi.unstubAllGlobals();
  dashboardStore.getState().applyPlanner({ sessionSummary: null, plannerError: null });
});

const stored =
  (withheld: string[] = []) =>
  (body: Posted) =>
    Response.json({
      ok: true,
      result: { written: body.input.answers.length - withheld.length, withheld },
    });

type Answer = (body: Posted) => Response;

/** Mounts the page; each post to the action takes the next of `answers`, then stores. */
async function mount(checkin: SessionCheckinView | undefined, answers: Answer[] = []) {
  const view = { ...loadSummary('2-full-session'), ...(checkin === undefined ? {} : { checkin }) };
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/api/bootstrap') return Response.json({ token: 'test-token' });
    if (!url.startsWith('/api/actions/')) return Response.json(view);
    expect(url).toBe('/api/actions/session.checkin');
    const body = JSON.parse(String(init?.body)) as Posted;
    posted.push(body);
    return (answers.shift() ?? stored())(body);
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(createElement(SessionSummaryPage, { sessionId: 'fixture' }));
  });
  await vi.waitFor(() => expect(container.textContent).not.toContain('Loading session summary'));
}

const card = (): HTMLElement | null => container.querySelector('[data-testid="session-checkin"]');

async function press(role: 'button' | 'radio', label: string): Promise<void> {
  const found = [...(card()?.querySelectorAll<HTMLElement>(`[role="${role}"]`) ?? [])].find(
    (el) => el.textContent === label,
  );
  if (found === undefined) throw new Error(`no ${role} "${label}" in: ${card()?.textContent}`);
  await act(async () => found.click());
}

async function type(label: string, value: string): Promise<void> {
  const field = card()?.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${label}"]`);
  if (field === null || field === undefined) throw new Error(`no field "${label}"`);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
      field,
      value,
    );
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('the session check-in on the summary (VW-1131)', () => {
  it('starts closed and leaves the whole summary on the page', async () => {
    await mount(EMPTY);

    expect(card()?.textContent).toBe('Check-in (optional)Add check-in');
    expect(container.querySelectorAll('[data-testid="summary-card"]')).toHaveLength(4);
  });

  it('is left out when the server offers none', async () => {
    await mount(undefined);

    expect(card()).toBeNull();
  });

  it('posts only what was answered and shows it as saved', async () => {
    await mount(EMPTY);
    await press('button', 'Add check-in');
    await type('How did you feel?', '  Strong.  ');
    await press('radio', 'Medium');
    await press('button', 'Save');

    expect(posted).toHaveLength(1);
    expect(posted[0].input).toEqual({
      sessionId: loadSummary('2-full-session').session.id,
      answers: [
        { code: 'felt', value: 'Strong.' },
        { code: 'soreness', value: 'medium' },
      ],
    });
    expect(card()?.textContent).toBe('Check-in savedHow did you feel?Strong.SorenessMediumChange');
  });

  it('shows a stored check-in as saved, with the answers it does not ask for', async () => {
    await mount(SAVED);

    const text = card()?.textContent ?? '';
    expect(text).toContain('Check-in saved');
    expect(text).toContain('How the session felt, -5 to +5+2');
    expect(text).toContain('NotesLeft knee is fine.');
  });

  it('posts only the changed answer when correcting', async () => {
    await mount(SAVED);
    await press('button', 'Change');
    await press('radio', 'High');
    await press('button', 'Save');

    expect(posted[0].input.answers).toEqual([{ code: 'soreness', value: 'high' }]);
    expect(card()?.textContent).toContain('SorenessHigh');
    expect(card()?.textContent).toContain('Strong.');
  });

  it('posts nothing when a saved check-in is unchanged or emptied', async () => {
    await mount(SAVED);
    await press('button', 'Change');
    await press('button', 'Save');
    expect(card()?.textContent).toContain('Check-in saved');

    await press('button', 'Change');
    await type('How did you feel?', ' ');
    await press('button', 'Save');
    expect(card()?.textContent).toContain('can be changed but not removed');
    expect(posted).toEqual([]);
  });

  it('posts nothing for a blank form', async () => {
    await mount(EMPTY);
    await press('button', 'Add check-in');
    await press('button', 'Save');
    expect(card()?.textContent).toContain('Answer at least one question');
    expect(posted).toEqual([]);
  });

  it('does not ask the week-one questions before they open', async () => {
    await mount({ ...EMPTY, gatedOpen: false });
    await press('button', 'Add check-in');

    const text = card()?.textContent ?? '';
    expect(text).toContain('How are you feeling about the next session?');
    expect(text).not.toMatch(/Soreness|Joint|Motivation/);
  });

  it('shows the stored check-in when the page opens over an older loaded summary', async () => {
    dashboardStore.getState().applyPlanner({
      sessionSummary: { ...loadSummary('2-full-session'), checkin: EMPTY },
    });

    await mount(SAVED);

    await vi.waitFor(() => expect(card()?.textContent).toContain('Check-in saved'));
  });

  it('names an answer the write withheld instead of showing it as saved', async () => {
    await mount(EMPTY, [stored(['soreness'])]);
    await press('button', 'Add check-in');
    await press('radio', 'Low');
    await press('button', 'Save');

    expect(card()?.textContent).toContain('Not saved: Soreness');
    expect(card()?.textContent).toContain('Check-in (optional)');
  });

  it('keeps the answers after a failed save and retries under the same id', async () => {
    await mount(EMPTY, [() => Response.json({ error: 'boom' }, { status: 500 })]);
    await press('button', 'Add check-in');
    await type('Any questions?', 'Same time next week?');
    await press('button', 'Save');
    expect(card()?.textContent).toContain('Not saved: the dashboard server did not answer');

    await press('button', 'Retry');

    expect(posted).toHaveLength(2);
    expect(posted[1]).toEqual(posted[0]);
    expect(card()?.textContent).toContain('Check-in saved');
  });
});
