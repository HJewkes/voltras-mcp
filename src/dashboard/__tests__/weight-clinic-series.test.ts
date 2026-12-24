// @vitest-environment happy-dom
//
// Readings that never count on the `#/weight` page (VW-1101): a clinic scale's, drawn as their
// own grey line, and readings whose date is known only to its month, drawn hollow. Every
// person, weight and date here is invented.
//
// MUTATIONS (weight-clinic-series.test.mutations.json) are listed there with the tests that
// kill each.

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { addDays } from '../../plan/block-calendar.js';
import {
  buildWeightOverview,
  type WeightOverview,
  type WeightOverviewInput,
} from '../read-models/weight-overview.js';
import type { BodyRow } from '../read-models/weight-series.js';
import type { StoredWeightMilestone } from '../../store/types.js';
import { buildTrendChart } from '../spa/weight/trend-chart-model.js';
import { CLINIC_LEGEND, MONTH_ONLY_LEGEND } from '../spa/weight/weight-model.js';
import { labChangeRows } from '../spa/weight/lab-change-text.js';
import { WeightView } from '../spa/weight/WeightView.js';

// Node 25 ships its own global `localStorage`, unusable without a file flag, and it shadows
// the DOM one; the store reads it at import, so this runs before any import.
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

const TODAY = '2026-05-20';
const WOBBLE = [0.5, -0.4, 0.8, -0.6, 0.1, -0.3, 0.4];

function reading(daysAgo: number, lbs: number, extra: Partial<BodyRow> = {}): BodyRow {
  return { measuredAt: `${addDays(TODAY, -daysAgo)}T07:00:00.000Z`, bodyweightLbs: lbs, ...extra };
}

/** A home reading every day from `from` to `to` days ago, losing 0.1 lb a day toward 196. */
function home(from: number, to: number): BodyRow[] {
  const rows: BodyRow[] = [];
  for (let d = from; d >= to; d--) rows.push(reading(d, 196 + d * 0.1 + WOBBLE[d % 7]));
  return rows;
}

function clinic(daysAgo: number, lbs: number, extra: Partial<BodyRow> = {}): BodyRow {
  return reading(daysAgo, lbs, { source: 'clinic_scale', ...extra });
}

function page(input: Partial<WeightOverviewInput>): WeightOverview {
  return buildWeightOverview({ readings: [], milestones: [], phases: [], today: TODAY, ...input });
}

function milestone(fields: Partial<StoredWeightMilestone>): StoredWeightMilestone {
  return {
    id: 'm1',
    userId: 'local',
    kind: 'reading_below',
    valueLbs: 190,
    startsOn: addDays(TODAY, -120),
    declaredAt: `${addDays(TODAY, -120)}T12:00:00.000Z`,
    ...fields,
  };
}

function render(data: WeightOverview): HTMLElement {
  const div = document.createElement('div');
  div.innerHTML = renderToStaticMarkup(
    createElement(WeightView, { data, unit: 'lbs', narrow: false }),
  );
  return div;
}

/** Clinic readings a week apart through the home stretch, reading well under the home scale. */
const clinicWeekly = [56, 49, 42, 35, 28, 21, 14, 7].map((d) => clinic(d, 186 + d * 0.1));

describe('a clinic scale on the weight page (VW-1101)', () => {
  it('is never joined to, averaged with or counted beside a home reading', () => {
    const withClinic = page({ readings: [...home(90, 0), ...clinicWeekly] });
    const without = page({ readings: home(90, 0) });

    expect(withClinic.chart.readings).toEqual(without.chart.readings);
    expect(withClinic.chart.trendSegments).toEqual(without.chart.trendSegments);
    expect(withClinic.chart.clinic.flat().map((p) => p.lbs)).toEqual(
      clinicWeekly.map((row) => row.bodyweightLbs),
    );
  });

  it('never joins the line through weekly home weigh-ins', () => {
    const weeklyHome = [70, 63, 56, 49, 42].map((d) => reading(d, 200 - d * 0.05));
    const between = [66, 59, 52, 45].map((d) => clinic(d, 204));

    const withClinic = page({ readings: [...weeklyHome, ...between] });
    const without = page({ readings: weeklyHome });

    expect(without.chart.weeklyLine).not.toEqual([]);
    expect(withClinic.chart.weeklyLine).toEqual(without.chart.weeklyLine);
  });

  it('feeds no trend, rate, projection or milestone', () => {
    const milestones = [milestone({})];
    const withClinic = page({ readings: [...home(90, 0), ...clinicWeekly], milestones });
    const without = page({ readings: home(90, 0), milestones });

    expect(withClinic.trend).toEqual(without.trend);
    expect(withClinic.rates).toEqual(without.rates);
    expect(withClinic.chart.projection).toEqual(without.chart.projection);
    expect(withClinic.milestones).toEqual(without.milestones);
    expect(withClinic.milestones[0].state.reachedOn).toBeNull();
    expect(withClinic.lastReading).toEqual(without.lastReading);
  });

  it('joins clinic readings at most 16 days apart and breaks the line past that', () => {
    const { chart } = page({
      readings: [clinic(60, 201), clinic(44, 200), clinic(27, 199), clinic(20, 198)],
    });

    expect(chart.clinic.map((run) => run.map((p) => p.lbs))).toEqual([
      [201, 200],
      [199, 198],
    ]);
  });

  it('draws a month-only clinic reading alone and hollow', () => {
    const { chart } = page({
      readings: [clinic(30, 200), clinic(23, 199.5, { datePrecision: 'month' }), clinic(16, 199)],
    });

    expect(chart.clinic.map((run) => run.map((p) => p.monthOnly))).toEqual([
      [false],
      [true],
      [false],
    ]);
  });

  it('draws the clinic line grey and apart from the trend, with rings at each reading', () => {
    const data = page({ readings: [...home(60, 0), ...clinicWeekly] });

    const model = buildTrendChart(data, 'lbs', '3M', { width: 800, height: 400 });

    expect(model.clinic.paths).toHaveLength(1);
    expect(model.clinic.points).toHaveLength(clinicWeekly.length);
    expect(model.trendPaths.some((d) => model.clinic.paths.includes(d))).toBe(false);
  });

  it('starts the All range at a clinic reading older than every home reading', () => {
    const data = page({ readings: [clinic(400, 205), ...home(60, 0)] });

    const model = buildTrendChart(data, 'lbs', 'All', { width: 800, height: 400 });

    expect(model.clinic.points).toHaveLength(1);
    expect(model.clinic.points[0].x).toBeCloseTo(model.plot.left, 0);
  });
});

