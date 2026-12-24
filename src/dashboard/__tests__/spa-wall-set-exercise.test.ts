// VW-1030: the wall files each finished set under the exercise it was done in.
//
// A session can change exercise between sets. The adapter used to tag every
// finished set with the session's CURRENT exercise, so after a switch the last
// exercise's sets sat under the next one, the rest card took the next one's
// name, and the verdict scored a set against a rep band it was never meant for.
// These drive the wall from the snapshot the server sends, through the adapter
// and the model, to the rendered rest view.

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { addSampleToSet, createSet, MovementPhase, type Rep } from '@voltras/workout-analytics';

import {
  initialAccumulatorState,
  reduceSnapshot,
  type PrescriptionView,
  type Snapshot,
  type SnapshotCompletedSet,
} from '../spa/adapter.js';
import { RestView } from '../spa/live-page/RestView.js';
import {
  activeCompletedSets,
  completedSetVerdict,
  deriveRailExercises,
  type DashboardModel,
} from '../spa/live-page/model.js';
import { mapStoreToDashboardModel } from '../spa/panels/live-view.js';

const SQUAT = { exerciseId: 'squat', exerciseName: 'Squat' };
const ROW = { exerciseId: 'row', exerciseName: 'Cable Row' };

function buildReps(repCount: number): Rep[] {
  let set = createSet();
  let t = 1000;
  for (let i = 0; i < repCount; i += 1) {
    set = addSampleToSet(set, {
      sequence: i * 2,
      timestamp: t,
      phase: MovementPhase.CONCENTRIC,
      position: 0,
      velocity: 0.8,
      force: 100,
    });
    set = addSampleToSet(set, {
      sequence: i * 2 + 1,
      timestamp: t + 600,
      phase: MovementPhase.ECCENTRIC,
      position: 0.5,
      velocity: 0.4,
      force: 80,
    });
    t += 2000;
  }
  return [...set.reps];
}

/** A finished set as the server ships it, with the exercise fields it closed with. */
function closed(
  setId: string,
  repCount: number,
  exercise: Partial<typeof SQUAT>,
): SnapshotCompletedSet {
  return {
    set: { setId, reps: buildReps(repCount) },
    device: { connected: true, weightLbs: 100 },
    ...exercise,
  };
}

/** Squat for 5–8, then a cable row for 12–15, with `current` the one the session is on. */
function plan(current: 'squat' | 'row'): PrescriptionView {
  return {
    sets: 3,
    exercises: [
      { ...SQUAT, name: 'Squat', order: 0, sets: 3, repsLow: 5, repsHigh: 8, active: false },
      { ...ROW, name: 'Cable Row', order: 1, sets: 3, repsLow: 12, repsHigh: 15, active: false },
    ].map((e) => ({ ...e, active: e.exerciseId === current })),
  };
}

function snapshotOn(sessionExercise: string, completed: SnapshotCompletedSet[]): Snapshot {
  return {
    session: { sessionId: 'sess-1', exerciseName: sessionExercise },
    devices: [{ slotId: 'primary', device: { connected: true, weightLbs: 100 } }],
    sets: { active: null, completed },
  };
}

function wallModel(snapshot: Snapshot, prescription: PrescriptionView | null): DashboardModel {
  const accumulator = reduceSnapshot(initialAccumulatorState(), snapshot, 0);
  const model = mapStoreToDashboardModel({ snapshot, accumulator, live: null, prescription });
  if (model === null) throw new Error('no model');
  return model;
}

/** The recap card heading's visible text: the exercise name and its prescription. */
function recapHeading(model: DashboardModel): string {
  const html = renderToStaticMarkup(createElement(RestView, { model }));
  const marker = html.indexOf('data-testid="recap-card-heading"');
  expect(marker).toBeGreaterThan(-1);
  const start = html.indexOf('>', marker) + 1;
  const end = html.lastIndexOf('<', html.indexOf('data-testid="table-header"', start));
  return html
    .slice(start, end)
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const threeSquats = [closed('s1', 6, SQUAT), closed('s2', 6, SQUAT), closed('s3', 6, SQUAT)];

describe('the wall after the session changes exercise (VW-1030)', () => {
  it('heads the rest card with the exercise the last set was done in', () => {
    const model = wallModel(snapshotOn('Cable Row', threeSquats), plan('row'));

    expect(recapHeading(model)).toBe('Squat 3 × 5–8 @ 100 lbs');
  });

  it('leaves the next exercise holding no sets', () => {
    const model = wallModel(snapshotOn('Cable Row', threeSquats), plan('row'));

    expect(activeCompletedSets(model.session)).toEqual([]);
    expect(model.session.completedSets.map((s) => s.exerciseName)).toEqual([
      'Squat',
      'Squat',
      'Squat',
    ]);
  });

  it('scores the last set against its own rep band', () => {
    const model = wallModel(snapshotOn('Cable Row', threeSquats), plan('row'));
    const html = renderToStaticMarkup(createElement(RestView, { model }));

    const last = model.session.completedSets[2];
    expect(completedSetVerdict(last, model.session)).toBe('hit');
    expect(html).toContain('HIT');
    expect(html).not.toContain('MISS');
  });

  it('files the first set of the new exercise under it and keeps the earlier sets', () => {
    const completed = [...threeSquats, closed('r1', 13, ROW)];
    const model = wallModel(snapshotOn('Cable Row', completed), plan('row'));

    expect(activeCompletedSets(model.session).map((s) => s.repCount)).toEqual([13]);
    expect(model.session.completedSets.map((s) => s.exerciseName)).toEqual([
      'Squat',
      'Squat',
      'Squat',
      'Cable Row',
    ]);
    expect(recapHeading(model)).toBe('Cable Row 3 × 12–15 @ 100 lbs');
  });

  it('shows a set under its corrected exercise when the server sends the correction', () => {
    const corrected = [...threeSquats.slice(0, 2), closed('s3', 6, ROW)];
    const model = wallModel(snapshotOn('Squat', corrected), plan('squat'));

    expect(model.session.completedSets.map((s) => s.exerciseName)).toEqual([
      'Squat',
      'Squat',
      'Cable Row',
    ]);
    expect(recapHeading(model)).toMatch(/^Cable Row /);
  });
});

describe('the rail with no plan after an exercise change (VW-1030)', () => {
  it('keeps a done row for the exercise just left, ahead of the current one', () => {
    const model = wallModel(snapshotOn('Cable Row', threeSquats), null);

    const rows = deriveRailExercises(model);

    expect(rows.map((row) => [row.name, row.setStates.length])).toEqual([
      ['Squat', 3],
      ['Cable Row', 0],
    ]);
    expect(rows[0].summary).toMatchObject({ sets: 3, reps: 6 });
  });
});

describe('a finished set from a server that predates its exercise fields (VW-1030)', () => {
  it('falls back to the session exercise, as before', () => {
    const legacy = [closed('s1', 6, {}), closed('s2', 6, {})];
    const model = wallModel(snapshotOn('Squat', legacy), plan('squat'));

    expect(activeCompletedSets(model.session)).toHaveLength(2);
    expect(recapHeading(model)).toBe('Squat 3 × 5–8 @ 100 lbs');
  });

  it('stays nameless when it names an exercise id the server could not resolve', () => {
    const model = wallModel(
      snapshotOn('Squat', [closed('s1', 6, { exerciseId: 'unknown' })]),
      plan('squat'),
    );

    expect(model.session.completedSets[0].exerciseName).toBeNull();
  });
});
