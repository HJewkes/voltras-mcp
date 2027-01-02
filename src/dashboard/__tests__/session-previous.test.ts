// The session before, per exercise, on the session summary (VW-930), over a real
// store: which rows count as training is SQL, so a fake would only test itself.
// All loads, times and ids are invented.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { pairRows, putRows, unitRow } from '../../store/__tests__/fixtures/bar-pairs.js';
import { openTestStore, type SessionStore } from '../../store/__tests__/open-test-store.js';
import { LOCAL_USER_ID, type StoredSet } from '../../store/types.js';
import { buildSessionSummary } from '../read-models/session-summary.js';
import type {
  SessionSummaryExercise,
  SessionSummaryPrevious,
} from '../read-models/session-summary-view.js';
import { lastSessionLine } from '../../ui/summary/session-summary-model.js';

const ROW = 'cable-row';

let store: SessionStore;
beforeEach(() => {
  store = openTestStore();
});
afterEach(() => store.close());

interface SessionSpec {
  id: string;
  day: string;
  kind?: 'training' | 'test';
  lifter?: string;
  loads?: readonly number[];
  purpose?: StoredSet['setPurpose'];
  /** The lifter named the purpose, rather than it being a default. */
  stated?: boolean;
}

/** One session of three rows of 10 reps, or one row per load given. */
async function putRowSession(spec: SessionSpec): Promise<void> {
  const at = (minute: number): string => `${spec.day}T10:0${minute}:00.000Z`;
  const lifter = spec.lifter === undefined ? {} : { lifter: spec.lifter };
  const kind = spec.kind === undefined ? {} : { kind: spec.kind };
  await store.putSession({ id: spec.id, startedAt: at(0), endedAt: at(9), ...lifter, ...kind });
  for (const [i, weightLbs] of (spec.loads ?? [100, 100, 100]).entries()) {
    const id = `${spec.id}-${i}`;
    const { side: _side, ...row } = unitRow({
      id,
      side: 'left',
      startedAt: at(i + 1),
      weightLbs,
      reps: 10,
      exerciseId: ROW,
    });
    await store.putSet({
      ...row,
      sessionId: spec.id,
      setPurpose: spec.purpose ?? 'working',
      ...(spec.stated === undefined ? {} : { purposeStated: spec.stated }),
      ...lifter,
      ...kind,
    });
  }
}

async function exerciseOn(sessionId: string): Promise<SessionSummaryExercise> {
  const summary = await buildSessionSummary({ store, nameOf: () => undefined }, sessionId);
  const [exercise] = summary?.exercises ?? [];
  if (exercise === undefined) throw new Error(`no exercise on ${sessionId}`);
  return exercise;
}

async function previousOf(sessionId: string): Promise<SessionSummaryPrevious | null> {
  return (await exerciseOn(sessionId)).previous;
}

const loadsOf = (previous: SessionSummaryPrevious | null): (number | null)[] | undefined =>
  previous?.sets.map((set) => set.weightLbs);

const training = (id: string, day: string, loads?: number[]): Promise<void> =>
  putRowSession({ id, day, kind: 'training', ...(loads === undefined ? {} : { loads }) });

