// One next load, three places (VW-1212): the tool, the session summary and the weekly report give
// the same number for a lift on its way back from a break. A higher number on one of them would
// be more than the tool offers. Every load here is invented.
//
// MUTATION CONTROL: see the sibling `.mutations.json`.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ServerState } from '../../state/server-state.js';
import { openTestStore, type SessionStore } from '../../store/__tests__/open-test-store.js';
import { LOCAL_USER_ID } from '../../store/types.js';
import {
  seedPlan,
  suggestProgressionOn,
  toppedOutSet,
} from '../../tools/__tests__/fixtures/stale-basis.js';
import { buildSessionSummary } from '../read-models/session-summary.js';
import type { SessionSummaryExercise } from '../read-models/session-summary-view.js';
import { nextLoad } from '../../ui/summary/session-summary-model.js';

vi.mock('@voltras/node-sdk', () => ({
  VoltraSDKError: class extends Error {},
  TrainingMode: {},
  TrainingModeNames: {},
}));

const { buildWeeklyReport } = await import('../../tools/report-tools.js');
const { suggestNextLoad } = await import('../../tools/plan-tools.js');

const LIFT = 'bench-press';
const OTHER = 'seated-row';
const OLD_LBS = 150;
const TODAY = '2026-03-20';

let store: SessionStore;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(`${TODAY}T18:00:00.000Z`));
  store = openTestStore();
  await seedPlan(store);
});

afterEach(async () => {
  vi.useRealTimers();
  await store.close();
});

/** One topped-out working set, which earns a step up on its own. */
async function trained(day: string, weightLbs: number | null, exerciseId = LIFT): Promise<string> {
  const id = `${day}-${exerciseId}`;
  const startedAt = `${day}T12:00:00.000Z`;
  await store.putSession({ kind: 'training', id, startedAt, endedAt: startedAt, exerciseId });
  const set = toppedOutSet(1, { startedAt, weightLbs });
  const reps = set.reps.map((rep, index) => ({ ...rep, id: `${id}-${index}`, setId: id }));
  await store.putSet({ ...set, id, sessionId: id, exerciseId, reps, userId: LOCAL_USER_ID });
  return id;
}

async function onSummary(sessionId: string): Promise<SessionSummaryExercise> {
  const units = { store, exercises: { getById: () => undefined } };
  const summary = await buildSessionSummary({ store, units, nameOf: () => undefined }, sessionId);
  return summary!.exercises[0]!;
}

async function reportLine(to?: string): Promise<{ delta: number; text: string } | undefined> {
  const exercises = { getById: () => undefined };
  const config = { adapter: 'node' };
  const state = { store, exercises, config, slots: new Map() } as unknown as ServerState;
  const input = { format: 'json', ...(to === undefined ? {} : { to }) } as never;
  const report = await buildWeeklyReport(state, input);
  return report.progression.find((line) => line.exerciseId === LIFT);
}

async function inReport(to?: string): Promise<number | undefined> {
  return (await reportLine(to))?.delta;
}

/** The step each surface gives after the lift's last session. */
async function steps(sessionId: string): Promise<unknown[]> {
  const tool = await suggestProgressionOn(store)();
  return [tool.delta, (await onSummary(sessionId)).progression?.delta, await inReport()];
}

