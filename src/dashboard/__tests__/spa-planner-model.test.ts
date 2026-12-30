// Unit tests for the planner/completion SPA mappers + hash router (VW-120).

import { describe, expect, it } from 'vitest';

import { LATEST_SESSION, parseRoute, routeHash } from '../spa/routing.js';
import {
  e1rmChangePct,
  e1rmSeries,
  flattenTemplates,
  formatNumber,
  formatWeightLbs,
  isRealSummarySet,
  nextTargetWeightLbs,
  prescriptionLine,
  repRange,
  defaultTemplateId,
  resolveSelectedTemplateId,
  sessionRollup,
  setLoad,
  splitAtDefault,
  visibleSets,
  type FlatTemplate,
} from '../spa/planner/planner-model.js';
import type { PlanExerciseView, PlanTreeView } from '../read-models/plan-tree.js';
import type {
  SessionSummaryExercise,
  SessionSummaryProgression,
  SessionSummarySet,
} from '../read-models/session-summary-view.js';

function exerciseView(overrides: Partial<PlanExerciseView> = {}): PlanExerciseView {
  return {
    id: 'pe-1',
    exerciseId: 'cable-row',
    name: 'Cable Row',
    orderIndex: 0,
    targetSets: 3,
    restLearning: true,
    ...overrides,
  };
}

function tree(templateIds: string[]): PlanTreeView {
  return {
    programs: [],
    activeTemplateId: null,
    activeExerciseId: null,
    nextTemplateId: null,
    program: {
      id: 'prog-1',
      name: 'P',
      createdAt: '2026-07-01T00:00:00.000Z',
      blocks: [
        {
          id: 'blk-1',
          name: 'Block 1',
          orderIndex: 0,
          weeksCount: 1,
          weeks: [
            {
              id: 'wk-1',
              orderIndex: 0,
              isDeload: false,
              templates: templateIds.map((id, index) => ({
                id,
                name: id,
                orderIndex: index,
                exercises: [],
                completed: false,
              })),
            },
          ],
        },
      ],
    },
  };
}

function flat(ids: string[]): FlatTemplate[] {
  return flattenTemplates(tree(ids));
}

describe('parseRoute', () => {
  it('defaults to the live page for empty/unknown hashes', () => {
    expect(parseRoute('')).toEqual({ name: 'live' });
    expect(parseRoute('#/')).toEqual({ name: 'live' });
    expect(parseRoute('#/nonsense')).toEqual({ name: 'live' });
  });

  it('routes the plan builder', () => {
    expect(parseRoute('#/plan')).toEqual({ name: 'plan' });
    expect(parseRoute('#/plan/')).toEqual({ name: 'plan' });
  });

  it('routes the goal-coach wall page (VW-355)', () => {
    expect(parseRoute('#/goals')).toEqual({ name: 'goals' });
  });

  it('routes the review-days page (VW-847)', () => {
    expect(parseRoute('#/days')).toEqual({ name: 'days' });
  });

  it('routes the body-map wall page (VW-338)', () => {
    expect(parseRoute('#/body')).toEqual({ name: 'body' });
  });

  it('routes a body deep link to that muscle sheet (VW-713)', () => {
    expect(parseRoute('#/body/lats')).toEqual({ name: 'body', muscle: 'lats' });
    expect(parseRoute('#/body/lats/')).toEqual({ name: 'body', muscle: 'lats' });
  });

  it('drops a body muscle titan does not draw, leaving the bare page', () => {
    expect(parseRoute('#/body/wings')).toEqual({ name: 'body' });
    expect(routeHash(parseRoute('#/body/wings'))).toBe('#/body');
  });

  it('routes a summary with an explicit session id, decoding it', () => {
    expect(parseRoute('#/summary/sess%2F1')).toEqual({ name: 'summary', sessionId: 'sess/1' });
  });

  it('routes a bare summary to the latest session', () => {
    expect(parseRoute('#/summary')).toEqual({ name: 'summary', sessionId: LATEST_SESSION });
  });

  it('round-trips through routeHash', () => {
    const hashes = [
      '#/',
      '#/plan',
      '#/goals',
      '#/days',
      '#/body',
      '#/body/lats',
      '#/summary',
      '#/summary/sess-1',
    ];
    for (const hash of hashes) {
      expect(routeHash(parseRoute(hash))).toBe(hash);
    }
  });
});

