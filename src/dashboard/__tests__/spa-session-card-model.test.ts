// What each card on the session summary says (VW-1177), over the synthetic design fixtures.

import { describe, expect, it } from 'vitest';

import {
  barLoadsLine,
  cardRows,
  columnOfEach,
  repFacts,
  verdictReason,
  type CardRow,
} from '../spa/planner/session-card-model.js';
import { nextTimeChip, shownNextLoad, strengthFact } from '../spa/planner/session-summary-model.js';
import type {
  SessionSummaryExercise,
  SessionSummarySet,
} from '../read-models/session-summary-view.js';
import { loadSummary, summaryExercise } from './fixtures/session-summary/load.js';

const deadlift = (): SessionSummaryExercise =>
  summaryExercise('2-full-session', 'Cable Romanian Deadlift');

/** The deadlift with its last set, the one the verdict read, changed. */
function withLastSet(change: Partial<SessionSummarySet>): SessionSummaryExercise {
  const exercise = deadlift();
  const last = exercise.sets.length - 1;
  return { ...exercise, sets: exercise.sets.map((s, i) => (i === last ? { ...s, ...change } : s)) };
}

const lastRow = (exercise: SessionSummaryExercise): CardRow => cardRows(exercise, 'lbs').at(-1)!;
const reasonFor = (exercise: SessionSummaryExercise): string | null =>
  verdictReason(exercise, cardRows(exercise, 'lbs'));

describe('card rows', () => {
  it('numbers working sets within the lift and names the warm-ups', () => {
    const rows = cardRows(deadlift(), 'lbs');

    expect(rows.map((row) => row.name)).toEqual(['Warm-up', 'Warm-up', '1', '2', '3']);
    expect(rows.map((row) => row.mark)).toEqual([null, null, 'over', 'in', 'in']);
  });

  it('gives the two sides of one set the same number', () => {
    const exercise = deadlift();
    const working = exercise.sets[2]!;
    const side = (index: number, pair: string, half: 'left' | 'right'): SessionSummarySet => ({
      ...working,
      id: `s${index}`,
      index,
      side: half,
      bilateralGroupId: pair,
    });
    const sets = [
      side(1, 'a', 'left'),
      side(2, 'a', 'right'),
      side(3, 'b', 'left'),
      side(4, 'b', 'right'),
    ];

    const names = cardRows({ ...exercise, sets }, 'lbs').map((row) => row.name);

    expect(names).toEqual(['1 L', '1 R', '2 L', '2 R']);
  });

  it('names a set the scoring dropped, and a set done for technique', () => {
    const curl = cardRows(summaryExercise('3-edges', 'Cable Biceps Curl'), 'lbs');
    const raise = cardRows(summaryExercise('3-edges', 'Cable Lateral Raise'), 'lbs');

    expect(curl.map((row) => row.name)).toEqual(['1', 'Not scored']);
    expect(raise.map((row) => row.name)).toEqual(['Technique', 'Technique']);
  });
});

describe('a rep with no readable speed', () => {
  it('draws no bar and claims no slowdown when the last rep has none', () => {
    const row = lastRow(withLastSet({ repVelocities: [0.58, 0.5, 0], velocityLossPct: 100 }));

    expect(row.speeds).toEqual([0.58, 0.5]);
    expect(row.lossPct).toBeNull();
  });

  it('keeps the slowdown when only an earlier rep has none', () => {
    const row = lastRow(withLastSet({ repVelocities: [0.58, 0, 0.45], velocityLossPct: 22 }));

    expect(row.speeds).toEqual([0.58, 0.45]);
    expect(row.lossPct).toBe(22);
  });

  it('leaves the figure out of the reason too', () => {
    const exercise = withLastSet({ repVelocities: [0.58, 0], velocityLossPct: 100 });

    expect(reasonFor(exercise)).toBe('range and tempo held');
  });

  it('shows no best speed for a set that recorded only zeros', () => {
    const row = lastRow(withLastSet({ repVelocities: [0, 0], bestRepVelocity: 0 }));

    expect(row.bestMps).toBeNull();
    expect(row.speeds).toEqual([]);
  });
});

describe('verdict reason', () => {
  it('names the set by its number in the lift, not in the session', () => {
    expect(reasonFor(summaryExercise('2-full-session', 'Seated Cable Row'))).toBe(
      'Set 3 slowed 13% · range and tempo held',
    );
  });

  it('says which of range and tempo went', () => {
    expect(reasonFor(summaryExercise('4-form-breakdown', 'Cable Lat Pulldown'))).toBe(
      'Set 3 slowed 22% · range cut short, tempo slipping',
    );
  });

  it('is null without a verdict', () => {
    expect(reasonFor(summaryExercise('3-edges', 'Cable Biceps Curl'))).toBeNull();
  });
});

