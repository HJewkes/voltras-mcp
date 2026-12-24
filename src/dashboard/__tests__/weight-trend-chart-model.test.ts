// The main `#/weight` chart as positions (VW-1010, VW-1090): ranges, labels that stay inside
// the box and clear of each other, the 4-week future, the daily-spread band and the hatched
// first weeks of a phase. Every number is invented.
//
// MUTATIONS (weight-trend-chart-model.test.mutations.json):
// - The old 84-day future fails "ends the future 28 days after today, with or without a
//   projection".
// - Marking the settling window from the last reading before the break fails "marks the 2
//   weeks from the first reading back after a break, and draws no projection".
// - Hatching through day 28 fails "hatches the first two weeks of a phase declared 3 days ago,
//   and none after 4 weeks".
// - A straight planned line fails "compounds the planned rate weekly from its start, to the end
//   of the future".
// - Leaving the planned line out of the value range fails "keeps the planned line inside the
//   plot when it runs below every reading".
// - Leaving the planned line out of the legend fails "says what the line is and the owner’s
//   rate, only when it is drawn".

import { describe, expect, it } from 'vitest';

import { addDays } from '../../plan/block-calendar.js';
import { buildWeightOverview } from '../read-models/weight-overview.js';
import type { BodyRow } from '../read-models/weight-series.js';
import type { StoredWeightMilestone } from '../../store/types.js';
import { labelWidth, spreadLabels } from '../spa/weight/chart-geometry.js';
import {
  buildWaist,
  buildWeeklyBars,
  SMALL_CHART_HEIGHT,
} from '../spa/weight/small-chart-model.js';
import { buildTrendChart, type PlacedText } from '../spa/weight/trend-chart-model.js';
import { chartLegend } from '../spa/weight/weight-model.js';

const TODAY = '2026-09-01';
const WOBBLE = [0.5, -0.4, 0.8, -0.6, 0.1, -0.3, 0.4];

function daily(from: number, to: number, lbsAt: (daysAgo: number) => number): BodyRow[] {
  const rows: BodyRow[] = [];
  for (let d = from; d >= to; d--) {
    rows.push({
      measuredAt: `${addDays(TODAY, -d)}T07:00:00.000Z`,
      bodyweightLbs: lbsAt(d) + WOBBLE[d % 7],
    });
  }
  return rows;
}

function milestone(id: string, kind: StoredWeightMilestone['kind'], valueLbs: number) {
  return {
    id,
    userId: 'local',
    kind,
    valueLbs,
    startsOn: addDays(TODAY, -30),
    declaredAt: `${addDays(TODAY, -30)}T12:00:00.000Z`,
    ...(kind === 'held_below' ? { windowDays: 28, minReadings: 16 } : {}),
  } satisfies StoredWeightMilestone;
}

/** A year of loss at 0.5 lb a week and four milestones close together. */
const data = buildWeightOverview({
  readings: daily(400, 0, (d) => 180 + (d / 7) * 0.5),
  milestones: [
    milestone('a', 'trend_at_or_below', 179),
    milestone('b', 'trend_at_or_below', 178.5),
    milestone('c', 'reading_below', 178),
    milestone('d', 'held_below', 181),
  ],
  phases: [],
  today: TODAY,
});

function labelsOf(model: ReturnType<typeof buildTrendChart>): PlacedText[] {
  return model.milestones
    .flatMap((m) => [m.label, m.crossing?.label ?? null])
    .filter((label): label is PlacedText => label !== null);
}

function horizontalExtent(label: PlacedText): [number, number] {
  const w = labelWidth(label.text);
  if (label.anchor === 'start') return [label.x, label.x + w];
  if (label.anchor === 'end') return [label.x - w, label.x];
  return [label.x - w / 2, label.x + w / 2];
}

/** `data` with a planned line from 200 lb twelve weeks ago at `pctPerWeek`. */
function withPlan(pctPerWeek: number): typeof data {
  const plannedRate = {
    startOn: addDays(TODAY, -84),
    startLbs: 200,
    pctPerWeek,
    from: 'phase' as const,
  };
  return { ...data, chart: { ...data.chart, plannedRate } };
}

