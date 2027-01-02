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
import {
  deriveRailExercises,
  deriveRecapPrescription,
  railPlannedCaptions,
  type SessionModel,
} from '../spa/live-page/model.js';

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

function finished(side: Side, exerciseName: string): SnapshotCompletedSet {
  return {
    set: { setId: `${exerciseName}-${side}`, reps: repsAt([0.6, 0.58, 0.56]), repCount: 3 },
    device: { connected: true, weightLbs: 40 },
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

/** The same rest with the right unit's finished set at `right`: no setting, or no set at all. */
function restWithPartner(right: SnapshotCompletedSet | null): Snapshot {
  const base = restOnBar(WEIGHED);
  const devices = base.devices.map((slot) =>
    slot.slotId === 'right'
      ? { ...slot, sets: { active: null, completed: right === null ? [] : [right] } }
      : slot,
  );
  return { ...base, devices };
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
    expect(text).toMatch(/VTS Row · 40 \+ 40 lbs · cables only(?!, bar)/);
    expect(text).toContain('VTS Squat 1 × 3 @ ≈ 94 lbs');
  });

  it('says cables only, never that the bar was not measured, once its rig is no longer sent', () => {
    const session = { sessionId: 'sess-bar', exerciseName: 'VTS Curl' };

    const { text } = render({
      ...restOnBar(WEIGHED),
      session,
      unitCoupling: null,
      barRig: null,
    });

    expect(text).toContain('SET REPS LBS RPE 1 3 80 — 40 + 40 lbs · cables only');
    expect(text).toContain('3 Reps 80 lbs · 40 + 40 lbs · cables only');
    expect(text).toContain('VTS Squat · 40 + 40 lbs · cables only');
    expect(text).not.toContain('not measured');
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

describe('a finished bar set whose partner setting is missing (VW-1111)', () => {
  const UNKNOWN = '40 + ? lbs · unit setting unknown: treat the bar as loaded';
  const noSetting = { ...finished('right', 'VTS Squat'), device: { connected: true } };

  it("shows a dash and treat-as-loaded in the row, verdict and heading, never one cable's load", () => {
    for (const partner of [noSetting, null]) {
      const { text } = render(restWithPartner(partner));

      expect(text).toContain(`SET REPS LBS RPE 1 3 — — ${UNKNOWN}`);
      expect(text).toContain(`3 Reps — lbs · ${UNKNOWN}`);
      expect(text).toContain('VTS Squat 1 × — @ — lbs');
      expect(text).not.toMatch(/3 40 —|3 Reps 40/);
    }
  });

  it("does not head the recap with one unit's planned load", () => {
    const prescription: PrescriptionView = { sets: 3, repsLow: 3, weightLbs: 40 };

    const { text } = render(restWithPartner(noSetting), {
      ...prescription,
      exercises: [{ ...prescription, name: 'VTS Squat', order: 0, active: true, sets: 3 }],
    });

    expect(text).toContain('SET JUST COMPLETED VTS Squat 3 × 3 @ — lbs');
  });

  it('shows the same load on the rail for a finished exercise still ahead in the plan', () => {
    const planned = { sets: 1, repsLow: 3, weightLbs: 40 };
    const prescription: PrescriptionView = {
      ...planned,
      exercises: [
        { ...planned, name: 'VTS Curl', order: 0, active: true },
        { ...planned, name: 'VTS Squat', order: 1, active: false },
        { ...planned, name: 'VTS Row', order: 2, active: false },
      ],
    };
    const states = [
      { base: restOnBar(WEIGHED), load: '80', caption: '40 + 40 lbs · cables only' },
      { base: restWithPartner(noSetting), load: '—', caption: UNKNOWN },
    ];
    for (const { base, load, caption } of states) {
      const session = { sessionId: 'sess-bar', exerciseName: 'VTS Curl' };

      const { text } = render({ ...base, session, unitCoupling: null, barRig: null }, prescription);

      expect(text).toContain(`VTS Squat 1 × 3 @ ${load} lbs`);
      expect(text).toContain(`VTS Squat · ${caption}`);
      expect(text).toContain('VTS Row 1 × 3 @ 40 lbs');
      expect(text).not.toContain('VTS Squat 1 × 3 @ 40 lbs');
    }
  });

  it('keeps an exercise the session has left at a dash on the rail', () => {
    const base = restWithPartner(noSetting);
    const session = { sessionId: 'sess-bar', exerciseName: 'VTS Curl' };

    const { text } = render({ ...base, session, unitCoupling: null, barRig: null });

    expect(text).toContain('VTS Squat 1 × 3 @ — lbs');
    expect(text).toContain(`VTS Squat · ${UNKNOWN}`);
  });
});

describe('what a planned load counts (VW-1176)', () => {
  type Reading = NonNullable<PrescriptionView['exercises']>[number]['weightReading'];
  /** `VTS Squat` is on the bar now, `VTS Row` comes next, both planned at `weightLbs`. */
  const planOf = (weightLbs: number, weightReading?: Reading): PrescriptionView => {
    const row = { sets: 3, repsLow: 8, weightLbs, ...(weightReading && { weightReading }) };
    return {
      ...row,
      exercises: [
        { ...row, name: 'VTS Squat', order: 0, active: true },
        { ...row, name: 'VTS Row', order: 1, active: false },
      ],
    };
  };
  const TOTAL: Reading = { counts: 'total', eachLbs: 40 };

  it('shows a planned total on the scale of the live bar, with each unit under it', () => {
    const { text } = render(restOnBar(UNWEIGHED), planOf(80, TOTAL));

    expect(text).toContain('VTS Squat 3 × 8 @ 80 lbs');
    expect(text).toContain('VTS Row 3 × 8 @ 80 lbs');
    expect(text).toContain('VTS Row · 80 lbs total (40 each)');
    expect(text).not.toContain('VTS Squat · 80 lbs total');
  });

  it('marks a number nobody explained and asks about it', () => {
    const { text } = render(restOnBar(UNWEIGHED), planOf(80, { counts: 'unclear' }));

    expect(text).toContain('VTS Row 3 × 8 @ 80? lbs');
    expect(text).toContain('VTS Row · 80 lbs, each or total?');
  });

  it("marks one unit's number on a wall that shows totals", () => {
    const { text } = render(restOnBar(UNWEIGHED), planOf(40, { counts: 'each' }));

    expect(text).toContain('VTS Row 3 × 8 @ 40? lbs');
    expect(text).toContain('VTS Row · 40 lbs each');
  });

  it('converts both numbers to kilograms', () => {
    const plannedExercises = [
      { name: 'VTS Row', plannedSets: 3, targetReps: 8, repsLabel: 8, weightLbs: 80 },
    ].map((row) => ({ ...row, weightReading: TOTAL, active: false }));
    const session = { plannedExercises } as Partial<SessionModel> as SessionModel;

    expect(railPlannedCaptions(session, 'kg', new Map()).get('VTS Row')).toBe(
      '36 kg total (18 each)',
    );
  });

  it('says what the number counts beside the heading before the bar is live', () => {
    const { text } = render(restOnOneUnit(), planOf(80, { counts: 'unclear' }));

    expect(text).toContain('@ 80? lbs 80 lbs, each or total?');
  });

  it('leaves a plain planned number alone', () => {
    const { html, text } = render(restOnOneUnit(), planOf(40));

    expect(text).toContain('VTS Row 3 × 8 @ 40 lbs');
    expect(html).not.toContain('rail-bar-captions');
  });
});

describe('an exercise already left, with no planned weight (VW-1176)', () => {
  const sessionAfter = (snapshot: Snapshot): SessionModel =>
    deriveLivePageProps(
      {
        snapshot: { ...snapshot, session: { sessionId: 'sess-bar', exerciseName: 'VTS Curl' } },
        accumulator: reduceSnapshot(initialAccumulatorState(), snapshot, 0),
        live: null,
        prescription: null,
      },
      null,
    )!.model.session;
  const loads = (snapshot: Snapshot) => {
    const session = sessionAfter(snapshot);
    const model = { session, live: null } as Parameters<typeof deriveRailExercises>[0];
    return [
      deriveRecapPrescription(session, 1).load,
      deriveRailExercises(model).find((row) => row.name === 'VTS Squat')?.summary?.weight,
    ];
  };

  it('falls back to both units together', () => {
    expect(loads(restOnBar(UNWEIGHED))).toEqual([80, 80]);
  });

  it("shows a dash, never one unit's load, while the other is unknown", () => {
    expect(loads(restWithPartner(null))).toEqual(['—', '—']);
  });

  it("falls back to an ordinary lift's own load", () => {
    expect(loads(restOnOneUnit())).toEqual([40, 40]);
  });
});
