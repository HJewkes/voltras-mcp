// @vitest-environment happy-dom
//
// The `#/weight` page (VW-1010) rendered from read-model payloads, each built by the read
// model from invented readings.
//
// MUTATIONS (spa-weight-page.test.mutations.json):
// - Colouring a week's bar by its sign fails "draws a gain and a loss in the same colour".
// - Filling a day without a weigh-in fails "shows a day without a weigh-in as a blank".
// - Leaving the weekly basis off the rate fails "joins them with a dashed line and says the
//   rate is from weekly weigh-ins".
// - Drawing no weekly line fails the same test.
// - Reading a held rate as no rate fails "says the rate is held and until when, and marks the
//   window instead of a projection".
// - Dimming no week fails "marks the phase start and dims the weeks before it, the headline
//   unchanged".

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { addDays } from '../../plan/block-calendar.js';
import {
  buildWeightOverview,
  type WeightOverview,
  type WeightOverviewInput,
} from '../read-models/weight-overview.js';
import type { BodyRow } from '../read-models/weight-series.js';
import type { StoredWeightMilestone } from '../../store/types.js';
import { WeightView } from '../spa/weight/WeightView.js';
import { TREND_NEEDS_LINE } from '../spa/weight/weight-model.js';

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
const WOBBLE = [0.5, -0.4, 0.8, -0.6, 0.1, -0.3, 0.4];

function reading(daysAgo: number, lbs: number, extra: Partial<BodyRow> = {}): BodyRow {
  return { measuredAt: `${addDays(TODAY, -daysAgo)}T07:00:00.000Z`, bodyweightLbs: lbs, ...extra };
}

function daily(from: number, to: number, lbsAt: (daysAgo: number) => number): BodyRow[] {
  const rows: BodyRow[] = [];
  for (let d = from; d >= to; d--) rows.push(reading(d, lbsAt(d) + WOBBLE[d % 7]));
  return rows;
}

/** Level for a year, then losing 0.2 lb a day for 10 weeks down to about 169. */
const levelThenLosing = daily(400, 0, (d) => 169 + 0.2 * Math.min(70, d));

function milestone(fields: Partial<StoredWeightMilestone>): StoredWeightMilestone {
  return {
    id: 'm1',
    userId: 'local',
    kind: 'trend_at_or_below',
    valueLbs: 168,
    startsOn: addDays(TODAY, -40),
    declaredAt: `${addDays(TODAY, -40)}T12:00:00.000Z`,
    ...fields,
  };
}

function page(input: Partial<WeightOverviewInput>): WeightOverview {
  return buildWeightOverview({ readings: [], milestones: [], phases: [], today: TODAY, ...input });
}

function host(markup: string): HTMLElement {
  const div = document.createElement('div');
  div.innerHTML = markup;
  return div;
}

function render(data: WeightOverview, narrow = false): HTMLElement {
  return host(renderToStaticMarkup(createElement(WeightView, { data, unit: 'lbs', narrow })));
}

/** Up for five weeks, then down for five: both signs in the weekly bars. */
const upThenDown = daily(70, 0, (d) => (d > 35 ? 170 - (d - 35) * 0.1 : 170 - (35 - d) * 0.1));

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  vi.unstubAllGlobals();
});

describe('the colour of a change', () => {
  it('draws a gain and a loss in the same colour', () => {
    const view = render(page({ readings: upThenDown }));
    const bars = [...view.querySelectorAll('[data-testid="weight-weekly-bar"] rect')];
    const labels = bars.map((bar) => bar.parentElement?.textContent ?? '');

    expect(labels.some((l) => l.startsWith('+'))).toBe(true);
    expect(labels.some((l) => l.startsWith('-'))).toBe(true);
    expect(new Set(bars.map((bar) => bar.getAttribute('fill'))).size).toBe(1);
  });

  it('carries no verdict, streak or claim about what the change is', () => {
    const text = render(page({ readings: upThenDown })).textContent ?? '';

    expect(text).not.toMatch(/streak|missed|great|good|bad|regain|on track|fat loss/i);
  });
});

