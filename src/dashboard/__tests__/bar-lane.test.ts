// VW-1105: two units on one bar read as one lift on the wall: one lane, one count, one
// load, and an agreement chip in place of any left/right figure. Synthetic data only.
// MUTATION CONTROL: each rule here is pinned by a mutation in the sibling `.mutations.json`.

import { describe, expect, it } from 'vitest';

import {
  barChip,
  barChipText,
  barLoad,
  deriveBarLane,
  mergeBarVelocities,
  sharedBarUnits,
  type BarUnits,
} from '../spa/bar-lane.js';
import type { SnapshotBarRig } from '../spa/adapter.js';
import { selectLiveVariant } from '../spa/live-page/stage-variant.js';
import { repsAt, snapshotOf, unit } from '../spa/live-page/__tests__/bar-snapshot-fixture.js';

const SPEEDS = [0.6, 0.58, 0.56, 0.54];

function barOf(left = repsAt(SPEEDS), right = repsAt(SPEEDS)): BarUnits {
  const units = sharedBarUnits(snapshotOf([unit('left', left), unit('right', right)]));
  if (units === null) throw new Error('expected a shared bar');
  return units;
}

describe('which pairs are a shared bar', () => {
  it('reads a rigid pair with both unit slots as one bar on the single stage', () => {
    const snapshot = snapshotOf([unit('left', []), unit('right', [])]);

    expect(sharedBarUnits(snapshot)).not.toBeNull();
    expect(selectLiveVariant(snapshot, null)).toBe('live');
  });

  it('leaves an independent pair on the two-sided stage, as before', () => {
    const snapshot = snapshotOf([unit('left', []), unit('right', [])], 'independent');

    expect(sharedBarUnits(snapshot)).toBeNull();
    expect(selectLiveVariant(snapshot, null)).toBe('live-dual');
  });

  it('leaves a single unit alone even on a bar lift', () => {
    expect(sharedBarUnits(snapshotOf([unit('primary', [])]))).toBeNull();
  });

  it('keeps a bar a bar when one unit drops, so its silence still shows', () => {
    const silent = unit('right', [], { connected: false, weightLbs: 40 });

    expect(sharedBarUnits(snapshotOf([unit('left', []), silent]))).not.toBeNull();
  });
});

describe('the one lane', () => {
  it('plots each rep at the mean of the two units', () => {
    const lane = mergeBarVelocities(barOf(repsAt([0.6, 0.5]), repsAt([0.5, 0.4])));

    expect(lane.map((v) => Number(v.toFixed(3)))).toEqual([0.55, 0.45]);
  });

  it('waits for the second unit before plotting a rep only one has reported', () => {
    const lane = mergeBarVelocities(barOf(repsAt([0.6, 0.58, 0.56]), repsAt([0.6, 0.58])));

    expect(lane).toHaveLength(2);
  });

  it('plots a rep one unit missed once the other unit is a full rep past it', () => {
    const lane = mergeBarVelocities(barOf(repsAt([0.6, 0.58, 0.56, 0.54]), repsAt([0.6, 0.58])));

    expect(lane).toHaveLength(3);
    expect(lane[2]).toBeCloseTo(0.56);
  });

  it('stops waiting for a unit that is not reporting', () => {
    const units = sharedBarUnits(
      snapshotOf([
        unit('left', repsAt([0.6, 0.58, 0.56])),
        unit('right', repsAt([0.6, 0.58]), { connected: false }),
      ]),
    )!;

    expect(mergeBarVelocities(units)).toHaveLength(3);
  });

  it('gives the bar one count and one loss from the merged lane', () => {
    const snapshot = snapshotOf([
      unit('left', repsAt([0.6, 0.5])),
      unit('right', repsAt([0.6, 0.5, 0.4, 0.3])),
    ]);

    const lane = deriveBarLane(snapshot);

    expect(lane?.repCount).toBe(3);
    expect(lane?.velocityLossPct).toBeCloseTo(((0.6 - 0.4) / 0.6) * 100);
  });
});

describe('the units agree chip', () => {
  it('agrees when the units sit within the speed and travel limits', () => {
    const chip = barChip(barOf(repsAt([0.6, 0.6, 0.6]), repsAt([0.55, 0.55, 0.55])));

    expect(barChipText(chip)).toBe('Units agree');
  });

  it('turns amber on a 0.10 m/s gap over three reps', () => {
    const chip = barChip(barOf(repsAt([0.6, 0.6, 0.6]), repsAt([0.5, 0.5, 0.5])));

    expect(chip.state).toBe('disagree');
    expect(barChipText(chip)).toBe('Units disagree: check the rig');
  });

  it('stays calm on the same gap over only two reps', () => {
    const chip = barChip(barOf(repsAt([0.6, 0.6, 0.6]), repsAt([0.5, 0.5, 0.6])));

    expect(chip.state).toBe('agree');
  });

  it('turns amber when the cable travel differs by more than 4 cm over three reps', () => {
    const chip = barChip(barOf(repsAt([0.6, 0.6, 0.6], 0.5), repsAt([0.6, 0.6, 0.6], 0.45)));

    expect(chip.state).toBe('disagree');
  });

  it('never words a gap as a side of the lifter', () => {
    const texts = [
      barChip(barOf(repsAt([0.6, 0.6, 0.6]), repsAt([0.4, 0.4, 0.4]))),
      barChip(barOf()),
    ].map(barChipText);

    for (const text of texts) expect(text).not.toMatch(/stronger|weaker|leading|imbalance|L\/R/i);
  });
});

