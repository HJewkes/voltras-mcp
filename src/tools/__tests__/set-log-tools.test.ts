// `set.log` and `set.log_undo` (VW-1039), run west of UTC: a free-weight set goes into one session
// per LOCAL day, so two logs either side of UTC midnight on one local evening share a session.
// Every lifter and load here is invented.

const ORIGINAL_TZ = process.env.TZ;
process.env.TZ = 'America/Los_Angeles';

import { setCatalog } from '@voltras/workout-analytics';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { seedTrainingDay } from '../../__tests__/fixtures/training-day.js';
import { readTrainingDays } from '../../analytics/training-days.js';
import { ExerciseService } from '../../exercises/exercise-service.js';
import { HISTORY_SEED_EXERCISES } from '../../exercises/history-seed-catalog.js';
import { SEED_CABLE_EXERCISES } from '../../exercises/seed-catalog.js';
import type { ServerState } from '../../state/server-state.js';
import { openTestStore, type SessionStore } from '../../store/__tests__/open-test-store.js';
import { CORE_TOOL_NAMES } from '../../tool-registry.js';
import { NO_RELEASE_SAFETY, registerSetLogTools } from '../set-log-tools.js';

type Callback = (args: unknown) => Promise<{ content: { text: string }[]; isError?: boolean }>;
type Result = Record<string, unknown> & { isError?: boolean };

const GUEST = 'Jordan';
/** 3pm on 2026-12-21 in Los Angeles: 23:00 UTC, still the 21st in UTC. */
const AFTERNOON = '2026-12-21T23:00:00.000Z';
/** 5pm the same local evening: already the 22nd in UTC. */
const EVENING = '2026-12-22T01:00:00.000Z';
const NEXT_LOCAL_DAY = '2026-12-22T18:00:00.000Z';
const BENCH = { exerciseId: 'barbell-bench-press', weightLbs: 135, reps: 8, rir: 3 };

let store: SessionStore;
let callbacks: Map<string, Callback>;
let liveSession: { sessionId: string; lifter?: string } | undefined;

function registerTools(): void {
  const live = {
    get session() {
      return liveSession;
    },
    set: undefined,
  };
  const state = {
    store,
    exercises: new ExerciseService(),
    slots: new Map([['primary', { slotId: 'primary', live }]]),
  } as unknown as ServerState;
  callbacks = new Map();
  const placeholders = new Map(
    CORE_TOOL_NAMES.map((name) => [
      name,
      { update: (u: { callback: Callback }) => callbacks.set(name, u.callback) },
    ]),
  );
  registerSetLogTools({} as never, state, placeholders as never);
}

async function call(name: string, args: unknown): Promise<Result> {
  const result = await callbacks.get(name)!(args);
  return { isError: result.isError, ...(JSON.parse(result.content[0]!.text) as object) };
}

async function logAt(at: string, args: unknown): Promise<Result> {
  vi.setSystemTime(new Date(at));
  return call('set.log', args);
}

beforeAll(() => {
  setCatalog([...SEED_CABLE_EXERCISES, ...HISTORY_SEED_EXERCISES]);
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(AFTERNOON));
  store = openTestStore();
  liveSession = undefined;
  registerTools();
});

afterEach(async () => {
  vi.useRealTimers();
  await store.close();
});