function pathPoints(d: string): { x: number; y: number }[] {
  return [...d.matchAll(/[ML](-?[\d.]+) (-?[\d.]+)/g)].map((m) => ({ x: +m[1], y: +m[2] }));
}

/** The value at pixel `y`, read off two of the chart's own value ticks. */
function lbsAtY(ticks: { y: number; label: PlacedText }[], y: number): number {
  const [a, b] = ticks;
  const va = Number(a.label.text);
  const vb = Number(b.label.text);
  return va + ((y - a.y) * (vb - va)) / (b.y - a.y);
}

describe('the main chart', () => {
  for (const width of [330, 960, 1400]) {
    it(`keeps every label inside the box at ${String(width)} px`, () => {
      const model = buildTrendChart(data, 'lbs', '3M', { width, height: 360 });

      for (const label of [...labelsOf(model), model.today.label]) {
        const [left, right] = horizontalExtent(label);
        expect(left).toBeGreaterThanOrEqual(0);
        expect(right).toBeLessThanOrEqual(width);
        expect(label.y).toBeGreaterThanOrEqual(model.plot.top);
        expect(label.y).toBeLessThanOrEqual(model.plot.bottom);
      }
    });
  }

  it('shortens a long reached label rather than run it off a phone-width chart', () => {
    const reachedLastYear = {
      ...data,
      milestones: data.milestones.map((m) => ({
        ...m,
        state: { ...m.state, reachedOn: '2025-08-05' },
        projected: null,
      })),
    };

    const model = buildTrendChart(reachedLastYear, 'lbs', '3M', { width: 318, height: 320 });

    for (const m of model.milestones) {
      expect(m.label?.text).toMatch(/Reached Aug 5, 2025$/);
      expect(horizontalExtent(m.label!)[1]).toBeLessThanOrEqual(318);
    }
  });

  it('keeps milestone labels apart even when the lines are close', () => {
    const model = buildTrendChart(data, 'lbs', '3M', { width: 960, height: 360 });
    const ys = model.milestones.map((m) => m.label!.y).sort((a, b) => a - b);

    ys.slice(1).forEach((y, i) => expect(y - ys[i]).toBeGreaterThanOrEqual(17));
  });

  it('draws more of the history as the range grows', () => {
    const box = { width: 960, height: 360 };
    const dots = (range: '3M' | '1Y' | 'All') =>
      buildTrendChart(data, 'lbs', range, box).dots.length;

    expect(dots('3M')).toBeLessThan(dots('1Y'));
    expect(dots('1Y')).toBeLessThan(dots('All'));
  });

  it('names a year where it starts on a long range', () => {
    const model = buildTrendChart(data, 'lbs', 'All', { width: 960, height: 360 });

    expect(model.xTicks.map((t) => t.label)).toContain('2026');
  });

  it('draws the planned rate only when the read model has one', () => {
    const model = buildTrendChart(data, 'lbs', '3M', { width: 960, height: 360 });

    expect(model.planned).toBeNull();
    expect(buildTrendChart(withPlan(-1), 'lbs', '3M', { width: 960, height: 360 }).planned).toMatch(
      /^M/,
    );
  });

  it('compounds the planned rate weekly from its start, to the end of the future', () => {
    const model = buildTrendChart(withPlan(-1), 'lbs', '3M', { width: 960, height: 360 });

    const ends = pathPoints(model.planned ?? '').at(-1);
    const lbsAtEnd = lbsAtY(model.yTicks, ends?.y ?? NaN);

    // 12 weeks before today to 4 weeks after: 16 weeks at -1% a week.
    expect(lbsAtEnd).toBeCloseTo(200 * 0.99 ** 16, 1);
  });

  it('keeps the planned line inside the plot when it runs below every reading', () => {
    const model = buildTrendChart(withPlan(-2), 'lbs', '3M', { width: 960, height: 360 });

    const lowest = Math.max(...pathPoints(model.planned ?? '').map((p) => p.y));

    expect(lowest).toBeLessThanOrEqual(model.plot.bottom);
  });
});

describe('the legend for the planned line (VW-1103)', () => {
  it('says what the line is and the owner’s rate, only when it is drawn', () => {
    expect(chartLegend(withPlan(-0.5))[0]).toBe(
      'The thin solid line is planned: 0.5% a week down, from the trend when the phase began.',
    );
    expect(chartLegend(data).join(' ')).not.toMatch(/planned/);
  });
});