describe('the session before, per exercise (VW-930)', () => {
  it('is null with no history', async () => {
    await training('today', '2026-07-10');

    expect(await previousOf('today')).toBeNull();
  });

  it('lists the working sets of the most recent earlier session, without its warm-up', async () => {
    await training('older', '2026-07-01', [80, 80]);
    await training('last', '2026-07-03', [50, 90, 90]);
    await training('today', '2026-07-10');

    const previous = await previousOf('today');

    expect(previous?.startedAt).toBe('2026-07-03T10:02:00.000Z');
    expect(previous?.sets.map((set) => [set.weightLbs, set.repCount])).toEqual([
      [90, 10],
      [90, 10],
    ]);
  });

  it('lists a lighter set the lifter stated as working, through to the line', async () => {
    const last = { id: 'last', day: '2026-07-03', kind: 'training', stated: true } as const;
    await putRowSession({ ...last, loads: [100, 100, 90] });
    await training('today', '2026-07-10');

    const exercise = await exerciseOn('today');

    expect(loadsOf(exercise.previous)).toEqual([100, 100, 90]);
    expect(lastSessionLine(exercise, 'lbs')).toBe('Last: 2×10 @ 100 lb · 1×10 @ 90 lb');
  });

  it('skips a test session', async () => {
    await training('last', '2026-07-01', [80]);
    await putRowSession({ id: 'bench', day: '2026-07-05', kind: 'test', loads: [200] });
    await training('today', '2026-07-10');

    expect(loadsOf(await previousOf('today'))).toEqual([80]);
  });

  it('skips a session nobody has reviewed', async () => {
    await training('last', '2026-07-01', [80]);
    await putRowSession({ id: 'unreviewed', day: '2026-07-05', loads: [200] });
    await training('today', '2026-07-10');

    expect(loadsOf(await previousOf('today'))).toEqual([80]);
  });

  it('never reads a later session into an older summary', async () => {
    await training('first', '2026-07-01', [80]);
    await training('middle', '2026-07-05', [90]);
    await training('latest', '2026-07-10', [100]);

    expect(loadsOf(await previousOf('middle'))).toEqual([80]);
    expect(await previousOf('first')).toBeNull();
  });

  it('looks past a session that held only warm-ups', async () => {
    await training('last', '2026-07-01', [80]);
    const warmups = { id: 'warm', day: '2026-07-05', loads: [40], purpose: 'warmup' } as const;
    await putRowSession({ ...warmups, kind: 'training' });
    await training('today', '2026-07-10');

    expect(loadsOf(await previousOf('today'))).toEqual([80]);
  });

  it('keeps a guest’s history and the owner’s apart', async () => {
    const guest = { kind: 'training', lifter: 'guest-a' } as const;
    await training('owner-last', '2026-07-01', [80]);
    await putRowSession({ ...guest, id: 'guest-last', day: '2026-07-02', loads: [30] });
    await training('owner-today', '2026-07-10');
    await putRowSession({ ...guest, id: 'guest-today', day: '2026-07-11' });

    expect(loadsOf(await previousOf('owner-today'))).toEqual([80]);
    expect(loadsOf(await previousOf('guest-today'))).toEqual([30]);
  });

  it('starts over at a new chapter, but not for a summary from before it', async () => {
    await training('first', '2026-07-01', [80]);
    await training('second', '2026-07-03', [90]);
    await training('today', '2026-07-10');
    await store.markExerciseChapter({
      userId: LOCAL_USER_ID,
      exerciseId: ROW,
      startedAt: '2026-07-06T00:00:00.000Z',
      declaredAt: '2026-07-06T00:00:00.000Z',
    });

    expect(await previousOf('today')).toBeNull();
    expect(loadsOf(await previousOf('second'))).toEqual([80]);
  });
});

describe('the session before, on two units (VW-930)', () => {
  it('reads a shared bar at the total of both units, whichever unit started first', async () => {
    const first = pairRows({ key: 'a', startedAt: '2026-07-01T10:00:00.000Z', coupling: 'rigid' });
    const [left, right] = pairRows({
      key: 'b',
      startedAt: '2026-07-01T10:05:00.000Z',
      coupling: 'rigid',
    });
    // One session per unit, with the other unit starting first on the second set.
    const second = [
      { ...left, sessionId: first[0].sessionId, startedAt: '2026-07-01T10:05:01.000Z' },
      { ...right, sessionId: first[1].sessionId },
    ];
    await putRows(store, first);
    for (const row of second) await store.putSet(row);
    await putRows(
      store,
      pairRows({ key: 'c', startedAt: '2026-07-08T10:00:00.000Z', coupling: 'rigid' }),
    );

    const previous = await previousOf('sess-c-L');

    expect(previous?.sets.map((set) => [set.weightLbs, set.repCount, set.isBarTotal])).toEqual([
      [80, 8, true],
      [80, 8, true],
    ]);
  });

  it('never takes the other unit’s half of today’s work as last time', async () => {
    const spec = { exerciseId: ROW, coupling: 'independent' } as const;
    const [left, right] = pairRows({ ...spec, key: 'a', startedAt: '2026-07-08T10:00:00.000Z' });
    await putRows(store, [left, { ...right, startedAt: '2026-07-08T10:00:20.000Z' }]);

    expect(await previousOf('sess-a-R')).toBeNull();
  });

  it('compares one unit with its own side of an independent pair', async () => {
    const spec = { exerciseId: ROW, coupling: 'independent' } as const;
    const before = { ...spec, key: 'a', startedAt: '2026-07-01T10:00:00.000Z' };
    await putRows(store, pairRows({ ...before, loads: [40, 45] }));
    await putRows(store, pairRows({ ...spec, key: 'b', startedAt: '2026-07-08T10:00:00.000Z' }));

    expect(loadsOf(await previousOf('sess-b-L'))).toEqual([40]);
    expect(loadsOf(await previousOf('sess-b-R'))).toEqual([45]);
  });
});
