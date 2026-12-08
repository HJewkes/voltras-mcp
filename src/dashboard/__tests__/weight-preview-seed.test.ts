// What `npm run dashboard:preview -- weight --state <name>` shows (VW-1010). The seed
// writes readings, a phase and milestones only, so each state is run into a real store and
// read back through the page's own read model.

import { describe, expect, it } from 'vitest';

import {
  seedWeightPreview,
  weightPreviewState,
  type WeightPreviewState,
} from '../../docs/weight-preview-seed.js';
import { readWeightOverview, type WeightOverview } from '../read-models/weight-overview.js';
import { openTestStore } from '../../store/__tests__/open-test-store.js';

async function seeded(state: WeightPreviewState): Promise<WeightOverview> {
  const store = openTestStore();
  try {
    const now = new Date();
    await seedWeightPreview(store, state, now);
    return await readWeightOverview(store, now);
  } finally {
    store.close();
  }
}

describe('weight preview seed', () => {
  it('normal: a trend, both rates, a phase, and milestones both reached and not', async () => {
    const view = await seeded('normal');

    expect(view.trend).not.toBeNull();
    expect(view.rates.map((rate) => rate.change.kind)).toEqual(['change', 'change']);
    expect(view.phase).toMatchObject({ phase: 'fat-loss', weeksIn: 3 });
    expect(view.milestones).toHaveLength(4);
    const reached = view.milestones.map((m) => m.state.reachedOn !== null);
    expect(reached).toContain(true);
    expect(reached).toContain(false);
  });

  it('normal: a 4-week projection, a broken trend line, waist and body fat', async () => {
    const view = await seeded('normal');

    expect(view.chart.projection?.points).toHaveLength(29);
    expect(view.chart.trendSegments.length).toBe(2);
    expect(view.waist.length).toBeGreaterThan(6);
    expect(new Set(view.bodyFat.flat().map((p) => p.source))).toEqual(
      new Set(['consumer_bia', 'dexa']),
    );
  });

  it('gap: today’s reading and no trend or rate', async () => {
    const view = await seeded('gap');

    expect(view.trend).toBeNull();
    expect(view.lastReading?.on).toBe(view.today);
    expect(view.rates.every((rate) => rate.change.kind === 'not_enough_weigh_ins')).toBe(true);
    expect(view.chart.projection).toBeNull();
  });

  it('settling: a trend, both rates held, no projection, and the window marked', async () => {
    const view = await seeded('settling');

    expect(view.trend).not.toBeNull();
    expect(view.rates.map((rate) => rate.change.kind)).toEqual(['held', 'held']);
    expect(view.chart.projection).toBeNull();
    expect(view.chart.settling).not.toBeNull();
  });

  it('new-phase: a rising trend, a phase from yesterday, sparse weigh-ins, no dates', async () => {
    const view = await seeded('new-phase');

    expect(view.phase).toMatchObject({ phase: 'fat-loss', weeksIn: 0 });
    expect(view.weighInsLast28Days).toBeGreaterThanOrEqual(13);
    expect(view.weighInsLast28Days).toBeLessThanOrEqual(18);
    const rate = view.rates[0].change;
    expect(rate.kind === 'change' && rate.lbsPerWeek > 0).toBe(true);
    const values = view.milestones.map((m) => m.valueLbs);
    expect(new Set(values).size).toBe(values.length - 1);
    for (const v of values) {
      expect(v / view.trend!.lbs).toBeGreaterThanOrEqual(0.85);
      expect(v / view.trend!.lbs).toBeLessThanOrEqual(0.9);
    }
    expect(view.milestones.every((m) => m.projected === null)).toBe(true);
    expect(view).toMatchObject({ waist: [], bodyFat: [] });
  });

  it('clinic: grey runs apart from the home series, one hollow, and the same rates', async () => {
    const view = await seeded('clinic');
    const normal = await seeded('normal');

    expect(view.chart.clinic.length).toBe(3);
    expect(view.chart.clinic.flat().filter((p) => p.monthOnly)).toHaveLength(1);
    expect(view.chart.readings).toEqual(normal.chart.readings);
    expect(view.rates).toEqual(normal.rates);
  });

  it('empty: nothing at all', async () => {
    const view = await seeded('empty');

    expect(view).toMatchObject({ trend: null, lastReading: null, phase: null, milestones: [] });
  });

  it('refuses an unknown state by name', () => {
    expect(() => weightPreviewState('busy')).toThrow(/unknown --state busy; known: normal/);
  });
});
