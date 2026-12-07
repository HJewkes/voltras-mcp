// What `npm run dashboard:preview -- goals --state <name>` actually shows
// (VW-416).
//
// The seed is only worth having if the state it names is the state the page
// renders. Nothing about that is obvious from the seed: the band is re-derived
// at read time from the newest session's top load, the plateau detector can
// speak before any of the status rules do, and a baseline that never leaves
// SHAPE_ONLY makes every state read `calibrating`. So each state is run through
// the SAME route code the page polls (`fetchGoalProgressViews`) over a REAL
// sqlite store, and its status asserted.
//
// A real store rather than the route tests' `FakeStore`: the seed writes through
// `putSet` / `reharvestExercise` / `recalcBaseline`, and the baseline state
// those produce is exactly what decides `calibrating` against everything else.
// A fake that answered `getBaseline: () => undefined` would pass this file while
// the command previewed one status for all six names.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { CAPTURE_SCENARIOS } from '../../docs/capture-shots.js';
import {
  GOAL_PREVIEW_COMPANIONS,
  GOAL_PREVIEW_EXERCISE,
  GOAL_PREVIEW_STATES,
  PREVIEW_PAGES,
  acceptedBandOf,
  goalPreviewState,
  previewWeightLbs,
  seedGoalPreview,
  type GoalPreviewState,
} from '../../docs/preview-seeds.js';
import { LOCAL_USER_ID } from '../../store/sqlite-store.js';
import { readUnreviewed } from '../../analytics/session-review.js';
import { fetchGoalPriorityRows, fetchGoalProgressViews } from '../goal-progress-api.js';
import { primaryTarget, type GoalsPageData } from '../spa/goals/goals-model.js';
import { wholeBodyCards } from '../spa/goals/whole-body-cards.js';
import { readDerivationContext } from '../../tools/goal-derivation.js';
import type { GoalProgressView } from '../read-models/index.js';
import { openTestStore } from '../../store/__tests__/open-test-store.js';

// `now` feeds a whole-body target's startMeasuredAt as a raw day offset (preview-seeds.ts,
// seedWholeBodyGoal), not a calendar-week-aligned one, so its meso week position flips with
// the real weekday the suite runs on; freeze it to the weekday this fixture was written against.
const PREVIEW_NOW = new Date('2026-09-27T12:00:00.000Z');
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(PREVIEW_NOW);
});

const scratchDirs: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  while (scratchDirs.length > 0) {
    rmSync(scratchDirs.pop()!, { recursive: true, force: true });
  }
});

// Views are plain data and never mutated; one seed per state and clock serves every test.
const viewCache = new Map<string, GoalProgressView>();

/** Seed one state into a throwaway store and project it exactly as the route does. */
async function viewFor(state: GoalPreviewState): Promise<GoalProgressView> {
  const key = `${state.name}@${Date.now()}`;
  const cached = viewCache.get(key);
  if (cached) return cached;
  const dir = mkdtempSync(join(tmpdir(), 'vmcp-preview-seeds-'));
  scratchDirs.push(dir);
  const store = openTestStore({ path: join(dir, 'preview.sqlite') });
  try {
    const now = new Date();
    await seedGoalPreview(store, state, now);
    const priorities = await store.listPriorities(LOCAL_USER_ID);
    expect(priorities).toHaveLength(1);
    const views = await fetchGoalProgressViews(store, priorities[0]!, now);
    expect(views).toHaveLength(1);
    viewCache.set(key, views[0]!);
    return views[0]!;
  } finally {
    store.close();
  }
}

/** The newest reading the page draws — the one every status rule is judged on. */
function latestReading(view: GoalProgressView): number {
  const matched = view.actuals.filter((actual) => actual.matched);
  return matched[matched.length - 1]!.value;
}