describe('flattenTemplates', () => {
  it('returns [] when no program is loaded', () => {
    expect(flattenTemplates(null)).toEqual([]);
    expect(flattenTemplates({ ...tree([]), program: null })).toEqual([]);
  });

  it('carries the block/week breadcrumb for each workout', () => {
    const [first] = flat(['tpl-1']);
    expect(first?.blockName).toBe('Block 1');
    expect(first?.weekName).toBe('Week 1');
  });
});

/**
 * A steady lifter's program: two blocks of four weeks, Upper A and Lower A each
 * week, with the first `trained` workouts in program order already finished.
 */
function steadyProgram(trained: number): FlatTemplate[] {
  const out: FlatTemplate[] = [];
  for (const blockName of ['Block 1', 'Block 2']) {
    for (let week = 1; week <= 4; week++) {
      for (const name of ['Upper A', 'Lower A']) {
        const id = `${blockName}-w${week}-${name}`;
        const template = {
          id,
          name,
          orderIndex: 0,
          exercises: [],
          completed: out.length < trained,
        };
        out.push({ template, blockName, weekName: `Week ${week}` });
      }
    }
  }
  return out;
}

describe('defaultTemplateId', () => {
  it('opens a lifter with history on the next due workout, not the oldest', () => {
    const templates = steadyProgram(11);
    const due = templates[11]?.template.id ?? null;

    expect(defaultTemplateId(templates, null, due)).toBe('Block 2-w2-Lower A');
  });

  it('prefers the workout being trained right now over the next due one', () => {
    const templates = steadyProgram(11);

    expect(defaultTemplateId(templates, 'Block 2-w2-Upper A', 'Block 2-w2-Lower A')).toBe(
      'Block 2-w2-Upper A',
    );
  });

  it('falls back to the most recently trained workout when nothing is due', () => {
    expect(defaultTemplateId(steadyProgram(16), null, null)).toBe('Block 2-w4-Lower A');
    expect(defaultTemplateId(steadyProgram(5), null, 'deleted')).toBe('Block 1-w3-Upper A');
  });

  it('falls back to the first workout when none is due or trained', () => {
    expect(defaultTemplateId(flat(['tpl-1', 'tpl-2']), null, null)).toBe('tpl-1');
    expect(defaultTemplateId([], null, null)).toBeNull();
  });
});

describe('resolveSelectedTemplateId', () => {
  const templates = flat(['tpl-1', 'tpl-2']);

  it('keeps a still-present selection across a refresh', () => {
    expect(resolveSelectedTemplateId(templates, 'tpl-2', 'tpl-1')).toBe('tpl-2');
  });

  it('falls back to the default when the selection is gone or never made', () => {
    expect(resolveSelectedTemplateId(templates, 'deleted', 'tpl-2')).toBe('tpl-2');
    expect(resolveSelectedTemplateId(templates, null, 'tpl-2')).toBe('tpl-2');
  });
});

describe('splitAtDefault', () => {
  it('collapses the finished workouts before the next due one', () => {
    const { earlier, fromDefault } = splitAtDefault(steadyProgram(11), 'Block 2-w2-Lower A');

    expect(earlier).toHaveLength(11);
    expect(fromDefault[0]?.template.id).toBe('Block 2-w2-Lower A');
    expect(fromDefault).toHaveLength(5);
  });

  it('hides nothing when there is no default or it is first', () => {
    expect(splitAtDefault(steadyProgram(0), null).earlier).toEqual([]);
    expect(splitAtDefault(steadyProgram(0), 'Block 1-w1-Upper A').earlier).toEqual([]);
  });
});

describe('prescriptionLine', () => {
  it('renders sets × rep-band with load, RPE, and rest', () => {
    expect(
      prescriptionLine(
        exerciseView({ targetRepsLow: 8, targetRepsHigh: 12, targetWeightLbs: 135, restSec: 90 }),
      ),
    ).toBe('3 × 8-12 · @ 135 lb · 90s rest');
  });

  it('never invents a rep band or a load', () => {
    expect(prescriptionLine(exerciseView())).toBe('3 sets');
  });

  it('collapses a single-value band', () => {
    expect(repRange(5, 5)).toBe('5');
    expect(repRange(5, undefined)).toBe('5');
    expect(repRange(undefined, 8)).toBeNull();
  });

  it('converts the load to kg with the toggle on (VW-196)', () => {
    expect(prescriptionLine(exerciseView({ targetWeightLbs: 100 }), 'kg')).toBe('3 sets · @ 45 kg');
  });
});

