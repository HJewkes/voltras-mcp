// VW-1105: the whole wall, rendered from one synthetic snapshot, for a bar two units share.
// One lane, one count, the cables' total, an agreement chip, and no left/right text. An
// independent pair keeps the two-sided stage. A silent unit is always treated as loaded.
// MUTATION CONTROL: see the sibling `.mutations.json`.

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import {
  initialAccumulatorState,
  reduceSnapshot,
  type Snapshot,
  type SnapshotBarRig,
  type SnapshotCompletedSet,
} from '../spa/adapter.js';
import type { LiveModel as StoreLiveModel } from '../spa/live-stream.js';
import { LivePage } from '../spa/live-page/LivePage.js';
import { deriveLivePageProps } from '../spa/panels/LivePagePanel.js';
import type { LiveViewSources } from '../spa/panels/live-view.js';
import { repsAt, snapshotOf, unit } from '../spa/live-page/__tests__/bar-snapshot-fixture.js';

const LIVE: StoreLiveModel = {
  connected: true,
  phase: 'con',
  phaseElapsedMs: 0,
  velocity: 0.5,
  position: 0,
  force: 0,
  repInProgress: 5,
  lastRep: null,
  peakForce: 0,
};

/** Left unit a steady 0.10 m/s faster than the right: an L/R gap on two handles. */
const LEFT = repsAt([0.7, 0.68, 0.66, 0.64]);
const RIGHT = repsAt([0.6, 0.58, 0.56, 0.54]);

function sources(snapshot: Snapshot, live: StoreLiveModel | null = LIVE): LiveViewSources {
  return {
    snapshot,
    accumulator: reduceSnapshot(initialAccumulatorState(), snapshot, 0),
    live,
    prescription: { sets: 3, repsLow: 8 },
  };
}

function wall(snapshot: Snapshot, variantOverride: 'live-dual' | null = null) {
  const props = deriveLivePageProps(sources(snapshot), variantOverride)!;
  const text = renderToStaticMarkup(createElement(LivePage, props)).replace(/<[^>]*>/g, ' ');
  return { props, text };
}

const LEFT_RIGHT_WORDING = /L\/R|leading|stronger|imbalance/i;

describe('the wall on a bar two units share (VW-1105)', () => {
  it('draws one lane with one count, the chip and no left/right text', () => {
    const { props, text } = wall(snapshotOf([unit('left', LEFT), unit('right', RIGHT)]));

    expect(props.variant).toBe('live');
    expect(props.model.live?.repVelocities).toHaveLength(4);
    expect(props.model.live?.repVelocities[0]).toBeCloseTo(0.65);
    expect(props.model.live?.repCount).toBe(4);
    expect(text).toContain('Units disagree: check the rig');
    expect(text).toContain('40 + 40 lbs · cables only, bar weight not measured');
    expect(text).not.toMatch(LEFT_RIGHT_WORDING);
  });

  it("keeps the set's exertion verdict beside the units chip", () => {
    const { text } = wall(snapshotOf([unit('left', LEFT), unit('right', RIGHT)]));

    expect(text).toMatch(/Productive\s+Units disagree: check the rig/);
  });

  it('shows the cables total in the header when no plan carries a load', () => {
    const snapshot = snapshotOf([unit('left', LEFT), unit('right', RIGHT)]);
    const props = deriveLivePageProps({ ...sources(snapshot), prescription: null }, null)!;

    const text = renderToStaticMarkup(createElement(LivePage, props)).replace(/<[^>]*>/g, ' ');

    expect(text).toMatch(/80 lbs\s+40 \+ 40 lbs · cables only, bar weight not measured/);
  });

  it('keeps left/right figures off a bar even on the pinned two-sided stage', () => {
    const { props, text } = wall(
      snapshotOf([unit('left', LEFT), unit('right', RIGHT)]),
      'live-dual',
    );

    expect(props.asymmetry).toBeNull();
    expect(props.fatigue?.asymmetrySetup).toBeNull();
    expect(text).not.toMatch(LEFT_RIGHT_WORDING);
  });

  it('leaves an independent pair on the two-sided stage with its L/R callout', () => {
    const { props, text } = wall(
      snapshotOf([unit('left', LEFT), unit('right', RIGHT)], 'independent'),
    );

    expect(props.variant).toBe('live-dual');
    expect(props.bar).toBeNull();
    expect(props.asymmetry).not.toBeNull();
    expect(text).toContain('L/R');
    expect(text).not.toContain('Units agree');
  });

  it('says to treat the bar as loaded mid-set when one unit stops reporting', () => {
    const silent = unit('right', RIGHT, { connected: false, weightLbs: 40 });

    const { text } = wall(snapshotOf([unit('left', LEFT), silent]));

    expect(text).toContain('Right unit is not reporting: treat the bar as loaded');
    expect(text).toContain('40 + ? lbs · right unit not reporting: treat the bar as loaded');
  });

  it("never falls back to the reporting unit's lighter load while one is silent", () => {
    const silent = unit('right', RIGHT, { connected: false, weightLbs: 40 });

    const { props } = wall(snapshotOf([unit('left', LEFT), silent]));

    expect(props.model.session.weightLbs).toBeNull();
  });

  it('still shows the loaded readout when both units are silent', () => {
    const snapshot = {
      ...snapshotOf([
        unit('left', null, { connected: false, weightLbs: 40 }),
        unit('right', null, { connected: false, weightLbs: 40 }),
      ]),
      session: null,
    };

    const props = deriveLivePageProps(sources(snapshot, null), null)!;
    const text = renderToStaticMarkup(createElement(LivePage, props)).replace(/<[^>]*>/g, ' ');

    expect(text).toContain('? + ? lbs · units not reporting: treat the bar as loaded');
  });

  it('says the bar may be loaded between sessions when either unit is silent', () => {
    const silent = {
      ...unit('left', null, { connected: false, weightLbs: 40 }),
      loadState: 'unloaded' as const,
    };
    const snapshot = { ...snapshotOf([silent, unit('right', null)]), session: null };

    const props = deriveLivePageProps(sources(snapshot, null), null)!;
    const text = renderToStaticMarkup(createElement(LivePage, props)).replace(/<[^>]*>/g, ' ');

    expect(text).toContain('May be loaded');
    expect(text).not.toContain('Set to');
    expect(text).toContain('? + 40 lbs · left unit not reporting: treat the bar as loaded');
  });
});