describe('the main chart', () => {
  it('shows the trend, the distance to the next milestone and the 4-week rate', () => {
    const view = render(
      page({ readings: daily(70, 0, (d) => 168 + d * 0.1), milestones: [milestone({})] }),
    );

    expect(view.querySelector('[data-testid="weight-trend"]')?.textContent).toMatch(/^168\.\dlb$/);
    expect(view.querySelector('[data-testid="weight-to-next"]')?.textContent).toMatch(
      /^0\.\dlb to next milestone$/,
    );
    expect(view.querySelector('[data-testid="weight-rate"]')?.textContent).toBe(
      '-0.7lb a week, last 4 weeks',
    );
  });

  it('dates a milestone the projection reaches as a span of days', () => {
    const view = render(
      page({ readings: levelThenLosing, milestones: [milestone({ valueLbs: 168 })] }),
    );

    const crossing = view.querySelector('[data-testid="weight-chart-crossing"]')?.textContent;
    expect(crossing).toMatch(/^[A-Z][a-z]{2} \d{1,2} – [A-Z][a-z]{2} \d{1,2}$/);
  });
});

describe('the legend under the chart (VW-1090)', () => {
  it('says what the band claims, and the spread around the line', () => {
    const view = render(page({ readings: levelThenLosing }));

    expect(view.querySelector('[data-testid="weight-chart-legend"]')?.textContent).toBe(
      '8 in 10 of your past 4-week projections landed inside the shaded band. ' +
        "The faint band around the line is a typical day's spread.",
    );
  });

  it('claims nothing for a band that is not drawn', () => {
    const view = render(page({ readings: daily(40, 0, () => 172) }));

    expect(view.querySelector('[data-testid="weight-chart-band"]')).toBeNull();
    expect(view.querySelector('[data-testid="weight-chart-legend"]')?.textContent).not.toMatch(
      /8 in 10/,
    );
  });
});

describe('the page after a gap', () => {
  it('leads with the reading, then says what a trend needs, and projects nothing', () => {
    const data = page({ readings: [...daily(70, 40, () => 175), reading(0, 174.4)] });

    const view = render(data);
    const text = view.textContent ?? '';

    expect(text.indexOf('174.4')).toBeLessThan(text.indexOf(TREND_NEEDS_LINE));
    expect(view.querySelector('[data-testid="weight-trend"]')).toBeNull();
    expect(view.querySelector('[data-testid="weight-chart-projection"]')).toBeNull();
    expect(view.querySelectorAll('[data-testid="weight-chart-trend"]').length).toBeLessThanOrEqual(
      1,
    );
  });
});

describe('weekly weigh-ins (VW-1099)', () => {
  // Weekly for 10 weeks, 0.5 lb lower each week.
  const readings = [70, 63, 56, 49, 42, 35, 28, 21, 14, 7, 0].map((d) => reading(d, 175 + d / 14));

  it('joins them with a dashed line and says the rate is from weekly weigh-ins', () => {
    const view = render(page({ readings }));

    expect(view.querySelectorAll('[data-testid="weight-chart-weekly"]')).toHaveLength(1);
    expect(view.querySelector('[data-testid="weight-rate"]')?.textContent).toBe(
      '-0.5lb a week, last 4 weeks, from weekly weigh-ins',
    );
    expect(view.querySelector('[data-testid="weight-chart-legend"]')?.textContent).toContain(
      'a finely dashed line joins each to the one before',
    );
    expect(
      render(page({ readings }), true).querySelector('[data-testid="weight-rate"]')?.textContent,
    ).toBe('-0.5lb/wk, 4 weeks, weekly');
  });
});

describe('settling after a break in weigh-ins (VW-1099)', () => {
  // A year of daily readings, 6 days without one, then 6 days back, 6 lb up.
  const readings = [...daily(400, 11, () => 170), ...daily(5, 0, () => 176)];

  it('says the rate is held and until when, and marks the window instead of a projection', () => {
    const view = render(page({ readings }));

    expect(view.querySelector('[data-testid="weight-rate"]')?.textContent).toBe(
      'Last 4 weeks: held until Apr 8 while readings settle after a break',
    );
    expect(view.querySelector('[data-testid="weight-chart-settling"]')?.textContent).toBe(
      'settling',
    );
    expect(view.querySelector('[data-testid="weight-chart-projection"]')).toBeNull();
    expect(view.querySelectorAll('[data-testid="weight-chart-dot"]').length).toBeGreaterThan(0);
    expect(view.querySelector('[data-testid="weight-chart-legend"]')?.textContent).toContain(
      'After 5 or more days between weigh-ins, the rates and the projection wait 2 weeks',
    );
  });

  it('keeps the phone line short and blames no one', () => {
    const phone = render(page({ readings }), true);

    expect(phone.querySelector('[data-testid="weight-rate"]')?.textContent).toBe(
      '4 weeks: held until Apr 8',
    );
    expect(phone.textContent).not.toMatch(/missed|streak|skipped|gained|regain|fault/i);
  });
});