describe('the compact chart', () => {
  const compact = (width: number, source = data) =>
    buildTrendChart(source, 'lbs', '3M', { width, height: 300, compact: true });

  for (const width of [296, 318, 366]) {
    it(`keeps every label inside the box at ${String(width)} px`, () => {
      const model = compact(width);
      const labels = [...labelsOf(model), model.today.label, ...model.yTicks.map((t) => t.label)];

      for (const label of labels) {
        const [left, right] = horizontalExtent(label);
        expect(left).toBeGreaterThanOrEqual(0);
        expect(right).toBeLessThanOrEqual(width);
      }
    });
  }

  it('runs the plot edge to edge with the value ticks inside it', () => {
    const model = compact(318);

    expect(model.plot.left).toBe(0);
    for (const t of model.yTicks) expect(t.label.x).toBeGreaterThanOrEqual(model.plot.left);
  });

  it('marks a crossing in view without a label', () => {
    const dated = buildWeightOverview({
      readings: daily(400, 0, (d) => 180 + 0.2 * Math.min(70, d)),
      milestones: [milestone('near', 'trend_at_or_below', 179)],
      phases: [],
      today: TODAY,
    });
    expect(dated.milestones[0].projected).not.toBeNull();

    const [mark] = compact(318, dated).milestones;

    expect(mark.crossing).not.toBeNull();
    expect(mark.crossing?.label).toBeNull();
  });

  it('labels each value once, in the gutter at the right, when two milestones share it', () => {
    const shared = buildWeightOverview({
      readings: daily(120, 0, (d) => 180 + (d / 7) * 0.5),
      milestones: [
        milestone('a', 'trend_at_or_below', 170),
        milestone('b', 'reading_below', 170),
        milestone('c', 'trend_at_or_below', 168),
      ],
      phases: [],
      today: TODAY,
    });

    const model = compact(318, shared);
    const labels = model.milestones.map((m) => m.label);

    expect(labels.map((l) => l?.text ?? null)).toEqual(['170.0', null, '168.0']);
    for (const l of labels) if (l !== null) expect(l.x).toBeGreaterThan(model.plot.right);
    expect(Math.abs(labels[0]!.y - labels[2]!.y)).toBeGreaterThanOrEqual(17);
  });
});

describe('the future and the shapes around the trend (VW-1090)', () => {
  const box = { width: 960, height: 360 };
  /** Where today sits across the plot when 3 months of history and `futureDays` share it. */
  const todayShare = (model: ReturnType<typeof buildTrendChart>) =>
    (model.today.x - model.plot.left) / (model.plot.right - model.plot.left);

  it('ends the future 28 days after today, with or without a projection', () => {
    const short = buildWeightOverview({
      readings: daily(20, 0, () => 180),
      milestones: [],
      phases: [],
      today: TODAY,
    });
    expect(short.chart.projection).toBeNull();
    expect(data.chart.projection).not.toBeNull();

    for (const source of [data, short]) {
      for (const compact of [false, true]) {
        const model = buildTrendChart(source, 'lbs', '3M', { ...box, compact });
        expect(todayShare(model)).toBeCloseTo(91 / (91 + 28), 9);
      }
    }
  });

  it('draws one faint spread band per trend line', () => {
    const model = buildTrendChart(data, 'lbs', '3M', box);

    expect(data.chart.dailySpreadLbs).toBeGreaterThan(0);
    expect(model.dailySpread).toHaveLength(model.trendPaths.length);
  });

  it('hatches the first two weeks of a phase declared 3 days ago, and none after 4 weeks', () => {
    const phaseAt = (daysAgo: number) =>
      buildWeightOverview({
        readings: daily(400, 0, (d) => 180 + (d / 7) * 0.5),
        milestones: [],
        phases: [
          {
            id: 'p',
            userId: 'local',
            phase: 'fat-loss',
            startedAt: `${addDays(TODAY, -daysAgo)}T12:00:00.000Z`,
            declaredAt: `${addDays(TODAY, -daysAgo)}T12:00:00.000Z`,
          },
        ],
        today: TODAY,
      });

    const fresh = phaseAt(3);
    const model = buildTrendChart(fresh, 'lbs', '3M', box);

    expect(fresh.chart.waterWeeks).toEqual({
      fromOn: addDays(TODAY, -3),
      toOn: addDays(TODAY, 10),
    });
    expect(model.water?.label.text).toBe('includes water');
    expect(model.water!.width).toBeGreaterThan(0);
    expect(phaseAt(27).chart.waterWeeks).not.toBeNull();
    expect(phaseAt(28).chart.waterWeeks).toBeNull();
  });
});