describe('a lift on its way back (VW-1212)', () => {
  it('steps up the same way on all three with no break in force', async () => {
    await trained('2026-03-14', OLD_LBS);
    const last = await trained('2026-03-18', OLD_LBS);

    expect(await steps(last)).toEqual([5, 5, 5]);
    expect(nextLoad(await onSummary(last))).toBe(OLD_LBS + 5);
  });

  it('holds at the window load on all three inside the return window', async () => {
    await trained('2025-12-15', OLD_LBS);
    const last = await trained('2026-03-16', 50);

    expect(await steps(last)).toEqual([0, 0, 0]);
    expect(nextLoad(await onSummary(last))).toBe(50);
    expect((await reportLine())?.text).toContain('held by the return from a break');
  });

  it.each([
    ['the last day of a medium break', '2025-09-19', 50],
    ['a long break', '2025-09-18', null],
  ])('gives the load the tool gives after %s', async (_, day, loadLbs) => {
    const last = await trained(day, OLD_LBS);
    const tool = await suggestProgressionOn(store)();

    expect((tool.reEntry as { loadLbs: number } | undefined)?.loadLbs ?? null).toBe(loadLbs);
    expect(nextLoad(await onSummary(last))).toBe(loadLbs);
  });

  it('says why there is no load after a long break, with no bare hold', async () => {
    const exercise = await onSummary(await trained('2025-09-18', OLD_LBS));

    expect(exercise.progression).toBeNull();
    expect(exercise.trainedSince).toBe(false);
    expect(exercise.progressionNote).toContain('more than six months');
  });

  it.each([
    ['a long break', '2025-09-18', OLD_LBS, {}],
    ["a guest's break with none recorded", '2026-01-10', null, { lifter: 'guest' }],
  ])('works out no load itself after %s', async (_, day, recorded, who) => {
    const [planned] = await store.getPlannedExercisesForTemplate('tmpl-1');
    const sessionId = await trained(day, recorded);
    const sets = await store.getSetsForSession(sessionId);
    const basis = { plannedExercise: planned!, sessionId, sets, tier: 'intermediate' as const };

    const next = await suggestNextLoad(store, { ...basis, ...who, plannedLbs: OLD_LBS });

    expect(next.loadLbs).toBeNull();
  });

  it('climbs back by the same ramp on all three', async () => {
    await trained('2025-12-01', OLD_LBS);
    for (const day of ['2026-02-28', '2026-03-05', '2026-03-10']) await trained(day, 50);
    const last = await trained('2026-03-17', 65);
    const [tool, summary, report] = await steps(last);

    expect(tool).toBeLessThan(5);
    expect([summary, report]).toEqual([tool, tool]);
  });

  it('climbs back the same way on all three when only this lift was left out', async () => {
    await trained('2026-01-20', OLD_LBS);
    for (let day = 21; day <= 31; day += 5) await trained(`2026-01-${day}`, 90, OTHER);
    for (const day of ['02-05', '02-12', '02-19', '02-26', '03-05', '03-12']) {
      await trained(`2026-${day}`, 90, OTHER);
    }
    const last = await trained('2026-03-17', 50);
    const [tool, summary, report] = await steps(last);

    expect(tool).not.toBe(5);
    expect([summary, report]).toEqual([tool, tool]);
    expect(nextLoad(await onSummary(last))).toBe(50 + (tool as number));
  });

  it('names no load when the light session recorded none, though the plan has one', async () => {
    const [planned] = await store.getPlannedExercisesForTemplate('tmpl-1');
    await store.putPlannedExercise({ ...planned!, targetWeightLbs: OLD_LBS });
    await trained('2025-12-15', OLD_LBS);
    const last = await trained('2026-03-16', null);

    expect(nextLoad(await onSummary(last))).toBeNull();
  });

  it('names no load for a lift first trained inside the return window, with none recorded', async () => {
    const [planned] = await store.getPlannedExercisesForTemplate('tmpl-1');
    await store.putPlannedExercise({ ...planned!, targetWeightLbs: OLD_LBS });
    await trained('2025-12-15', 90, OTHER);
    const last = await trained('2026-03-16', null);

    expect(nextLoad(await onSummary(last))).toBeNull();
  });

  it('steps from the plan when the session recorded no load and no break is in force', async () => {
    const [planned] = await store.getPlannedExercisesForTemplate('tmpl-1');
    await store.putPlannedExercise({ ...planned!, targetWeightLbs: OLD_LBS });
    const last = await trained('2026-03-18', null);

    expect(nextLoad(await onSummary(last))).toBe(OLD_LBS + 5);
  });
});

describe('a session the lift was trained after (VW-1212)', () => {
  it('names no next load on the summary or in an older report', async () => {
    const older = await trained('2026-03-05', OLD_LBS);
    await trained('2026-03-18', OLD_LBS + 5);

    const exercise = await onSummary(older);

    expect(exercise.progression).toBeNull();
    expect(exercise.progressionNote).toContain('trained this lift since');
    expect(exercise.trainedSince).toBe(true);
    expect(await inReport('2026-03-08T00:00:00.000Z')).toBeUndefined();
  });

  it('says so ahead of the plan, for a lift the current program no longer has', async () => {
    const older = await trained('2026-03-05', 90, OTHER);
    const newest = await trained('2026-03-18', 90, OTHER);

    expect((await onSummary(older)).trainedSince).toBe(true);
    const latest = await onSummary(newest);
    expect(latest.trainedSince).toBe(false);
    expect(latest.progressionNote).toContain('Not in your current program');
  });
});
