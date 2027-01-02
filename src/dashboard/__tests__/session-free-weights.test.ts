// A workout's summary shows the free-weight sets logged with it (VW-1177), read through the real
// store so the day, lifter and kind filters are the product's own. Run west of UTC, where a
// workout's local day and its UTC day differ.

const ORIGINAL_TZ = process.env.TZ;
process.env.TZ = 'America/Denver';

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildSessionSummary, resolveSummarySessionId } from '../read-models/session-summary.js';
import { openTestStore } from '../../store/__tests__/open-test-store.js';
import {
  LOCAL_USER_ID,
  LOGGED_DAY_SESSION_NAME,
  type StoredSession,
  type StoredSet,
} from '../../store/types.js';

const PRESS = 'dumbbell-shoulder-press';
const DAY = '2026-07-30';
const at = (time: string, day = DAY): string => new Date(`${day}T${time}:00.000Z`).toISOString();

afterAll(() => {
  if (ORIGINAL_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = ORIGINAL_TZ;
});

let store: ReturnType<typeof openTestStore>;
beforeEach(() => {
  store = openTestStore();
});
afterEach(() => store.close());

/** A cable workout with one set, from `start` to `end`. */
async function workout(
  id: string,
  start: string,
  end: string | undefined,
  overrides: Partial<StoredSession> = {},
): Promise<void> {
  await store.putSession({
    id,
    startedAt: at(start),
    ...(end === undefined ? {} : { endedAt: at(end) }),
    exerciseId: 'cable-row',
    exerciseName: 'Cable Row',
    kind: 'training',
    ...overrides,
  });
  await store.putSet({ ...row(id, 'cable-row', start), id: `${id}-set`, weightLbs: 100 });
}

const row = (sessionId: string, exerciseId: string, time: string): StoredSet => ({
  id: `${sessionId}-${exerciseId}-${time}`,
  sessionId,
  exerciseId,
  startedAt: at(time),
  endedAt: at(time),
  partial: false,
  setPurpose: 'working',
  userId: LOCAL_USER_ID,
  source: 'local',
  reps: [],
});

/** The day's free-weights session, one 35 lb press of ten reps at each time. */
async function logged(times: string[], overrides: Partial<StoredSession> = {}): Promise<void> {
  await store.putSession({
    id: 'logged',
    startedAt: at(times[0]!),
    endedAt: at(times.at(-1)!),
    exerciseName: LOGGED_DAY_SESSION_NAME,
    kind: 'training',
    ...overrides,
  });
  for (const time of times) {
    const set = { ...row('logged', PRESS, time), weightLbs: 35, loggedReps: 10 };
    await store.putSet({ ...set, capture: 'logged', loadBasis: 'dumbbell_each' });
  }
}

const summaryOf = (id: string): ReturnType<typeof buildSessionSummary> =>
  buildSessionSummary({ store, nameOf: (exerciseId) => exerciseId }, id);

/** How many logged press sets the page for `id` shows. */
async function pressSetsOn(id: string): Promise<number> {
  const summary = await summaryOf(id);
  return summary?.exercises.find((lift) => lift.exerciseId === PRESS)?.sets.length ?? 0;
}

describe('the free-weight lifts on a workout summary', () => {
  it('come after the lifts the device recorded', async () => {
    await workout('main', '10:00', '11:00');
    await logged(['10:20', '11:05']);

    const summary = await summaryOf('main');

    expect(summary?.session.id).toBe('main');
    expect(summary?.exercises.map((lift) => lift.exerciseId)).toEqual(['cable-row', PRESS]);
  });

  it('show only what the lifter said: no speed, verdict or next load', async () => {
    await workout('main', '10:00', '11:00');
    await logged(['11:05', '11:08']);

    const press = (await summaryOf('main'))?.exercises[1];

    expect(press).toMatchObject({ totalReps: 20, volumeLbs: 35 * 2 * 20, topWeightLbs: 35 });
    expect(press).toMatchObject({ verdict: null, progression: null, bestRepVelocity: null });
    for (const set of press?.sets ?? []) {
      expect(set).toMatchObject({ weightLbs: 35, repCount: 10, isPerHand: true });
      expect(set).toMatchObject({ velocityLossPct: null, repVelocities: [] });
    }
  });

  it('go to the workout they followed when a day holds two', async () => {
    await workout('morning', '07:00', '08:00');
    await workout('evening', '18:00', '19:00');
    await logged(['06:50', '08:10', '18:30', '19:05', '19:10']);

    expect(await pressSetsOn('morning')).toBe(2);
    expect(await pressSetsOn('evening')).toBe(3);
  });

  it('show on both halves of a workout two units recorded', async () => {
    await workout('left', '10:00', '11:00');
    await workout('right', '10:01', '11:01');
    await logged(['11:05']);

    expect(await pressSetsOn('left')).toBe(1);
    expect(await pressSetsOn('right')).toBe(1);
  });

  it('show on a workout that is still open', async () => {
    await workout('open', '10:00', undefined);
    await logged(['10:10']);

    expect(await pressSetsOn('open')).toBe(1);
  });

  it("leave out another day's sets and another lifter's", async () => {
    await workout('main', '10:00', '11:00');
    await workout('guest', '10:00', '11:00', { lifter: 'Sam' });
    await workout('day-before', '10:00', '11:00', {
      startedAt: at('10:00', '2026-07-29'),
      endedAt: at('11:00', '2026-07-29'),
    });
    await logged(['11:05']);

    expect(await pressSetsOn('main')).toBe(1);
    expect(await pressSetsOn('guest')).toBe(0);
    expect(await pressSetsOn('day-before')).toBe(0);
  });

  it('stay off a test session, which never claims them from a workout either', async () => {
    await workout('main', '10:00', '11:00');
    await workout('bench', '11:02', '11:04', { kind: 'test' });
    await logged(['11:05']);

    expect(await pressSetsOn('bench')).toBe(0);
    expect(await pressSetsOn('main')).toBe(1);
  });

  it('keep their own page, with every set of the day', async () => {
    await workout('main', '10:00', '11:00');
    await logged(['10:20', '11:05']);

    const summary = await summaryOf('logged');

    expect(summary?.exercises.map((lift) => lift.exerciseId)).toEqual([PRESS]);
    expect(summary?.exercises[0]?.sets).toHaveLength(2);
  });

  it('count an evening as one day, though UTC has turned over', async () => {
    const pastUtcMidnight = {
      startedAt: at('00:10', '2026-07-31'),
      endedAt: at('01:00', '2026-07-31'),
    };
    await workout('main', '23:00', '23:50', pastUtcMidnight);
    await logged(['23:55']);

    expect(await pressSetsOn('main')).toBe(1);
  });
});

describe('the latest summary after a hand-logged set', () => {
  it('stays on the workout, which shows the set', async () => {
    await workout('main', '10:00', '11:00');
    await logged(['11:05']);

    expect(await resolveSummarySessionId(store, 'latest')).toBe('main');
  });

  it('is the free-weights page on a day with no workout', async () => {
    await logged(['11:05']);

    expect(await resolveSummarySessionId(store, 'latest')).toBe('logged');
  });
});
