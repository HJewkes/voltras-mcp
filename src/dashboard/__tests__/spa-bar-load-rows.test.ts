// VW-1114: the rest recap's rows and the session rail show the load a shared bar's heading
// shows, and say what it covers. An ordinary lift keeps titan's own row and no caption.
// MUTATION CONTROL: see the sibling `.mutations.json`.

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import {
  initialAccumulatorState,
  reduceSnapshot,
  type PrescriptionView,
  type Snapshot,
  type SnapshotBarRig,
  type SnapshotCompletedSet,
} from '../spa/adapter.js';
import { LivePage } from '../spa/live-page/LivePage.js';
import { repsAt, snapshotOf, unit } from '../spa/live-page/__tests__/bar-snapshot-fixture.js';
import { deriveLivePageProps } from '../spa/panels/LivePagePanel.js';

const WEIGHED: SnapshotBarRig = {
  id: 'synthetic-rig',
  movingMassLbs: 14,
  uncertaintyLbs: 1,
  method: 'bar_lift_test',
};
const UNWEIGHED: SnapshotBarRig = { id: 'synthetic-rig' };
const CABLES_ONLY = '40 + 40 lbs · cables only, bar weight not measured';
const ON_BAR = 'on the bar · 40 + 40 lbs cables + 14 bar';

type Side = 'left' | 'right';

function finished(
  side: Side,
  exerciseName: string,
  weightLbs: number | undefined = 40,
): SnapshotCompletedSet {
  return {
    set: { setId: `${exerciseName}-${side}`, reps: repsAt([0.6, 0.58, 0.56]), repCount: 3 },
    device: { connected: true, weightLbs },
    exerciseName,
    bilateralGroupId: `pair-${exerciseName}`,
    side,
    coupling: 'rigid',
  };
}

/** A rest on `VTS Squat` with one finished bar set per named exercise. */
function restOnBar(
  barRig: SnapshotBarRig | null,
  exercises: readonly string[] = ['VTS Squat'],
): Snapshot {
  const completed = (side: Side) => exercises.map((name) => finished(side, name));
  return {
    ...snapshotOf([
      { ...unit('left', null), sets: { active: null, completed: completed('left') } },
      { ...unit('right', null), sets: { active: null, completed: completed('right') } },
    ]),
    sets: { active: null, completed: completed('left') },
    barRig,
  };
}

function restOnOneUnit(): Snapshot {
  const { set, device, exerciseName } = finished('left', 'VTS Squat');
  const completed = [{ set, device, exerciseName }];
  return {
    ...snapshotOf([{ ...unit('primary', null), sets: { active: null, completed } }], null),
    sets: { active: null, completed },
  };
}

/** Two units on their own handles: a pair, but not a bar. */
function restOnTwoHandles(): Snapshot {
  const onBar = restOnBar(null);
  const loose = (entries: readonly SnapshotCompletedSet[] | undefined) =>
    (entries ?? []).map(({ coupling: _coupling, ...entry }) => entry);
  return {
    ...onBar,
    unitCoupling: 'independent',
    devices: onBar.devices.map((slot) => ({
      ...slot,
      sets: { active: null, completed: loose(slot.sets?.completed) },
    })),
    sets: { active: null, completed: loose(onBar.sets.completed) },
  };
}

function render(snapshot: Snapshot, prescription: PrescriptionView | null = null) {
  const props = deriveLivePageProps(
    {
      snapshot,
      accumulator: reduceSnapshot(initialAccumulatorState(), snapshot, 0),
      live: null,
      prescription,
    },
    null,
  )!;
  const html = renderToStaticMarkup(createElement(LivePage, props));
  const text = html
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return { html, text };
}

describe('one bar load in the recap rows and the rail (VW-1114)', () => {
  it('shows a weighed bar at the heading total in the row and the rail', () => {
    const { text } = render(restOnBar(WEIGHED));

    expect(text).toContain(`SET REPS LBS RPE 1 3 ≈ 94 — ${ON_BAR}`);
    expect(text).toContain('VTS Squat 1 × 3 @ ≈ 94 lbs');
    expect(text).toContain(`VTS Squat · ${ON_BAR}`);
    expect(text).toContain('VTS Squat 1 × — @ ≈ 94 lbs');
    expect(text).not.toMatch(/@ 80 lbs|3 80 —/);
  });

  it('labels an unweighed bar as cables only in the row and the rail', () => {
    for (const rig of [UNWEIGHED, null]) {
      const { text } = render(restOnBar(rig));

      expect(text).toContain(`SET REPS LBS RPE 1 3 80 — ${CABLES_ONLY}`);
      expect(text).toContain('VTS Squat 1 × 3 @ 80 lbs');
      expect(text).toContain(`VTS Squat · ${CABLES_ONLY}`);
      expect(text).not.toContain('≈');
    }
  });

  it('leaves an ordinary lift on its own load with no caption', () => {
    for (const snapshot of [restOnOneUnit(), restOnTwoHandles()]) {
      const { html, text } = render(snapshot);

      expect(text).toContain('SET REPS LBS RPE 1 3 40 —');
      expect(text).toContain('VTS Squat 1 × 3 @ 40 lbs');
      expect(text).toContain('3 Reps 40 lbs');
      expect(html).toContain('data-testid="set-row"');
      expect(html).not.toMatch(/bar-set-row|bar-load-caption|rail-bar-captions/);
    }
  });

  it("never puts the current bar's weight on an exercise the session has left", () => {
    const { text } = render(restOnBar(WEIGHED, ['VTS Row', 'VTS Squat']));

    expect(text).toContain('VTS Row 1 × 3 @ 80 lbs');
    expect(text).toContain(`VTS Row · ${CABLES_ONLY}`);
    expect(text).toContain('VTS Squat 1 × 3 @ ≈ 94 lbs');
  });

  it("shows a finished planned bar exercise at the bar's load, not one unit's plan", () => {
    const planned = { sets: 1, repsLow: 3, weightLbs: 40 };
    const prescription: PrescriptionView = {
      ...planned,
      exercises: [
        { ...planned, name: 'VTS Row', order: 0, active: false },
        { ...planned, name: 'VTS Squat', order: 1, active: true },
        { ...planned, name: 'VTS Curl', order: 2, active: false },
      ],
    };

    const { text } = render(restOnBar(UNWEIGHED, ['VTS Row', 'VTS Squat']), prescription);

    expect(text).toContain('VTS Row 1 × 3 @ 80 lbs');
    expect(text).toContain('VTS Curl 1 × 3 @ 40 lbs');
    expect(text).not.toContain('VTS Curl ·');
  });
});
