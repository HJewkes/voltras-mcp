// @vitest-environment happy-dom
//
// The session-complete ledger (VW-944, cards since VW-1177), mounted with `react-dom/client` over the
// synthetic design fixtures, `fetch` stubbed to answer the summary route with one.
// Tips are not open on mount, so these read only what the wall shows at a glance.

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type * as TitanUi from '@titan-design/react-ui';

import type { SessionSummaryView } from '../read-models/session-summary-view.js';
import { loadSummary, type SummaryFixture } from './fixtures/session-summary/load.js';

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

// Driven by a mock, not `matchMedia`: happy-dom lays nothing out, so the test reads the
// layout the band asks for at each width rather than measured geometry.
vi.mock('../spa/use-viewport.js', () => ({
  useIsNarrowViewport: vi.fn(() => false),
  useIsPhoneViewport: vi.fn(() => false),
  useIsWideViewport: vi.fn(() => true),
}));

// Null is titan's own answer before the first layout pass, which happy-dom never runs.
const measured = vi.hoisted(() => ({ width: null as number | null }));
vi.mock('@titan-design/react-ui', async (importOriginal) => ({
  ...(await importOriginal<typeof TitanUi>()),
  useMeasuredWidth: () => ({ width: measured.width, onLayout: () => {} }),
}));

const { useIsNarrowViewport, useIsWideViewport } = await import('../spa/use-viewport.js');
const { SessionSummaryPage } = await import('../../ui/summary/SessionSummaryPage.js');
const { dashboardStore } = await import('../spa/store.js');

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  vi.unstubAllGlobals();
  vi.mocked(useIsNarrowViewport).mockReturnValue(false);
  vi.mocked(useIsWideViewport).mockReturnValue(true);
  measured.width = null;
  dashboardStore.getState().applyPlanner({ sessionSummary: null, plannerError: null });
  dashboardStore.getState().setDisplayUnit('lbs');
});

function mountFixture(name: SummaryFixture): Promise<HTMLElement> {
  return mountView(loadSummary(name));
}

async function mountView(view: SessionSummaryView): Promise<HTMLElement> {
  const body = JSON.stringify(view);
  vi.stubGlobal(
    'fetch',
    async () => new Response(body, { headers: { 'content-type': 'application/json' } }),
  );
  const container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(createElement(SessionSummaryPage, { sessionId: 'fixture' }));
  });
  await vi.waitFor(() => expect(container.textContent).not.toContain('Loading session summary'));
  return container;
}

