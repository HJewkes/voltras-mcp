// The `#/weight` body-scan chart's layout (VW-1100). Every lifter here is invented.
//
// MUTATIONS (lab-chart-model.test.mutations.json):
// - Giving each mass row its own scale fails "puts far-apart fat and lean on two rows at one
//   scale, so equal changes look equal".
// - Dropping the fit check fails "leaves the changes to a table when two tests are too close
//   to print between".
// - Settling for one grid line fails "gives every band a unit and at least three labelled grid
//   lines".

import { describe, expect, it } from 'vitest';

import { addDays } from '../../plan/block-calendar.js';
import { buildWeightOverview } from '../read-models/weight-overview.js';
import type { BodyRow } from '../read-models/weight-series.js';
import { buildLabChart, type LabChartModel } from '../spa/weight/lab-chart-model.js';
import type { MassRow } from '../spa/weight/lab-mass-band.js';

const TODAY = '2026-06-15';

function reading(daysAgo: number, lbs: number, extra: Partial<BodyRow> = {}): BodyRow {
  return { measuredAt: `${addDays(TODAY, -daysAgo)}T07:00:00.000Z`, bodyweightLbs: lbs, ...extra };
}

function scan(daysAgo: number, lbs: number, pct: number): BodyRow {
  return reading(daysAgo, lbs, {
    bodyFatPct: pct,
    bodyFatSource: 'bodpod',
    measurementProtocol: 'lab A',
  });
}

/** Weighed every day from `from` days ago, losing a little each day. */
function daily(from: number): BodyRow[] {
  const rows: BodyRow[] = [];
  for (let d = from; d >= 0; d--) rows.push(reading(d, 300 - (from - d) * 0.08));
  return rows;
}

function chart(rows: BodyRow[], width: number): LabChartModel {
  const data = buildWeightOverview({ readings: rows, milestones: [], phases: [], today: TODAY });
  return buildLabChart(data, 'lbs', width)!;
}

/** Pixels per pound on a row, read off its grid. */
function pxPerLb(row: MassRow): number {
  const [a, b] = row.grid;
  return Math.abs(a.y - b.y) / Math.abs(Number(a.label.text) - Number(b.label.text));
}

const longLoss = [
  ...daily(500),
  scan(480, 298, 40),
  scan(330, 286, 35),
  scan(180, 274, 30),
  scan(30, 262, 25),
  reading(400, 292, { waistIn: 50 }),
  reading(393, 291, { waistIn: 49.6 }),
];

describe('the bands', () => {
  for (const width of [1200, 330]) {
    it(`gives every band a unit and at least three labelled grid lines (${String(width)} px)`, () => {
      const model = chart(longLoss, width);
      const bands = [model.weightBand, ...model.massBand.rows, model.waistBand!];

      expect(model.weightBand.title.text).toBe('Weight (lb)');
      expect(model.massBand.title.text).toBe('Fat and lean mass (lb)');
      expect(model.waistBand?.title.text).toBe('Waist (in)');
      for (const band of bands) expect(band.grid.length).toBeGreaterThanOrEqual(3);
    });
  }

  it('gives the masses the most height', () => {
    const model = chart(longLoss, 1200);
    const height = (b: { top: number; bottom: number }) => b.bottom - b.top;

    expect(height(model.massBand)).toBeGreaterThan(height(model.weightBand) * 2);
  });
});

describe('fat and lean', () => {
  it('puts far-apart fat and lean on two rows at one scale, so equal changes look equal', () => {
    const model = chart(longLoss, 1200);
    const [lean, fat] = model.massBand.rows;

    expect(model.massBand.rows).toHaveLength(2);
    expect(lean.bottom).toBeLessThan(fat.top);
    expect(pxPerLb(lean)).toBeCloseTo(pxPerLb(fat), 5);
    expect(lean.bottom - lean.top).toBeCloseTo(fat.bottom - fat.top, 5);
  });

  it('keeps fat and lean on one row when they sit close together', () => {
    const rows = [...daily(200), scan(180, 290, 49), scan(30, 280, 47)];

    expect(chart(rows, 1200).massBand.rows).toHaveLength(1);
  });

  it('draws the repeat bar inside the accuracy bar', () => {
    const { lean } = chart(longLoss, 1200).massBand.tests[0];

    expect(lean.repeat.top).toBeGreaterThan(lean.accuracy.top);
    expect(lean.repeat.bottom).toBeLessThan(lean.accuracy.bottom);
  });
});

describe('the changes between tests', () => {
  it('prints each between its two tests on a wide chart', () => {
    const model = chart(longLoss, 1200);
    const xs = model.massBand.tests.map((t) => t.x);

    expect(model.massBand.changes).toHaveLength(3);
    model.massBand.changes!.forEach((c, i) => {
      expect(c.lines[0].x).toBeCloseTo((xs[i] + xs[i + 1]) / 2);
      expect(c.lines.map((l) => l.text)[0]).toMatch(/^weight -/);
    });
  });

  it('leaves the changes to a table when two tests are too close to print between', () => {
    const rows = [...daily(500), scan(480, 298, 40), scan(470, 297, 39.5), scan(30, 262, 25)];

    expect(chart(rows, 1200).massBand.changes).toBeNull();
  });

  it('leaves the changes to a table on a phone', () => {
    expect(chart(longLoss, 330).massBand.changes).toBeNull();
  });
});
