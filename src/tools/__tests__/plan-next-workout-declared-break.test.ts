// plan.next_workout reads the lifter's declared break where the stored history shows none, and
// says so when recorded days were left out of the count (VW-1003).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { seedTrainingDay } from '../../__tests__/fixtures/training-day.js';
import type { ServerState } from '../../state/server-state.js';
import { openTestStore, type SessionStore } from '../../store/__tests__/open-test-store.js';

vi.mock('@voltras/node-sdk', () => {
  class FakeVoltraSDKError extends Error {
    readonly code: string;
    constructor(message: string, code: string) {
      super(message);
      this.code = code;
    }
  }
  return { VoltraSDKError: FakeVoltraSDKError };
});

const { registerPlanTools } = await import('../plan-tools.js');
const { CORE_TOOL_NAMES } = await import('../../tool-registry.js');

type Callback = (args: unknown) => Promise<{ content: { text: string }[]; isError?: boolean }>;

const FIRST_DAY_BACK = '2026-10-01';

let store: SessionStore;
let callbacks: Map<string, Callback>;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-03T12:00:00.000Z'));
  store = openTestStore();
  await store.putTrainingProgram({
    id: 'empty',
    name: 'Empty',
    createdAt: '2026-05-18T12:00:00.000Z',
  });
  const state = {
    config: { adapter: 'node' },
    store,
    exercises: { getById: () => undefined },
  } as unknown as ServerState;
  callbacks = new Map();
  const placeholders = new Map(
    CORE_TOOL_NAMES.filter((name) => name.startsWith('plan.')).map((name) => [
      name,
      { update: (u: { callback: Callback }) => callbacks.set(name, u.callback), remove: () => {} },
    ]),
  );
  registerPlanTools({} as never, state, placeholders as never);
});

afterEach(async () => {
  vi.useRealTimers();
  await store.close();
});

async function reEntry(): Promise<Record<string, unknown>> {
  const result = await callbacks.get('plan.next_workout')!({ programId: 'empty' });
  expect(result.isError, result.content[0].text).not.toBe(true);
  return (JSON.parse(result.content[0].text) as { reEntry: Record<string, unknown> }).reEntry;
}

async function declareBreak(returnBreakMonths: number): Promise<void> {
  await store.putTrainingProfile({
    userId: 'local',
    updatedAt: `${FIRST_DAY_BACK}T13:00:00.000Z`,
    returnBreakMonths,
  });
}

async function seedSession(id: string, day: string, kind?: 'test'): Promise<void> {
  const startedAt = `${day}T12:00:00.000Z`;
  await seedTrainingDay(store, { id, startedAt, endedAt: startedAt });
  if (kind !== undefined) await store.setSessionKind([id], kind);
}

describe('plan.next_workout with a declared long break', () => {
  it('reads returning in the long window after one training day and older test sessions', async () => {
    await declareBreak(24);
    await seedSession('s-bench-a', '2026-06-10', 'test');
    await seedSession('s-bench-b', '2026-08-20', 'test');
    await seedSession('s-back', FIRST_DAY_BACK);

    const read = await reEntry();

    expect(read).toMatchObject({
      phase: 'returning',
      daysSinceLastTrainingDay: 2,
      band: 'long',
      windowEndsOn: '2026-10-14',
      rule: { loadFactor: null, weeks: 2, noFailureSets: { value: true } },
    });
    expect(read).not.toHaveProperty('baselineSession');
  });

  it('points the first day back at the starting prescription', async () => {
    await declareBreak(24);
    await seedSession('s-back', FIRST_DAY_BACK);
    vi.setSystemTime(new Date(`${FIRST_DAY_BACK}T15:00:00.000Z`));

    const read = await reEntry();

    expect(read).toMatchObject({
      phase: 'returning',
      band: 'long',
      baselineSession: null,
      startFrom: 'profile.get_starting_prescription',
    });
  });

  it('reads in_gap in the long band with no training day stored', async () => {
    await declareBreak(24);

    const read = await reEntry();

    expect(read).toMatchObject({ phase: 'in_gap', band: 'long', windowEndsOn: '2026-10-16' });
  });
});

describe('plan.next_workout with only a past break on the profile', () => {
  it('reads a new lifter who trained steadily since that break as training', async () => {
    await store.putTrainingProfile({
      userId: 'local',
      updatedAt: `${FIRST_DAY_BACK}T13:00:00.000Z`,
      declaredTier: 'intermediate',
      lastBreakMonths: 24,
    });
    await seedSession('s-first', FIRST_DAY_BACK);

    expect(await reEntry()).toEqual({ phase: 'training', daysSinceLastTrainingDay: 2 });
  });
});

describe('plan.next_workout with no training day stored', () => {
  it('names the uncounted test and unreviewed days and the review list', async () => {
    await seedSession('s-bench-a', '2026-06-10', 'test');
    await seedSession('s-bench-b', '2026-08-20', 'test');
    await store.putSession({ id: 's-unmarked', startedAt: '2026-09-01T12:00:00.000Z' });
    await store.putSet({
      id: 's-unmarked-work',
      sessionId: 's-unmarked',
      startedAt: '2026-09-01T12:00:00.000Z',
      endedAt: '2026-09-01T12:01:00.000Z',
      partial: false,
      reps: [],
    });

    const read = await reEntry();

    expect(read).toEqual({
      phase: 'no_history',
      daysSinceLastTrainingDay: null,
      uncountedHistory: { days: 3, reviewWith: 'session.review_list' },
    });
  });

  it('stays a plain no_history when nothing at all is recorded', async () => {
    expect(await reEntry()).toEqual({ phase: 'no_history', daysSinceLastTrainingDay: null });
  });
});