describe('dashboard:preview goal states', () => {
  for (const state of GOAL_PREVIEW_STATES) {
    it(`--state ${state.name} lands the read model in ${state.expectedStatus}`, async () => {
      const view = await viewFor(state);

      expect(view.status).toBe(state.expectedStatus);
      expect(view.committed).toBe(view.target.committedValue);
      expect(view.stretch).toBe(view.target.stretchValue);
    });
  }

  // The status names the verdict; where the newest reading sits against the
  // committed number is what a human opens the page to look at, so it is pinned too.
  it('puts the newest reading exactly on the committed target for hit_exact', async () => {
    const state = goalPreviewState('hit_exact');
    const view = await viewFor(state);

    expect(latestReading(view)).toBe(view.committed);
  });

  it('puts the newest reading past the committed target for beyond_goal', async () => {
    const state = goalPreviewState('beyond_goal');
    const view = await viewFor(state);

    expect(latestReading(view)).toBeGreaterThan(view.committed);
  });

  it('states what the calibrating seed still waits on, off a target stored cold (VW-444)', async () => {
    const view = await viewFor(goalPreviewState('calibrating'));

    expect(view.calibration).toMatchObject({
      sessionsNeeded: 1,
      blockedBy: 'sessions',
      targetBasis: 'execution_ramp',
      targetInfoLevel: 'cold',
    });
  });

  it('lands the two recalibration states on their page lines (VW-444 part 2)', async () => {
    const offered = await viewFor(goalPreviewState('recalibration_offered'));
    const declined = await viewFor(goalPreviewState('recalibration_declined'));

    expect(offered.recalibration).toEqual({ state: 'offered' });
    expect(declined.recalibration).toEqual({ state: 'kept_starting_ramp' });
  });

  it('keeps the ahead reading short of the committed target, so pace is what it shows', async () => {
    const view = await viewFor(goalPreviewState('ahead'));

    expect(latestReading(view)).toBeLessThan(view.committed);
  });

  it('keeps the newest reading under the committed target for on_track', async () => {
    const view = await viewFor(goalPreviewState('on_track'));

    expect(latestReading(view)).toBeLessThan(view.committed);
  });

  // VW-421: the target used to start a day AFTER the oldest seeded session, so
  // the first lift fell outside the block and the line began a week late.
  const blockLongStates = GOAL_PREVIEW_STATES.filter(
    (state) => state.weeklyLoadsLbs.length === state.targetStartWeeksAgo + 1,
  );
  for (const state of blockLongStates) {
    it(`draws the first lift of ${state.name} on week 1, where the band starts`, async () => {
      const view = await viewFor(state);

      const firstMatched = view.actuals.find((actual) => actual.matched);
      expect(firstMatched?.value).toBe(state.weeklyLoadsLbs[0]);
      expect(firstMatched?.weekIndex).toBe(1);
    });
  }

  // VW-422: the newest session is the current week's reading, never a week behind it.
  for (const state of GOAL_PREVIEW_STATES) {
    it(`gives the current week of ${state.name} a reading`, async () => {
      const view = await viewFor(state);

      const matched = view.actuals.filter((actual) => actual.matched);
      expect(matched[matched.length - 1]?.weekIndex).toBe(view.mesoMilestone.currentWeek);
    });
  }

  // The newest session has to share `now`'s calendar week, even seconds after it turned.
  it('keeps every state on its status and its current-week reading just past Monday midnight UTC', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-09-14T00:00:30.000Z'));
    try {
      for (const state of GOAL_PREVIEW_STATES) {
        const view = await viewFor(state);

        const matched = view.actuals.filter((actual) => actual.matched);
        expect(view.status, state.name).toBe(state.expectedStatus);
        expect(matched[matched.length - 1]?.weekIndex, state.name).toBe(
          view.mesoMilestone.currentWeek,
        );
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects a state nobody defined, naming the ones that exist', () => {
    expect(() => goalPreviewState('nearly')).toThrow(/unknown --state nearly; known: calibrating/);
  });
});

describe('dashboard:preview pages', () => {
  it('opens a hash route on the dashboard SPA for every page', () => {
    for (const page of PREVIEW_PAGES) {
      expect(page.route).toMatch(/^\/app#\//);
    }
  });

  it('names goals, summary and weight as the pages that seed their own store', () => {
    const seeded = PREVIEW_PAGES.filter((page) => page.captureScenario === null);

    expect(seeded.map((page) => page.name)).toEqual(['goals', 'summary', 'weight']);
  });

  it('reuses a capture scenario that still exists for every other page', () => {
    const known = new Set(CAPTURE_SCENARIOS.map((scenario) => scenario.name));

    for (const page of PREVIEW_PAGES) {
      if (page.captureScenario === null) continue;
      expect(known).toContain(page.captureScenario);
    }
  });
});

// VW-921: the CLI prints the lead's rollup status, read off the page's own payload with every
// companion and whole-body goal seeded beside it. The whole-body goals are declared most
// recently, so they list first: reading the first row printed their status under every name.
describe('dashboard:preview lead status as the command prints it (VW-921)', () => {
  // Every state on a mid-week clock; on the Monday boundary only the two whose status turns
  // on which week bucket the newest reading lands in (a falling trend, and a block's week 2).
  const mondayStates = ['behind', 'ahead'];
  const clocks = [
    ['a Monday just after midnight UTC', '2026-09-14T00:00:30.000Z', mondayStates],
    ['a Thursday midday UTC', '2026-10-15T12:00:00.000Z', GOAL_PREVIEW_STATES.map((s) => s.name)],
  ] as const;

  for (const [label, at, names] of clocks) {
    for (const state of GOAL_PREVIEW_STATES.filter((s) => names.includes(s.name))) {
      it(`prints ${state.expectedStatus} for --state ${state.name} on ${label}`, async () => {
        vi.setSystemTime(new Date(at));
        const dir = mkdtempSync(join(tmpdir(), 'vmcp-preview-seeds-'));
        scratchDirs.push(dir);
        const store = openTestStore({ path: join(dir, 'preview.sqlite') });
        try {
          const now = new Date();
          const report = await seedGoalPreview(store, state, now, {
            companions: true,
            wholeBody: true,
          });
          const rows = await fetchGoalPriorityRows(store, now);
          const lead = rows.find((row) => row.priority.id === report.priorityId);

          expect(lead?.rollup?.status).toBe(state.expectedStatus);
        } finally {
          store.close();
        }
      }, 30_000);
    }
  }
});

describe('dashboard:preview companion lifts (VW-467)', () => {
  it('seeds two accepted lifts beside the lead, which still lists first', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vmcp-preview-seeds-'));
    scratchDirs.push(dir);
    const store = openTestStore({ path: join(dir, 'preview.sqlite') });
    try {
      const now = new Date();
      await seedGoalPreview(store, goalPreviewState('on_track'), now, { companions: true });
      const priorities = await store.listPriorities(LOCAL_USER_ID);

      expect(priorities.map((p) => p.ref)).toEqual([
        GOAL_PREVIEW_EXERCISE.id,
        ...GOAL_PREVIEW_COMPANIONS.map((c) => c.exercise.id),
      ]);
      expect(priorities[0]!.level).toBe('specialize');
      for (const priority of priorities) {
        const views = await fetchGoalProgressViews(store, priority, now);
        expect(views).toHaveLength(1);
        // Derived like every seed: the stored numbers are the derivation's band ends.
        expect(views[0]!.committed).toBe(views[0]!.target.committedValue);
        expect(views[0]!.target.acceptedBy).toBe('user');
      }
      const lead = await fetchGoalProgressViews(store, priorities[0]!, now);
      expect(lead[0]!.status).toBe('on_track');

      // Each lift ramps at its own exercise class (VW-482): the isolation tricep extension's
      // band is the isolation one, not the chest press's upper-compound one.
      const tricep = priorities[2]!;
      const [tricepView] = await fetchGoalProgressViews(store, tricep, now);
      const context = await readDerivationContext({ store }, tricep);
      const start = tricepView!.target.startValue;
      expect(tricepView!.target.stretchValue).toBe(
        acceptedBandOf(context, start, 'ramp', tricep.ref).stretchValue,
      );
      expect(tricepView!.target.stretchValue).toBeLessThan(
        acceptedBandOf(context, start, 'ramp', GOAL_PREVIEW_EXERCISE.id).stretchValue,
      );
    } finally {
      store.close();
    }
  });
});

describe('dashboard:preview whole-body goals (VW-455)', () => {
  async function seededPage(
    stateName: string,
  ): Promise<{ data: GoalsPageData; wholeBody: string[] }> {
    const dir = mkdtempSync(join(tmpdir(), 'vmcp-preview-seeds-'));
    scratchDirs.push(dir);
    const store = openTestStore({ path: join(dir, 'preview.sqlite') });
    try {
      const now = new Date();
      const report = await seedGoalPreview(store, goalPreviewState(stateName), now, {
        wholeBody: true,
      });
      const rows = await fetchGoalPriorityRows(store, now);
      const progress: GoalsPageData['progress'] = {};
      for (const row of rows) {
        progress[row.priority.id] = await fetchGoalProgressViews(store, row.priority, now);
      }
      return { data: { priorities: rows, progress, mesocycle: null }, wholeBody: report.wholeBody };
    } finally {
      store.close();
    }
  }

  it('draws a cut with its rate and a session commitment beside the lead lift', async () => {
    const { data, wholeBody } = await seededPage('on_track');
    const cards = wholeBodyCards(data);

    expect(wholeBody).toEqual(['bodyweight', 'sessions_28d']);
    expect(primaryTarget(data)?.view.target.exerciseId).toBe(GOAL_PREVIEW_EXERCISE.id);
    expect(cards?.bodyweight).toMatchObject({
      direction: 'down',
      phase: { name: 'fat-loss' },
      latest: { value: previewWeightLbs(0) },
      week: { index: 3 },
    });
    expect(cards?.bodyweight?.rate?.observedPctPerWeek).toBeLessThan(0);
    expect(cards?.sessions?.committed).toBeGreaterThan(0);
    expect(cards?.sessions?.counted).toBeGreaterThan(0);
  });

  it('leaves the session goal out when the lifter had not trained yet when taking it on', async () => {
    const { data, wholeBody } = await seededPage('calibrating');

    expect(wholeBody).toEqual(['bodyweight']);
    expect(wholeBodyCards(data)?.sessions).toBeNull();
  });
});

describe('dashboard:preview --unreviewed (VW-514)', () => {
  it('leaves that many unmarked days for /api/goals to report, and the goal unchanged', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vmcp-preview-seeds-'));
    scratchDirs.push(dir);
    const store = openTestStore({ path: join(dir, 'preview.sqlite') });
    try {
      const now = new Date();
      const report = await seedGoalPreview(store, goalPreviewState('on_track'), now, {
        unreviewedDays: 3,
      });
      const [priority] = await store.listPriorities(LOCAL_USER_ID);
      const [view] = await fetchGoalProgressViews(store, priority!, now);

      expect(report.unreviewedDays).toBe(3);
      expect((await readUnreviewed(store)).unreviewedDays).toBe(3);
      expect(view?.status).toBe('on_track');
    } finally {
      store.close();
    }
  });
});