describe('the held strip', () => {
  it('shows a day without a weigh-in as a blank', () => {
    const readings = daily(40, 0, () => 169).filter((_, i) => i % 4 !== 0);
    const held = milestone({ id: 'h', kind: 'held_below', valueLbs: 170, windowDays: 28 });

    const view = render(page({ readings, milestones: [held] }));
    const blanks = [...view.querySelectorAll<HTMLElement>('[data-testid="held-day-none"]')];
    const filled = view.querySelector<HTMLElement>('[data-testid="held-day-under"]');

    expect(blanks.length).toBeGreaterThan(0);
    for (const blank of blanks) {
      expect(blank.style.backgroundColor).toBe('');
      expect(blank.style.border).toBe('');
    }
    expect(filled?.style.backgroundColor).not.toBe('');
  });

  it('shows no projected date for a held milestone', () => {
    const readings = daily(70, 0, (d) => 171 + d * 0.1);
    const held = milestone({ id: 'h', kind: 'held_below', valueLbs: 169, windowDays: 28 });

    const view = render(page({ readings, milestones: [held] }));

    expect(view.querySelector('[data-testid="weight-chart-crossing"]')).toBeNull();
  });
});

describe('the change each week', () => {
  it('marks the phase start and dims the weeks before it, the headline unchanged', () => {
    const phaseStart = addDays(TODAY, -24);
    const phases = [
      {
        id: 'p1',
        userId: 'local',
        phase: 'fat-loss',
        startedAt: `${phaseStart}T06:00:00.000Z`,
        declaredAt: `${phaseStart}T06:00:00.000Z`,
      },
    ];

    const data = page({ readings: upThenDown, phases });
    const view = render(data);
    const card = view.querySelector('[data-testid="weight-weekly-card"]');
    const rects = [...view.querySelectorAll('[data-testid="weight-weekly-bar"] rect')];
    const dimmed = rects.filter((r) => r.getAttribute('data-before-phase') === 'true');

    expect(card?.textContent).toContain('since phase start');
    expect(view.querySelector('[data-testid="weight-weekly-phase-start"]')?.textContent).toBe(
      'Phase start',
    );
    expect(dimmed.length).toBeGreaterThan(0);
    expect(dimmed.length).toBeLessThan(rects.length);
    const opacity = (r: Element) => Number(r.getAttribute('opacity'));
    const inPhase = rects.filter((r) => !dimmed.includes(r)).map(opacity);
    for (const r of dimmed) expect(opacity(r)).toBeLessThan(Math.min(...inPhase) / 2);
  });

  it('dims nothing and marks nothing without a declared phase', () => {
    const view = render(page({ readings: upThenDown }));

    expect(view.querySelector('[data-testid="weight-weekly-phase-start"]')).toBeNull();
    expect(view.querySelector('[data-before-phase="true"]')).toBeNull();
  });
});

describe('the waist chart', () => {
  it('labels the first and last reading', () => {
    const readings = [
      ...daily(70, 0, () => 172),
      ...[70, 56, 42, 28, 14, 7, 0].map((d, i) => reading(d, 172, { waistIn: 38 - i * 0.3 })),
    ];

    const chart = render(page({ readings })).querySelector('[data-testid="weight-waist-chart"]');
    const text = chart?.textContent ?? '';

    expect(chart?.querySelectorAll('[data-testid="weight-waist-dot"]')).toHaveLength(7);
    expect(text).toContain('38.0');
    expect(text).toContain('36.2');
  });
});

describe('the body-fat chart', () => {
  it('draws each reading with its error, and joins readings of one source only', () => {
    const readings = [
      ...daily(70, 0, () => 172),
      reading(60, 173, { bodyFatPct: 24.0, bodyFatSource: 'consumer_bia' }),
      reading(45, 173, { bodyFatPct: 23.6, bodyFatSource: 'consumer_bia' }),
      reading(30, 172, { bodyFatPct: 25.5, bodyFatSource: 'dexa' }),
      reading(10, 172, { bodyFatPct: 23.0, bodyFatSource: 'navy_tape' }),
    ];

    const view = render(page({ readings }));

    expect(view.querySelectorAll('[data-testid="weight-body-fat-dot"]')).toHaveLength(4);
    expect(view.querySelectorAll('[data-testid="weight-body-fat-run"]')).toHaveLength(1);
    expect(view.querySelectorAll('[data-testid="weight-body-fat-error"]')).toHaveLength(3);
  });
});