function progression(
  overrides: Partial<SessionSummaryProgression> = {},
): SessionSummaryProgression {
  return {
    delta: 5,
    reasoning: 'hit the band',
    basedOnSessionId: 'sess-1',
    targetSets: 3,
    targetRepsLow: 8,
    targetRepsHigh: 12,
    targetWeightLbs: 135,
    ...overrides,
  };
}

function summaryExercise(overrides: Partial<SessionSummaryExercise> = {}): SessionSummaryExercise {
  return {
    exerciseId: 'cable-row',
    name: 'Cable Row',
    setCount: 3,
    workingSetCount: 3,
    totalReps: 30,
    volumeLbs: 4050,
    unloadedSetCount: 0,
    oneUnitMissingCount: 0,
    topWeightLbs: 135,
    bestRepVelocity: 0.82,
    maxVelocityLossPct: 18.4,
    verdict: null,
    verdictSetIndex: null,
    sets: [],
    progression: progression(),
    progressionNote: null,
    loadDrift: null,
    previous: null,
    ...overrides,
  };
}

describe('nextTargetWeightLbs', () => {
  it('adds the delta to the load actually lifted, not the plan target', () => {
    // Top load (145) has outgrown the plan's 135 — progress from what was lifted.
    expect(nextTargetWeightLbs(summaryExercise({ topWeightLbs: 145 }))).toBe(150);
  });

  it('falls back to the planned load when the session recorded none', () => {
    expect(nextTargetWeightLbs(summaryExercise({ topWeightLbs: null }))).toBe(140);
  });

  it('returns null rather than inventing a target with no load anywhere', () => {
    expect(
      nextTargetWeightLbs(
        summaryExercise({
          topWeightLbs: null,
          progression: progression({ targetWeightLbs: null }),
        }),
      ),
    ).toBeNull();
    expect(nextTargetWeightLbs(summaryExercise({ progression: null }))).toBeNull();
  });
});

describe('formatWeightLbs (VW-196)', () => {
  it('renders lbs by default and converts to kg with the toggle on', () => {
    expect(formatWeightLbs(100)).toBe('100 lb');
    expect(formatWeightLbs(100, 'kg')).toBe('45 kg');
  });

  it('renders a gap, never a zero, for an absent load', () => {
    expect(formatWeightLbs(null)).toBe('—');
    expect(formatWeightLbs(undefined)).toBe('—');
    expect(formatWeightLbs(null, 'kg')).toBe('—');
  });
});

describe('formatNumber', () => {
  it('rounds to one decimal and appends the unit', () => {
    expect(formatNumber(18.44, '%')).toBe('18.4 %');
    expect(formatNumber(135)).toBe('135');
  });

  it('renders a gap, never a zero, for an absent measurement', () => {
    expect(formatNumber(null)).toBe('—');
    expect(formatNumber(undefined)).toBe('—');
    expect(formatNumber(Number.NaN)).toBe('—');
  });
});

function summarySet(overrides: Partial<SessionSummarySet> = {}): SessionSummarySet {
  return {
    id: 'set-1',
    index: 1,
    startedAt: '2026-07-30T10:00:00.000Z',
    endedAt: '2026-07-30T10:00:40.000Z',
    weightLbs: 135,
    loadLabel: '135 lb',
    repCount: 10,
    setPurpose: 'working',
    velocityLossPct: 12,
    bestRepVelocity: 0.8,
    repVelocities: [],
    barSet: null,
    expectedRepRange: null,
    side: null,
    bilateralGroupId: null,
    ...overrides,
  };
}