function all(container: HTMLElement, testId: string): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`)];
}

function card(container: HTMLElement, name: string): HTMLElement {
  const found = all(container, 'summary-card').find((el) => el.textContent?.startsWith(name));
  if (found === undefined) throw new Error(`no card for ${name}`);
  return found;
}

// The full session with one exercise's recommendation turned into a 5 lb step up.
function fullSessionAdding(exercise: string): SessionSummaryView {
  const view = loadSummary('2-full-session');
  const exercises = view.exercises.map((e) =>
    e.name === exercise && e.progression !== null
      ? { ...e, progression: { ...e.progression, delta: 5 } }
      : e,
  );
  return { ...view, exercises };
}

/** How wide the first `n` columns of a set's row are. */
function columnWidths(row: HTMLElement | undefined, n: number): string[] {
  const cells = [...(row?.firstElementChild?.children ?? [])] as HTMLElement[];
  return cells.slice(0, n).map((cell) => cell.style.width);
}

function count(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

describe('the session-complete ledger (VW-944)', () => {
  it('shows one card per exercise with its verdict and next load', async () => {
    const container = await mountFixture('2-full-session');
    const read = (name: string): string | null => card(container, name).textContent;

    expect(all(container, 'summary-card')).toHaveLength(4);
    expect(read('Cable Romanian Deadlift')).toMatch(/Slowing.*Next time.*120 lb.*Hold/);
    expect(read('Seated Cable Row')).toMatch(/Good.*Next time.*105 lb.*Add 5 lb/);
    expect(read('Standing Cable Chest Press')).toMatch(/Grinding.*75 lb.*Back off 5 lb/);
    expect(read('Face Pull')).toMatch(/Good.*No recommendation/);
  });

  it('shows the session before on the card that has one, and nothing on the rest', async () => {
    const container = await mountFixture('2-full-session');
    const cards = all(container, 'summary-card').map((el) => el.textContent);

    expect(card(container, 'Seated Cable Row').textContent).toContain('Last: 3×15 @ 95 lb');
    expect(cards.filter((text) => text?.includes('Last:'))).toHaveLength(1);
  });

  it('leaves "Next time" out for a lift trained since, and keeps the session before', async () => {
    const view = loadSummary('2-full-session');
    const exercises = view.exercises.map((e, index) =>
      index === 1
        ? { ...e, progression: null, progressionNote: 'Trained since.', trainedSince: true }
        : e,
    );
    const page = await mountView({ ...view, exercises });
    const trained = card(page, 'Seated Cable Row').textContent;

    expect(trained).not.toMatch(/Next time|No recommendation/);
    expect(trained).toContain('Last: 3×15 @ 95 lb');
    expect(card(page, 'Cable Romanian Deadlift').textContent).toContain('Next time');
    expect(card(page, 'Face Pull').textContent).toMatch(/Next time.*No recommendation/);
  });

  it('ends a card at the verdict when a lift trained since has no session before', async () => {
    const view = loadSummary('2-full-session');
    const old = { progression: null, trainedSince: true, previous: null };

    const page = await mountView({ ...view, exercises: [{ ...view.exercises[0]!, ...old }] });

    expect(all(page, 'summary-card')[0]?.textContent).toMatch(/Est\. max 168→160 · −5%$/);
  });

  it('shows the session before in kg when the lifter reads kg', async () => {
    dashboardStore.getState().setDisplayUnit('kg');

    const text = (await mountFixture('2-full-session')).textContent ?? '';

    expect(text).toContain('Last: 3×15 @ 43 kg');
  });

  it('claims no effort reading and no all-time record', async () => {
    const text = (await mountFixture('2-full-session')).textContent ?? '';

    expect(text).not.toMatch(/\bRPE\b/);
    expect(text).not.toMatch(/\bPR\b/);
    expect(text).toContain('RIR · Calibrating');
  });

  it('names a back-off beside a good verdict once, as a short label', async () => {
    const text = (await mountFixture('1-current')).textContent ?? '';

    expect(count(text, 'Moved well · missed reps')).toBe(1);
    // The sentence is the tip, never visible text (titan design floor).
    expect(text).not.toContain('Moved well, but missed reps.');
  });

  it('names no disagreement where the verdict and the plan agree', async () => {
    const text = (await mountFixture('2-full-session')).textContent ?? '';

    expect(text).not.toMatch(/Moved well ·|Struggled ·/);
  });

  it('reads a slowing bar beside a load step as no struggle', async () => {
    const text = (await mountView(fullSessionAdding('Cable Romanian Deadlift'))).textContent ?? '';

    expect(text).toContain('Slowing');
    expect(text).not.toContain('Struggled · plan adds');
  });

  it('names a load step taken while the bar was grinding', async () => {
    const view = fullSessionAdding('Standing Cable Chest Press');
    const text = (await mountView(view)).textContent ?? '';

    expect(count(text, 'Struggled · plan adds')).toBe(1);
  });

  it('paints the back-off chip and next load in no status colour', async () => {
    const container = await mountFixture('2-full-session');
    // The verdict's own bar carries tone; next time never does.
    const nextTime = card(container, 'Standing Cable Chest Press').querySelector(
      '[data-testid="summary-next-time"]',
    );

    expect(nextTime?.textContent).toContain('75 lb');
    expect(nextTime?.innerHTML).not.toMatch(/status-|error|warning|success/);
    expect(nextTime?.innerHTML).not.toMatch(/rgba\((209, 67, 67|224, 82, 84|249, 180, 21)/);
  });

  it('shows loads and steps in kg that agree with each other', async () => {
    dashboardStore.getState().setDisplayUnit('kg');
    const text = (await mountFixture('1-current')).textContent ?? '';

    expect(text).toContain('61 kg');
    expect(text).toContain('Back off 3 kg');
    expect(text).not.toMatch(/\d lb\b/);
  });

  it('marks an open session and gives it no duration', async () => {
    const container = await mountFixture('3-edges');
    const text = container.textContent ?? '';

    expect(text).toContain('Session still open');
    expect(text).not.toMatch(/\d+ min\b/);
  });

  it('puts the totals over their words, and says what the lifted weight leaves out', async () => {
    const container = await mountFixture('2-full-session');
    const totals = container.querySelector('[data-testid="summary-totals"]');
    const cells = [...(totals?.children ?? [])].map((cell) =>
      [...cell.children].map((line) => line.textContent),
    );

    expect(cells.map(([, label]) => label)).toEqual(['lifts', 'sets', 'reps', 'lifted', 'time']);
    expect(cells[0]).toEqual(['4', 'lifts']);
    expect(container.textContent).toContain('Lifted excl. 2 unloaded sets');
  });

  it('switches every load from the header, on buttons big enough for a finger', async () => {
    const container = await mountFixture('1-current');
    const kg = [...container.querySelectorAll<HTMLElement>('[role="button"]')].find(
      (button) => button.textContent === 'kg',
    )!;

    expect(kg.style.minHeight).toBe('44px');
    act(() => kg.click());

    expect(container.textContent).toContain('61 kg');
  });

  it('heads a card with the display name and no raw catalog id', async () => {
    const facePull = card(await mountFixture('2-full-session'), 'Face Pull');

    expect(facePull.textContent).toContain('Face Pull');
    expect(facePull.textContent).not.toContain('face-pull');
  });
});

describe('the sets on a card (VW-1177)', () => {
  it('gives each set one row, warm-ups by name and working sets from 1', async () => {
    const deadlift = card(await mountFixture('2-full-session'), 'Cable Romanian Deadlift');
    const rows = all(deadlift, 'summary-set').map((row) => row.textContent);

    expect(rows).toEqual([
      'Warm-up860 lb5%',
      'Warm-up690 lb6%',
      '112120 lb14%',
      '211120 lb18%',
      '310120 lb23%',
    ]);
  });

  it('says in words what the verdict read', async () => {
    const press = card(await mountFixture('2-full-session'), 'Standing Cable Chest Press');

    expect(press.textContent).toContain('Set 3 slowed 34% · range held, tempo slipping');
  });

  it('adds best speed and estimated max once the card is wide enough', async () => {
    const heads = async (): Promise<string> =>
      card(await mountFixture('1-current'), 'Cable Chest Fly').textContent ?? '';

    measured.width = 479;
    expect(await heads()).not.toContain('Best m/s');
    act(() => root?.unmount());
    measured.width = 480;
    expect(await heads()).toContain('Best m/s');
  });

  it('opens the reps from a tap on the head, and closes them again', async () => {
    const deadlift = card(await mountFixture('2-full-session'), 'Cable Romanian Deadlift');
    const head = deadlift.querySelector<HTMLElement>('[aria-expanded]')!;
    const facts = 'Best rep 0.62 m/s, last 0.53 · est. max 168 lb (best)';

    expect(head.getAttribute('aria-expanded')).toBe('false');
    expect(deadlift.textContent).not.toContain(facts);
    act(() => head.click());
    expect(head.getAttribute('aria-expanded')).toBe('true');
    expect(deadlift.textContent).toContain(facts);
    act(() => head.click());
    expect(deadlift.textContent).not.toContain(facts);
  });

  it('offers no reps to open on a lift with no bar speed', async () => {
    const curl = card(await mountFixture('3-edges'), 'Cable Biceps Curl');

    expect(curl.querySelector('[aria-expanded]')).toBeNull();
    expect(curl.textContent).toContain('No bar-speed data');
  });
});

describe('a bar two units share (VW-1177)', () => {
  /** The chest fly on two units at `half` each, with next time's load as the server sends it. */
  function onBar(half: number): SessionSummaryView {
    const view = loadSummary('1-current');
    const barLoad = { otherUnitLbs: half, effort: { weightLbs: 2 * half, repCount: 5 } };
    const pair = { side: 'left', barLoad } as const;
    const exercises = view.exercises.map((e) => ({
      ...e,
      topWeightLbs: half,
      sets: e.sets.map((set) => ({ ...set, ...pair, weightLbs: half, bilateralGroupId: set.id })),
      progression: {
        ...e.progression!,
        delta: 4,
        nextLoadLbs: 2 * half + 4,
        nextPerUnitLbs: half + 2,
      },
    }));
    return { ...view, exercises };
  }

  it('shows the total, the step in total, and what to set each unit to', async () => {
    const text = (await mountView(onBar(40))).textContent ?? '';

    expect(text).toContain('Cables: 40 + 40 lb. Bar weight not measured.');
    expect(count(text, '80 lb total')).toBe(2);
    expect(text).toContain('Next time84 lb total42 lb eachAdd 4 lb');
  });

  it('keeps the set totals and names no next load after six months away', async () => {
    const view = onBar(40);
    const progressionNote = 'Ask Claude for a starting load.';
    const old = { progression: null, progressionNote };
    const page = await mountView({ ...view, exercises: [{ ...view.exercises[0]!, ...old }] });
    const nextTime = all(page, 'summary-next-time')[0]!;

    expect(count(page.textContent ?? '', '80 lb total')).toBe(2);
    expect(nextTime.textContent).toBe('Next timeNo recommendation');
    expect(nextTime.querySelector('[aria-label="No recommendation"]')).not.toBeNull();
  });

  it('gives a longer load a wider column on a phone', async () => {
    vi.mocked(useIsNarrowViewport).mockReturnValue(true);
    const columns = async (half: number): Promise<string[]> =>
      columnWidths(all(await mountView(onBar(half)), 'summary-set')[0], 2);

    expect(await columns(40)).toEqual(['66px', '82px']);
    act(() => root?.unmount());
    expect(await columns(70)).toEqual(['66px', '96px']);
  });
});

describe('a dumbbell lift logged by hand (VW-1177)', () => {
  /** The chest fly as the server sends a hand-logged pair: loads and reps, nothing measured. */
  function onDumbbells(weightLbs: number): SessionSummaryView {
    const view = loadSummary('1-current');
    const unmeasured = { velocityLossPct: null, bestRepVelocity: null, repVelocities: [] };
    const exercises = view.exercises.map((e) => ({
      ...e,
      verdict: null,
      progression: null,
      progressionNote: 'Not in your current program, so there is no load to progress.',
      sets: e.sets.map((set) => ({ ...set, ...unmeasured, weightLbs, isPerHand: true as const })),
    }));
    return { ...view, exercises };
  }

  it('shows the load in each hand, and a dash or a reason for what nobody measured', async () => {
    const page = await mountView(onDumbbells(35));

    expect(all(page, 'summary-set').map((el) => el.textContent)).toEqual([
      '1535 lb each—',
      '2535 lb each—',
    ]);
    expect(page.textContent).toContain('No bar-speed data');
    expect(page.textContent).toContain('Next timeNo recommendation');
    expect(page.querySelector('[aria-expanded]')).toBeNull();
  });

  it('gives a three-digit load a wider column on a phone, so "each" is not cut off', async () => {
    vi.mocked(useIsNarrowViewport).mockReturnValue(true);
    const columns = async (weightLbs: number): Promise<string[]> =>
      columnWidths(all(await mountView(onDumbbells(weightLbs)), 'summary-set')[0], 2);

    expect(await columns(35)).toEqual(['66px', '82px']);
    act(() => root?.unmount());
    expect(await columns(105)).toEqual(['66px', '96px']);
  });
});

describe('where the cards go (VW-1177)', () => {
  const columnsOf = (container: HTMLElement): number[] =>
    all(container, 'summary-column').map((column) => all(column, 'summary-card').length);

  it('fills three columns on a wide screen and two on an iPad held upright', async () => {
    expect(columnsOf(await mountFixture('2-full-session'))).toEqual([1, 2, 1]);
    act(() => root?.unmount());
    vi.mocked(useIsWideViewport).mockReturnValue(false);
    expect(columnsOf(await mountFixture('2-full-session'))).toEqual([2, 2]);
  });

  it('keeps workout order in one column on a phone, with load before reps', async () => {
    vi.mocked(useIsNarrowViewport).mockReturnValue(true);
    vi.mocked(useIsWideViewport).mockReturnValue(false);
    const container = await mountFixture('2-full-session');
    const names = all(container, 'summary-card').map((el) => el.textContent ?? '');

    expect(columnsOf(container)).toEqual([4]);
    expect(names[0]).toMatch(/^Cable Romanian Deadlift/);
    expect(names[3]).toMatch(/^Face Pull/);
    expect(
      all(container, 'summary-set')
        .slice(0, 5)
        .map((row) => row.textContent),
    ).toEqual([
      'Warm-up60 lb×85%',
      'Warm-up90 lb×66%',
      '1120 lb×1214%',
      '2120 lb×1118%',
      '3120 lb×1023%',
    ]);
  });
});