describe('the phone layout', () => {
  const readings = levelThenLosing;
  const milestones = [
    milestone({ id: 'a', valueLbs: 168 }),
    milestone({ id: 'b', kind: 'reading_below', valueLbs: 168 }),
    milestone({ id: 'h', kind: 'held_below', valueLbs: 175, windowDays: 28 }),
  ];

  it('lists the milestones by name with their spans, and only on the phone', () => {
    const phone = render(page({ readings, milestones }), true);
    const wide = render(page({ readings, milestones }), false);
    const rows = [...phone.querySelectorAll('[data-testid^="weight-milestone-row-"]')];

    expect(rows.map((r) => r.getAttribute('data-testid'))).toEqual([
      'weight-milestone-row-a',
      'weight-milestone-row-b',
    ]);
    expect(rows[0].textContent).toMatch(/^Trend 168\.0[A-Z][a-z]{2} \d{1,2} – /);
    expect(wide.querySelector('[data-testid="weight-milestone-list"]')).toBeNull();
  });

  it('puts the two smaller figures on one row under the trend', () => {
    const phone = render(page({ readings, milestones }), true);
    const row = phone.querySelector('[data-testid="weight-hero-row"]');

    expect(row?.querySelector('[data-testid="weight-to-next"]')).not.toBeNull();
    expect(row?.querySelector('[data-testid="weight-rate"]')?.textContent).toBe(
      '-1.4lb/wk, 4 weeks',
    );
  });
});

describe('the latest waist and body-fat reading', () => {
  it('carries its date, and is muted once it is older than 60 days', () => {
    const readings = [
      ...daily(30, 0, () => 172),
      reading(400, 176, { waistIn: 39.0 }),
      reading(10, 172, { waistIn: 38.2 }),
      reading(500, 177, { bodyFatPct: 26.0, bodyFatSource: 'dexa' }),
      reading(90, 174, { bodyFatPct: 25.1, bodyFatSource: 'dexa' }),
    ];

    const view = render(page({ readings }));
    const waist = view.querySelector('[data-testid="weight-waist-card-latest"]');
    const fat = view.querySelector('[data-testid="weight-body-fat-card-latest"]');

    expect(waist?.textContent).toBe('38.2 inMar 20');
    expect(fat?.textContent).toBe('25.1%Dec 30, 2025');
    const colour = (el: Element | null | undefined) =>
      el?.firstElementChild?.getAttribute('class') ?? '';
    expect(colour(fat)).not.toBe(colour(waist));
  });

  it('puts the year on every axis date once the series reaches outside this year', () => {
    const readings = [
      ...daily(30, 0, () => 172),
      reading(800, 178, { waistIn: 40.0 }),
      reading(5, 172, { waistIn: 38.0 }),
    ];

    const axis = render(page({ readings })).querySelector('[data-testid="weight-waist-chart"]');

    expect(axis?.textContent).toContain(', 2024');
    expect(axis?.textContent).toContain('Mar 25, 2026');
  });
});

describe('an empty small card', () => {
  for (const narrow of [false, true]) {
    it(`is one short row and draws no chart (${narrow ? 'phone' : 'wall'})`, () => {
      const view = render(page({ readings: daily(30, 0, () => 172) }), narrow);

      for (const id of ['weight-waist-card', 'weight-body-fat-card']) {
        const card = view.querySelector<HTMLElement>(`[data-testid="${id}"]`);
        expect(card?.querySelector('svg')).toBeNull();
        expect(card?.style.flexDirection).toBe('row');
        expect(card?.style.alignSelf).toBe('flex-start');
      }
    });
  }
});

describe('the page on an empty store', () => {
  it('mounts from an empty API answer with compact empty states and no empty chart', async () => {
    vi.stubGlobal('fetch', async () => Response.json(page({})));
    const { WeightPage } = await import('../spa/weight/WeightPage.js');
    const container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(createElement(WeightPage));
    });

    await vi.waitFor(() => expect(container.textContent).toContain('No weigh-ins yet'));
    expect(container.textContent).toContain('No waist readings');
    expect(container.textContent).toContain('No body-fat readings');
    expect(container.querySelector('svg')).toBeNull();
  });
});