describe('the rest recap on a bar two units share (VW-1105)', () => {
  function finished(slotId: 'left' | 'right'): SnapshotCompletedSet {
    return {
      set: { setId: `set-${slotId}`, reps: repsAt([0.6, 0.58, 0.56]), repCount: 3 },
      device: { connected: true, weightLbs: 40 },
      bilateralGroupId: 'group-1',
      side: slotId,
      coupling: 'rigid',
    };
  }

  function restSnapshot(): Snapshot {
    const left = finished('left');
    const right = finished('right');
    return {
      ...snapshotOf([
        { ...unit('left', null), sets: { active: null, completed: [left] } },
        { ...unit('right', null), sets: { active: null, completed: [right] } },
      ]),
      sets: { active: null, completed: [left] },
    };
  }

  it('shows the set at the cables total, with the sum in small text', () => {
    const text = wall(restSnapshot()).text.replace(/\s+/g, ' ');

    expect(text).toContain('SET REPS LBS RPE 1 3 80 ');
    expect(text).toContain('3 Reps 80 lbs · 40 + 40 lbs · cables only, bar weight not measured');
    expect(text).toContain('Tonnage 240 lbs');
    expect(text).not.toMatch(LEFT_RIGHT_WORDING);
  });
});

describe('the load on the bar on the wall (VW-1112)', () => {
  const WEIGHED: SnapshotBarRig = {
    id: 'synthetic-rig',
    movingMassLbs: 14,
    uncertaintyLbs: 2,
    method: 'bar_lift_test',
  };

  function liveOn(barRig: SnapshotBarRig | null): string {
    return wall({ ...snapshotOf([unit('left', LEFT), unit('right', RIGHT)]), barRig }).text;
  }

  function restOn(barRig: SnapshotBarRig | null): string {
    const finished = (slotId: 'left' | 'right'): SnapshotCompletedSet => ({
      set: { setId: `set-${slotId}`, reps: repsAt([0.6, 0.58, 0.56]), repCount: 3 },
      device: { connected: true, weightLbs: 40 },
      bilateralGroupId: 'group-1',
      side: slotId,
      coupling: 'rigid',
    });
    const [left, right] = [finished('left'), finished('right')];
    const snapshot: Snapshot = {
      ...snapshotOf([
        { ...unit('left', null), sets: { active: null, completed: [left] } },
        { ...unit('right', null), sets: { active: null, completed: [right] } },
      ]),
      sets: { active: null, completed: [left] },
      barRig,
    };
    return wall(snapshot).text.replace(/\s+/g, ' ');
  }

  it('heads a weighed bar with the estimate on the bar, the cables small', () => {
    const text = liveOn(WEIGHED);

    expect(text).toMatch(/@\s+≈ 94\s+lbs/);
    expect(text).toContain('on the bar · 40 + 40 lbs cables + 14 bar');
  });

  it('says a stated weight is stated', () => {
    const text = liveOn({ id: 'synthetic-rig', movingMassLbs: 14, method: 'stated' });

    expect(text).toContain('on the bar (stated) · 40 + 40 lbs cables + 14 bar');
  });

  it('shows no bar number on an unweighed bar', () => {
    for (const rig of [{ id: 'synthetic-rig' }, null]) {
      const text = liveOn(rig);

      expect(text).toContain('40 + 40 lbs · cables only, bar weight not measured');
      expect(text).not.toMatch(/≈|on the bar/);
    }
  });

  it('recaps a weighed bar set at the estimate on the bar', () => {
    const text = restOn(WEIGHED);

    expect(text).toContain('3 Reps ≈ 94 lbs · on the bar · 40 + 40 lbs cables + 14 bar');
    expect(text).toMatch(/VTS Squat 3 × — @ ≈ 94 lbs/);
  });

  it('recaps an unweighed bar set at the cables with the bar weight not measured', () => {
    const text = restOn({ id: 'synthetic-rig' });

    expect(text).toContain('3 Reps 80 lbs · 40 + 40 lbs · cables only, bar weight not measured');
    expect(text).not.toContain('≈');
  });
});