describe('the bar load, worst case first', () => {
  it('shows the cables total with the sum and the missing bar weight in small text', () => {
    const load = barLoad(barOf(), 'lbs');

    expect(load.total).toEqual({ value: 80, unit: 'lbs' });
    expect(load.caption).toBe('40 + 40 lbs · cables only, bar weight not measured');
  });

  it('treats the bar as loaded when one unit is not reporting, and gives no total', () => {
    const units = sharedBarUnits(
      snapshotOf([unit('left', []), unit('right', [], { connected: false, weightLbs: 40 })]),
    )!;

    const load = barLoad(units, 'lbs');

    expect(load.total).toBeNull();
    expect(load.caption).toBe('40 + ? lbs · right unit not reporting: treat the bar as loaded');
    expect(barChipText(barChip(units))).toBe(
      'Right unit is not reporting: treat the bar as loaded',
    );
  });

  it('treats a stale unit as not reporting', () => {
    const units = sharedBarUnits(
      snapshotOf([
        unit('left', [], { connected: true, weightLbs: 40, isStale: true }),
        unit('right', []),
      ]),
    )!;

    expect(barLoad(units, 'lbs').caption).toContain('left unit not reporting');
    expect(barChip(units).state).toBe('silent');
  });

  it('never reads an unknown setting on a reporting unit as an empty cable', () => {
    const units = sharedBarUnits(
      snapshotOf([unit('left', []), unit('right', [], { connected: true })]),
    )!;

    const load = barLoad(units, 'lbs');

    expect(load.total).toBeNull();
    expect(load.caption).toContain('treat the bar as loaded');
  });

  it('puts a silent unit ahead of a speed gap on the chip', () => {
    const units = sharedBarUnits(
      snapshotOf([
        unit('left', repsAt([0.6, 0.6, 0.6])),
        unit('right', repsAt([0.4, 0.4, 0.4]), { connected: false }),
      ]),
    )!;

    expect(barChip(units).state).toBe('silent');
  });
});

describe('the load on the bar (VW-1112)', () => {
  const WEIGHED: SnapshotBarRig = {
    id: 'synthetic-rig',
    movingMassLbs: 14,
    uncertaintyLbs: 2,
    method: 'bar_lift_test',
  };

  it('makes the estimate on a weighed bar the big number, with the cables and bar small', () => {
    const load = barLoad(barOf(), 'lbs', WEIGHED);

    expect(load.total).toEqual({ value: '≈ 94', unit: 'lbs' });
    expect(load.caption).toBe('on the bar · 40 + 40 lbs cables + 14 bar');
  });

  it('gives the range when the weigh-in is less sure than 2 lb', () => {
    const load = barLoad(barOf(), 'lbs', { ...WEIGHED, uncertaintyLbs: 3 });

    expect(load.caption).toBe('on the bar, ≈ 91-97 · 40 + 40 lbs cables + 14 bar');
  });

  it("marks a stated weight, and a maker's figure, as not measured", () => {
    const stated = barLoad(barOf(), 'lbs', { id: 'r', movingMassLbs: 14, method: 'stated' });
    const maker = barLoad(barOf(), 'lbs', { id: 'r', movingMassLbs: 14, method: 'maker' });

    expect(stated.caption).toBe('on the bar (stated) · 40 + 40 lbs cables + 14 bar');
    expect(maker.caption).toBe("on the bar (maker's figure) · 40 + 40 lbs cables + 14 bar");
  });

  it('shows a counterweighted carriage as taking weight off', () => {
    const load = barLoad(barOf(), 'lbs', { id: 'r', movingMassLbs: -3, method: 'stated' });

    expect(load.total).toEqual({ value: '≈ 77', unit: 'lbs' });
    expect(load.caption).toBe('on the bar (stated) · 40 + 40 lbs cables − 3 bar');
  });

  it('never gives a bar number for a rig nobody weighed', () => {
    const load = barLoad(barOf(), 'lbs', { id: 'synthetic-rig' });

    expect(load.total).toEqual({ value: 80, unit: 'lbs' });
    expect(load.caption).toBe('40 + 40 lbs · cables only, bar weight not measured');
  });

  it('gives no total on a weighed bar while a unit is not reporting', () => {
    const units = sharedBarUnits(
      snapshotOf([unit('left', []), unit('right', [], { connected: false, weightLbs: 40 })]),
    )!;

    const load = barLoad(units, 'lbs', WEIGHED);

    expect(load.total).toBeNull();
    expect(load.caption).not.toMatch(/≈|on the bar/);
  });

  it('converts the estimate to the display unit', () => {
    const load = barLoad(barOf(), 'kg', WEIGHED);

    expect(load.total?.value).toMatch(/^≈ \d/);
    expect(load.caption).toMatch(/^on the bar · .* kg cables \+ .* bar$/);
  });
});