describe('e1rmSeries', () => {
  it('estimates a point per working set, labelled by set ordinal', () => {
    const series = e1rmSeries(
      summaryExercise({
        sets: [
          summarySet({ id: 's1', index: 1, weightLbs: 135, repCount: 10 }),
          summarySet({ id: 's2', index: 2, weightLbs: 135, repCount: 8 }),
        ],
      }),
    );
    expect(series.map((p) => p.sessionLabel)).toEqual(['Set 1', 'Set 2']);
    // Epley: 135 * (1 + 10/30) = 180; 135 * (1 + 8/30) = 171.
    expect(series.map((p) => p.e1rm)).toEqual([180, 171]);
    expect(series[0]?.date).toBe('2026-07-30T10:00:00.000Z');
  });

  it('marks the session best, and only when there is something to compare it to', () => {
    const two = e1rmSeries(
      summaryExercise({
        sets: [
          summarySet({ id: 's1', index: 1, repCount: 8 }),
          summarySet({ id: 's2', index: 2, repCount: 10 }),
        ],
      }),
    );
    expect(two.map((p) => p.isPR === true)).toEqual([false, true]);
    const one = e1rmSeries(summaryExercise({ sets: [summarySet()] }));
    expect(one[0]?.isPR).toBeUndefined();
  });

  it('drops warm-ups and sets with no load, rather than plotting a fabricated zero', () => {
    const series = e1rmSeries(
      summaryExercise({
        sets: [
          summarySet({ id: 'w', index: 1, setPurpose: 'warmup' }),
          summarySet({ id: 'n', index: 2, weightLbs: null }),
          summarySet({ id: 'z', index: 3, repCount: 0 }),
          summarySet({ id: 'ok', index: 4 }),
        ],
      }),
    );
    expect(series.map((p) => p.sessionLabel)).toEqual(['Set 4']);
  });
});

describe('e1rmChangePct', () => {
  it('reports first-to-last percentage change', () => {
    expect(
      e1rmChangePct([
        { date: 'a', e1rm: 200 },
        { date: 'b', e1rm: 180 },
      ]),
    ).toBe(-10);
  });

  it('has no direction with fewer than two points', () => {
    expect(e1rmChangePct([{ date: 'a', e1rm: 200 }])).toBeNull();
    expect(e1rmChangePct([])).toBeNull();
  });
});

describe('sessionRollup', () => {
  const view = (exercises: SessionSummaryExercise[], endedAt: string | null) => ({
    session: {
      id: 'sess-1',
      startedAt: '2026-07-30T10:00:00.000Z',
      endedAt,
      exerciseId: null,
      exerciseName: null,
    },
    exercises,
  });

  it('sums sets, reps and volume across every exercise', () => {
    const rollup = sessionRollup(
      view(
        [summaryExercise(), summaryExercise({ exerciseId: 'bench', setCount: 2, totalReps: 16 })],
        '2026-07-30T10:45:00.000Z',
      ),
    );
    expect(rollup).toMatchObject({
      exerciseCount: 2,
      setCount: 5,
      totalReps: 46,
      volumeLbs: 8100,
      durationMin: 45,
    });
  });

  it('keeps volume null when no exercise recorded a load, and duration null in progress', () => {
    const rollup = sessionRollup(view([summaryExercise({ volumeLbs: null })], null));
    expect(rollup.volumeLbs).toBeNull();
    expect(rollup.durationMin).toBeNull();
  });
});

describe('setLoad', () => {
  it('renders the numeric load, formatted through formatMass', () => {
    expect(setLoad(summarySet())).toBe('135 lb');
    expect(setLoad(summarySet({ weightLbs: null, loadLabel: '—' }))).toBe('—');
  });

  it('renders a Damper or Band set by its own setting, not a missing weight (VMCP-02.74)', () => {
    expect(setLoad(summarySet({ weightLbs: null, loadLabel: 'damper 6' }))).toBe('damper 6');
    expect(setLoad(summarySet({ weightLbs: null, loadLabel: 'band' }))).toBe('band');
  });

  it('converts a numeric load to kg with the toggle on (VW-196)', () => {
    expect(setLoad(summarySet({ weightLbs: 100 }), 'kg')).toBe('45 kg');
  });

  it('never converts a label with no number, even with the toggle on (VW-196)', () => {
    expect(setLoad(summarySet({ weightLbs: null, loadLabel: 'damper 6' }), 'kg')).toBe('damper 6');
  });
});

describe('visibleSets (VMCP-02.83)', () => {
  it('drops a 0-rep set — the only way one closes is an inactivity timeout with nothing to recap', () => {
    expect(isRealSummarySet(summarySet({ repCount: 0 }))).toBe(false);
    expect(isRealSummarySet(summarySet({ repCount: 1 }))).toBe(true);
  });

  it("excludes a 0-rep timed-out set from the completion screen's set list", () => {
    const exercise = summaryExercise({
      sets: [
        summarySet({ id: 'timed-out', index: 1, repCount: 0 }),
        summarySet({ id: 'real', index: 2, repCount: 8 }),
      ],
    });
    expect(visibleSets(exercise).map((s) => s.id)).toEqual(['real']);
  });
});