describe('a home reading with a month-only date (VW-1101)', () => {
  it('is drawn hollow and never counted', () => {
    const monthOnly = reading(70, 203, { source: 'personal_log', datePrecision: 'month' });
    const withIt = page({ readings: [...home(60, 0), monthOnly] });
    const without = page({ readings: home(60, 0) });

    expect(withIt.chart.monthOnly).toEqual([{ on: addDays(TODAY, -70), lbs: 203 }]);
    expect(withIt.chart.readings).toEqual(without.chart.readings);
    expect(withIt.rates).toEqual(without.rates);
  });
});

describe('the legend for readings that never count (VW-1101)', () => {
  it('says the grey line is a different scale, and what a hollow point means', () => {
    const view = render(
      page({
        readings: [...home(60, 0), clinic(20, 191), clinic(10, 190, { datePrecision: 'month' })],
      }),
    );
    const legend = view.querySelector('[data-testid="weight-chart-legend"]')?.textContent ?? '';

    expect(legend).toContain(CLINIC_LEGEND);
    expect(legend).toContain(MONTH_ONLY_LEGEND);
    expect(view.querySelectorAll('[data-testid="weight-chart-clinic-point"]')).toHaveLength(1);
    expect(view.querySelectorAll('[data-testid="weight-chart-month-only"]')).toHaveLength(1);
  });

  it('claims nothing for a clinic reading outside the range shown', () => {
    const view = render(page({ readings: [clinic(300, 205), ...home(60, 0)] }));
    const legend = view.querySelector('[data-testid="weight-chart-legend"]')?.textContent ?? '';

    expect(legend).not.toContain(CLINIC_LEGEND);
    expect(view.querySelector('[data-testid="weight-chart-clinic-point"]')).toBeNull();
  });
});

describe('a body-scan test with a month-only date (VW-1101)', () => {
  const scan = (daysAgo: number, lbs: number, pct: number, extra: Partial<BodyRow> = {}) =>
    reading(daysAgo, lbs, { source: 'lab', bodyFatPct: pct, bodyFatSource: 'bodpod', ...extra });

  it('carries its precision to the test, and the card says what a hollow test means', () => {
    const data = page({
      readings: [...home(60, 0), scan(200, 207, 29), scan(40, 199, 27, { datePrecision: 'month' })],
    });
    const lab = render(data).querySelector('[data-testid="weight-lab-card"]')?.textContent ?? '';

    expect(data.lab.tests.map((t) => t.datePrecision)).toEqual(['day', 'month']);
    expect(lab).toContain(MONTH_ONLY_LEGEND);
  });

  it('says nothing of hollow tests when every date is a whole day', () => {
    const data = page({ readings: [...home(60, 0), scan(200, 207, 29), scan(40, 199, 27)] });
    const lab = render(data).querySelector('[data-testid="weight-lab-card"]')?.textContent ?? '';

    expect(lab).not.toContain(MONTH_ONLY_LEGEND);
  });
});

describe('a month-only body-scan date in words (VW-1101)', () => {
  const scan = (daysAgo: number, lbs: number, pct: number, extra: Partial<BodyRow> = {}) =>
    reading(daysAgo, lbs, { source: 'lab', bodyFatPct: pct, bodyFatSource: 'bodpod', ...extra });
  /** The newest test is the month-only one, 40 days back: in April 2026. */
  const tests = [
    scan(300, 209, 30),
    scan(200, 207, 29),
    scan(40, 199, 27, { datePrecision: 'month' }),
  ];

  it('prints the month and year, never a day, in the card headline', () => {
    const card = render(page({ readings: [...home(60, 0), ...tests] })).querySelector(
      '[data-testid="weight-lab-card-latest"]',
    );

    expect(card?.textContent).toContain('Apr 2026');
    expect(card?.textContent).not.toMatch(/Apr \d{1,2}\b(?!\d)/);
  });

  it('prints the month and year in the change table, and the exact days as days', () => {
    const data = page({ readings: [...home(60, 0), ...tests] });

    const rows = labChangeRows(data.lab.changes, 'lbs', TODAY);

    expect(rows.map((r) => [r.from, r.to])).toEqual([
      ['Jul 24, 2025', 'Nov 1'],
      ['Nov 1', 'Apr 2026'],
    ]);
  });
});
