// @vitest-environment happy-dom
//
// The `#/weight` page (VW-1010, V1) rendered from read-model payloads. Every weight here is
// invented.
//
// MUTATIONS (spa-weight-page.test.mutations.json):
// - Colouring a loss `success` fails "draws a gain and a loss with the same colour token".

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { WeightChange, WeightOverview } from '../read-models/weight-overview.js';
import { WeightView } from '../spa/weight/WeightView.js';
import type { WeightMilestoneView } from '../read-models/weight-overview.js';
import {
  milestoneCurrent,
  NOT_ENOUGH_WEIGH_INS,
  phaseLabel,
  rateDetail,
  rateHeadline,
  TREND_NEEDS_LINE,
} from '../spa/weight/weight-model.js';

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

const TODAY = '2026-03-30';
const NOT_ENOUGH: WeightChange = { kind: 'not_enough_weigh_ins' };

function change(changeLbs: number): WeightChange {
  return {
    kind: 'change',
    fromOn: '2026-03-02',
    toOn: TODAY,
    fromLbs: 170,
    toLbs: 170 + changeLbs,
    changeLbs,
    lbsPerWeek: changeLbs / 4,
    pctPerWeek: (changeLbs / 4 / 170) * 100,
  };
}

function page(fields: Partial<WeightOverview>): WeightOverview {
  return {
    today: TODAY,
    trend: { lbs: 171.2, readingCount: 6 },
    lastReading: { on: TODAY, lbs: 171.6 },
    rates: [
      { weeks: 4, change: change(4) },
      { weeks: 8, change: change(6) },
    ],
    weighInsLast28Days: 22,
    phase: null,
    milestones: [],
    ...fields,
  };
}

function render(data: WeightOverview): string {
  return renderToStaticMarkup(createElement(WeightView, { data, unit: 'lbs', narrow: false }));
}

function textOf(markup: string): string {
  const host = document.createElement('div');
  host.innerHTML = markup;
  return host.textContent ?? '';
}

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  vi.unstubAllGlobals();
});

describe('the change wording', () => {
  it('says a gain and a loss in the same words', () => {
    expect(rateHeadline(change(4), 4, 'lbs')).toBe('Up 4.0 lb over 4 weeks');
    expect(rateHeadline(change(-4), 4, 'lbs')).toBe('Down 4.0 lb over 4 weeks');
    expect(rateDetail(change(-4), 'lbs')).toBe('1.0 lb a week, 0.6% a week');
    expect(rateHeadline(change(0.02), 4, 'lbs')).toBe('No change over 4 weeks');
    expect(rateHeadline(NOT_ENOUGH, 8, 'lbs')).toBe(NOT_ENOUGH_WEIGH_INS);
  });

  it('draws a gain and a loss with the same colour token', () => {
    const up = render(page({ rates: [{ weeks: 4, change: change(4) }] }));
    const down = render(page({ rates: [{ weeks: 4, change: change(-4) }] }));

    expect(up).toContain('Up 4.0 lb over 4 weeks');
    expect(down).toContain('Down 4.0 lb over 4 weeks');
    expect(down.replace('Down', 'Up')).toBe(up);
  });

  it('carries no verdict, streak or projection anywhere on the page', () => {
    const text = textOf(render(page({ rates: [{ weeks: 4, change: change(-4) }] })));

    expect(text).not.toMatch(/streak|missed|great|good|bad|regain|on track|projected|fat/i);
  });
});

describe('the page after a gap', () => {
  it('leads with the reading, then says what a trend needs, and shows no rate', () => {
    const data = page({
      trend: null,
      lastReading: { on: TODAY, lbs: 174.4 },
      rates: [
        { weeks: 4, change: NOT_ENOUGH },
        { weeks: 8, change: NOT_ENOUGH },
      ],
      weighInsLast28Days: 1,
    });

    const text = textOf(render(data));

    expect(text.indexOf('Today')).toBeLessThan(text.indexOf(TREND_NEEDS_LINE));
    expect(text.indexOf('174.4 lb')).toBeLessThan(text.indexOf(TREND_NEEDS_LINE));
    expect(text).not.toContain('Trend, 7 days');
    expect(text).not.toMatch(/(Up|Down) [\d.]+ lb over/);
    expect(text.split(NOT_ENOUGH_WEIGH_INS)).toHaveLength(3);
  });
});

describe('the page on an empty store', () => {
  it('mounts from an empty API answer and says there are no weigh-ins yet', async () => {
    const empty = page({
      trend: null,
      lastReading: null,
      rates: [
        { weeks: 4, change: NOT_ENOUGH },
        { weeks: 8, change: NOT_ENOUGH },
      ],
      weighInsLast28Days: 0,
    });
    vi.stubGlobal('fetch', async () => Response.json(empty));
    const { WeightPage } = await import('../spa/weight/WeightPage.js');
    const container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(createElement(WeightPage));
    });

    await vi.waitFor(() => expect(container.textContent).toContain('No weigh-ins yet'));
    expect(container.textContent).toContain('No milestones set.');
  });
});

describe('a milestone', () => {
  it('keeps its reached date beside the current state', () => {
    const text = textOf(
      render(
        page({
          milestones: [
            {
              id: 'm1',
              kind: 'reading_below',
              valueLbs: 170,
              startsOn: '2026-03-01',
              state: {
                reachedOn: '2026-03-10',
                current: { latestReading: { on: TODAY, lbs: 172.4 } },
              },
            },
          ],
        }),
      ),
    );

    expect(text).toContain('A reading under 170.0 lb');
    expect(text).toContain('Reached Mar 10');
    expect(text).toContain('Latest reading 172.4 lb, today');
  });
});

describe('the phase card', () => {
  it('names the phase as a phase for every phase type', () => {
    expect(phaseLabel('fat-loss', 3)).toBe('Fat loss phase, 3 weeks in');
    expect(phaseLabel('gain', 1)).toBe('Gain phase, 1 week in');
    expect(phaseLabel('maintenance', 0)).toBe('Maintenance phase, under a week in');
    expect(phaseLabel('recomposition', 5)).toBe('Recomposition phase, 5 weeks in');
  });
});

describe('a held milestone', () => {
  function held(startsOn: string): WeightMilestoneView {
    return {
      id: 'm3',
      kind: 'held_below',
      valueLbs: 175,
      startsOn,
      windowDays: 28,
      minReadings: 16,
      state: { reachedOn: null, current: { window: { readingCount: 20, highestLbs: 174.6 } } },
    };
  }

  it('says where the count begins while less than a whole window has passed since the start', () => {
    expect(milestoneCurrent(held('2026-03-10'), 'lbs', TODAY)).toBe(
      'Since Mar 10: 20 weigh-ins, highest 174.6 lb, at least 16 needed',
    );
  });

  it('says "Last 28 days" once a whole window has passed since the start', () => {
    expect(milestoneCurrent(held('2026-03-03'), 'lbs', TODAY)).toBe(
      'Last 28 days: 20 weigh-ins, highest 174.6 lb, at least 16 needed',
    );
  });
});