describe('the settling window (VW-1099)', () => {
  it('marks the 2 weeks from the first reading back after a break, and draws no projection', () => {
    const back = buildWeightOverview({
      readings: [...daily(400, 10, (d) => 180 + (d / 7) * 0.5), ...daily(3, 0, () => 181)],
      milestones: [],
      phases: [],
      today: TODAY,
    });
    const model = buildTrendChart(back, 'lbs', '3M', { width: 960, height: 360 });
    const dayWidth = (model.plot.right - model.plot.left) / (91 + 28);

    expect(model.projection).toBeNull();
    expect(model.settling?.label.text).toBe('settling');
    expect(model.settling!.x).toBeCloseTo(model.today.x - 3 * dayWidth, 6);
    expect(model.settling!.width).toBeCloseTo(14 * dayWidth, 6);
    expect(model.settling!.label.y).toBeGreaterThan(model.today.label.y + 12);
  });
});

describe('spreading labels', () => {
  it('moves crowded labels apart and keeps them inside the bounds', () => {
    const placed = spreadLabels([100, 102, 104, 300], 15, 0, 310);

    expect(placed[1] - placed[0]).toBeGreaterThanOrEqual(15);
    expect(placed[2] - placed[1]).toBeGreaterThanOrEqual(15);
    expect(placed[3]).toBeLessThanOrEqual(310);
  });
});

describe('the weekly bars', () => {
  const weeks = data.weeklyChanges;

  it('labels every bar when there is room', () => {
    const bars = buildWeeklyBars(weeks, 'lbs', 420).bars;

    expect(bars.every((b) => b.bar?.label != null)).toBe(true);
  });

  it('labels every other bar, always the latest, on a narrow card', () => {
    const bars = buildWeeklyBars(weeks, 'lbs', 280).bars;

    expect(bars.at(-1)?.bar?.label).not.toBeNull();
    expect(bars.at(-2)?.bar?.label).toBeNull();
  });
});

describe('the phase start on the weekly bars', () => {
  const weeks = data.weeklyChanges;
  const width = 480;
  const slot = width / weeks.length;

  it('dims exactly the weeks that ended by the phase start, and marks it inside its week', () => {
    const phaseStartOn = addDays(TODAY, -24);

    const model = buildWeeklyBars(weeks, 'lbs', width, phaseStartOn);

    weeks.forEach((w, i) => expect(model.bars[i].beforePhase).toBe(w.endsOn <= phaseStartOn));
    const holding = weeks.findIndex((w) => w.endsOn > phaseStartOn);
    expect(model.phaseStart?.x).toBeGreaterThan(holding * slot);
    expect(model.phaseStart?.x).toBeLessThan((holding + 1) * slot);
  });

  it('marks nothing when the phase began before the first bar', () => {
    const model = buildWeeklyBars(weeks, 'lbs', width, addDays(TODAY, -200));

    expect(model.phaseStart).toBeNull();
    expect(model.bars.every((b) => !b.beforePhase)).toBe(true);
  });
});

describe('the waist chart model', () => {
  const readings = [40.2, 39.8, 39.1, 38.7, 38.5, 38.0].map((inches, i) => ({
    on: addDays(TODAY, -30 * (5 - i)),
    inches,
  }));

  it('labels the first and last reading and leaves headroom above the highest', () => {
    const model = buildWaist(readings, [], 320, TODAY);

    expect(model.valueLabels.map((l) => l.text)).toEqual(['40.2', '38.0']);
    for (const l of model.valueLabels) expect(l.y).toBeGreaterThan(12);
    expect(Math.min(...model.dots.map((d) => d.y))).toBeGreaterThan(26);
    expect(Math.max(...model.dots.map((d) => d.y))).toBeLessThan(SMALL_CHART_HEIGHT - 24);
  });
});