afterAll(() => {
  if (ORIGINAL_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = ORIGINAL_TZ;
});

describe('the zone this file runs in', () => {
  it('puts both log instants on one local day and two UTC days', () => {
    expect(new Date(AFTERNOON).getDate()).toBe(21);
    expect(new Date(EVENING).getDate()).toBe(21);
    expect(EVENING.slice(0, 10)).toBe('2026-12-22');
  });
});

describe('set.log refuses a lift the device measures', () => {
  it.each(['cable-chest-press', 'vts-bench-press'])('refuses %s and stores nothing', async (id) => {
    const result = await call('set.log', { ...BENCH, exerciseId: id });

    expect(result).toMatchObject({ isError: true, code: 'DEVICE_EXERCISE' });
    expect(await store.listSessions({ kind: 'any' })).toEqual([]);
  });

  it('refuses an id the catalog does not hold', async () => {
    const result = await call('set.log', { ...BENCH, exerciseId: 'made-up-lift' });

    expect(result).toMatchObject({ isError: true, code: 'EXERCISE_NOT_FOUND' });
  });
});

describe('set.log stores a reported set', () => {
  it('stores the stated reps and reps in reserve as a logged set and reads it back', async () => {
    const result = await call('set.log', BENCH);

    expect(result.readBack).toBe('Logged: Barbell Bench Press, 135 for 8, 3 in reserve.');
    const stored = await store.getSet(result.setId as string);
    expect(stored).toMatchObject({
      capture: 'logged',
      loggedReps: 8,
      statedRir: 3,
      loadBasis: 'bar_and_plates',
      weightLbs: 135,
      kind: 'training',
    });
    expect(stored?.lifter).toBeUndefined();
  });

  it('files two logs on one local evening into one session, though UTC splits the day', async () => {
    const first = await logAt(AFTERNOON, BENCH);
    const second = await logAt(EVENING, { ...BENCH, reps: 7 });

    expect(second.sessionId).toBe(first.sessionId);
    const session = await store.getSession(first.sessionId as string);
    expect(session).toMatchObject({
      exerciseName: 'Free weights',
      kind: 'training',
      startedAt: AFTERNOON,
      endedAt: EVENING,
    });
    expect(session?.exerciseId).toBeUndefined();
  });

  it('opens a new session on the next local day', async () => {
    const first = await logAt(AFTERNOON, BENCH);
    const next = await logAt(NEXT_LOCAL_DAY, BENCH);

    expect(next.sessionId).not.toBe(first.sessionId);
  });

  it('makes the local day a training day', async () => {
    await logAt(EVENING, BENCH);

    expect(await readTrainingDays(store, EVENING)).toEqual(['2026-12-21']);
  });

  it('says the no-release safety line on the first log of the day only', async () => {
    const first = await logAt(AFTERNOON, BENCH);
    const second = await logAt(EVENING, BENCH);

    expect(first.safety).toBe(NO_RELEASE_SAFETY);
    expect(second.safety).toBeUndefined();
  });

  it('stores the set inside a return window and names the window end', async () => {
    await seedTrainingDay(store, {
      id: 'before-break',
      startedAt: '2026-10-22T18:00:00.000Z',
      endedAt: '2026-10-22T19:00:00.000Z',
    });

    const result = await call('set.log', BENCH);

    expect(result.isError).toBeUndefined();
    expect(result.returnWindowEndsOn).toBe('2027-01-03');
    expect(await store.getSet(result.setId as string)).toBeDefined();
  });

  it('reports no window when the lifter has been training', async () => {
    await seedTrainingDay(store, {
      id: 'recent',
      startedAt: '2026-12-19T18:00:00.000Z',
      endedAt: '2026-12-19T19:00:00.000Z',
    });

    const result = await call('set.log', BENCH);

    expect(result.returnWindowEndsOn).toBeNull();
  });

  it('leaves an open Voltra session untouched', async () => {
    await store.putSession({ id: 'voltra', startedAt: AFTERNOON, kind: 'training' });
    liveSession = { sessionId: 'voltra' };

    const result = await call('set.log', BENCH);

    expect(result.sessionId).not.toBe('voltra');
    expect(await store.getSetsForSession('voltra')).toEqual([]);
    expect((await store.getSession('voltra'))?.endedAt).toBeUndefined();
  });
});

describe('load basis', () => {
  it('logs a dumbbell pair per hand and reads it back that way', async () => {
    const result = await call('set.log', {
      exerciseId: 'dumbbell-bench-press',
      weightLbs: 45,
      reps: 10,
    });

    expect(result.loadBasis).toBe('dumbbell_each');
    expect(result.readBack).toBe('Logged: Dumbbell Bench Press, 45 each hand for 10.');
  });

  it('gives a one-dumbbell lift no per-hand basis, and refuses one', async () => {
    const goblet = await call('set.log', {
      exerciseId: 'dumbbell-goblet-squat',
      weightLbs: 60,
      reps: 12,
    });
    const refused = await call('set.log', {
      exerciseId: 'dumbbell-one-arm-row',
      weightLbs: 55,
      reps: 10,
      loadBasis: 'dumbbell_each',
    });

    expect(goblet.loadBasis).toBeNull();
    expect(refused).toMatchObject({ isError: true, code: 'INVALID_INPUT' });
  });
});

describe('a guest', () => {
  it("lands a log during a guest's Voltra session on the guest, never the owner", async () => {
    liveSession = { sessionId: 'guest-voltra', lifter: GUEST };

    const result = await call('set.log', BENCH);

    expect(result.lifter).toBe(GUEST);
    expect((await store.getSet(result.setId as string))?.lifter).toBe(GUEST);
    expect((await store.getSession(result.sessionId as string))?.lifter).toBe(GUEST);
    expect(await readTrainingDays(store, AFTERNOON)).toEqual([]);
    expect(await readTrainingDays(store, AFTERNOON, { lifter: GUEST })).toEqual(['2026-12-21']);
  });

  it("keeps a guest's day session apart from the owner's", async () => {
    const owner = await call('set.log', BENCH);
    const guest = await call('set.log', { ...BENCH, lifter: GUEST });

    expect(guest.sessionId).not.toBe(owner.sessionId);
  });

  it("never undoes the guest's set from the owner's undo", async () => {
    const guest = await call('set.log', { ...BENCH, lifter: GUEST });

    const undo = await call('set.log_undo', {});

    expect(undo).toMatchObject({ isError: true, code: 'NOTHING_TO_UNDO' });
    expect(await store.getSet(guest.setId as string)).toBeDefined();
  });
});

describe('set.log_undo', () => {
  it('removes the last logged set only', async () => {
    const first = await logAt(AFTERNOON, BENCH);
    const second = await logAt(EVENING, { ...BENCH, reps: 6 });

    const undo = await call('set.log_undo', {});

    expect(undo).toMatchObject({
      removedSetId: second.setId,
      readBack: 'Removed: Barbell Bench Press, 135 for 6, 3 in reserve.',
      dayRemoved: false,
    });
    expect(await store.getSet(first.setId as string)).toBeDefined();
    expect((await store.getSession(first.sessionId as string))?.endedAt).toBe(AFTERNOON);
  });

  it('never removes a device set, even one recorded after the last log', async () => {
    const logged = await logAt(AFTERNOON, BENCH);
    await seedTrainingDay(store, {
      id: 'voltra',
      startedAt: EVENING,
      endedAt: EVENING,
      exerciseId: 'cable-chest-press',
    });

    const undo = await call('set.log_undo', {});
    const again = await call('set.log_undo', {});

    expect(undo.removedSetId).toBe(logged.setId);
    expect(again).toMatchObject({ isError: true, code: 'NOTHING_TO_UNDO' });
    expect(await store.getSet('voltra-work')).toBeDefined();
  });

  it('leaves a device set in place when the store is asked to delete it as logged', async () => {
    await seedTrainingDay(store, { id: 'voltra', startedAt: AFTERNOON, endedAt: AFTERNOON });

    const removal = await store.deleteLoggedSet('voltra-work');

    expect(removal).toBeUndefined();
    expect(await store.getSet('voltra-work')).toBeDefined();
  });

  it('removes an emptied day, which then is not a training day', async () => {
    const logged = await call('set.log', BENCH);

    const undo = await call('set.log_undo', {});

    expect(undo.dayRemoved).toBe(true);
    expect(await store.getSession(logged.sessionId as string)).toBeUndefined();
    expect(await readTrainingDays(store, AFTERNOON)).toEqual([]);
  });
});