describe('rep facts', () => {
  it('gives best and last speed, and marks the best estimated max', () => {
    const [warmup, , first, second] = cardRows(deadlift(), 'lbs');

    expect(repFacts(first!, 'lbs')).toBe('Best rep 0.62 m/s, last 0.53 · est. max 168 lb (best)');
    expect(repFacts(second!, 'lbs')).not.toContain('(best)');
    expect(repFacts(warmup!, 'lbs')).toBe('Best rep 0.78 m/s, last 0.74');
  });
});

describe('column of each card', () => {
  it('starts in workout order, then fills the shortest column', () => {
    const { exercises } = loadSummary('2-full-session');

    // Set counts 5, 4, 4, 2: after a row of three, the first of the shortest takes the fourth.
    expect(columnOfEach(exercises, 3)).toEqual([0, 1, 2, 1]);
    expect(columnOfEach(exercises, 1)).toEqual([0, 0, 0, 0]);
  });
});

describe('a bar two units share', () => {
  /** The deadlift on two units at half its load each, logged from the left unit. */
  function onBar(): SessionSummaryExercise {
    const exercise = deadlift();
    const sets = exercise.sets.map((set): SessionSummarySet => {
      const half = set.weightLbs! / 2;
      const barSet = { totalLbs: set.weightLbs!, repCount: set.repCount, unitLbs: [half, half] };
      return {
        ...set,
        weightLbs: half,
        side: 'left',
        bilateralGroupId: `g${set.index}`,
        barSet,
      } as SessionSummarySet;
    });
    return { ...exercise, topWeightLbs: exercise.topWeightLbs! / 2, sets };
  }

  /** The same with the third working set's other unit missing. */
  function missingOne(): SessionSummaryExercise {
    const exercise = onBar();
    return {
      ...exercise,
      sets: exercise.sets.map((s, i) => (i === 4 ? { ...s, barSet: null } : s)),
    };
  }

  it('reads as one set at the total, with no side', () => {
    const rows = cardRows(onBar(), 'lbs');

    expect(rows.map((row) => row.name)).toEqual(['Warm-up', 'Warm-up', '1', '2', '3']);
    expect(rows[2]?.load).toBe('120 lb total');
    expect(rows.map((row) => row.e1rm)).toEqual(cardRows(deadlift(), 'lbs').map((row) => row.e1rm));
    expect(barLoadsLine(onBar(), 'lbs')).toBe('Cables: 60 + 60 lb. Bar weight not measured.');
  });

  it('shows the bar’s one count, and marks that count against the plan', () => {
    const exercise = onBar();
    const sets = exercise.sets.map((set) => ({ ...set, barSet: { ...set.barSet!, repCount: 9 } }));

    expect(cardRows({ ...exercise, sets }, 'lbs')[2]).toMatchObject({ reps: 9, mark: 'under' });
  });

  it('is one row when one session holds both units’ rows', () => {
    const exercise = onBar();
    const both = exercise.sets.flatMap((set) => [
      set,
      { ...set, id: `${set.id}-r`, side: 'right' as const },
    ]);

    expect(cardRows({ ...exercise, sets: both }, 'lbs')).toHaveLength(5);
  });

  it('never doubles a set with one unit missing, and keeps it out of the strength trend', () => {
    const row = cardRows(missingOne(), 'lbs')[4];

    expect(row).toMatchObject({ name: '3 L', load: '60 lb', e1rm: null });
    expect(strengthFact(missingOne(), 'lbs')).toMatch(/^Est\. max 168→164/);
  });

  it('keeps the trend at the totals when a one-unit set is heavier than any of them', () => {
    const exercise = missingOne();
    const heavy = exercise.sets.map((s, i) => (i === 4 ? { ...s, weightLbs: 130 } : s));

    expect(strengthFact({ ...exercise, sets: heavy }, 'lbs')).toMatch(/^Est\. max 168→164/);
  });

  it('names both units’ next loads added, and the step between the two totals', () => {
    const exercise = onBar();
    const adding = { ...exercise, progression: { ...exercise.progression!, delta: 5 } };

    expect(shownNextLoad(adding)).toEqual({ lbs: 130, stepLbs: 10, isBarTotal: true });
    expect(nextTimeChip(adding, 'lbs')).toBe('Add 10 lb');
  });
});
