// `set.update { rir }` (VW-499): which sets take a report, and that the last one counts.
// Every value is synthetic.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DatabaseSync } from 'node:sqlite';

import type { ServerState } from '../../state/server-state.js';
import { openSqliteTestStore } from '../../store/__tests__/open-test-store.js';
import type { SqliteSessionStore } from '../../store/sqlite-store.js';
import { LOCAL_USER_ID, type StoredSet } from '../../store/types.js';
import { registerSetTools } from '../set-tools.js';

vi.mock('@voltras/node-sdk', () => ({
  VoltraSDKError: class extends Error {},
  TrainingMode: { Idle: 0, WeightTraining: 1 },
  TrainingModeNames: { 0: 'Idle', 1: 'WeightTraining' },
}));

const AT = '2026-09-20T18:00:00.000Z';
let store: SqliteSessionStore;

beforeEach(async () => {
  store = openSqliteTestStore();
  await store.putSession({ id: 'sess-1', startedAt: AT, kind: 'training' });
});
afterEach(() => store.close());

async function seed(overrides: Partial<StoredSet> = {}): Promise<void> {
  await store.putSet({
    id: 'set-1',
    sessionId: 'sess-1',
    userId: LOCAL_USER_ID,
    exerciseId: 'row',
    startedAt: AT,
    endedAt: AT,
    partial: false,
    setPurpose: 'working',
    weightLbs: 100,
    reps: [],
    ...overrides,
  });
}

async function update(args: object, openSetId?: string) {
  let callback: ((args: unknown) => Promise<unknown>) | undefined;
  const tool = { update: (u: { callback: typeof callback }) => (callback = u.callback) };
  const other = { update: () => undefined };
  const placeholders = { get: (name: string) => (name === 'set.update' ? tool : other) };
  const live = { set: openSetId === undefined ? undefined : { setId: openSetId } };
  const state = { store, slots: new Map([['primary', { live }]]) } as unknown as ServerState;
  registerSetTools({} as never, state, placeholders as never);
  const result = (await callback!({ setId: 'set-1', ...args })) as {
    isError?: boolean;
    content: { text: string }[];
  };
  return { isError: result.isError === true, text: result.content[0].text };
}

const db = (): DatabaseSync => (store as unknown as { db: DatabaseSync }).db;

function storedReports(): unknown[] {
  return db()
    .prepare('SELECT self_reported_rir AS rir, source FROM failure_anchors')
    .all()
    .map((row) => ({ ...row }));
}

describe('set.update { rir }', () => {
  it('stores the report on a closed working set, and a second one replaces it', async () => {
    await seed();

    const first = await update({ rir: 3 });
    await update({ rir: 0 });

    expect(JSON.parse(first.text)).toMatchObject({ setId: 'set-1', rir: 3 });
    expect(storedReports()).toEqual([{ rir: 0, source: 'harvested' }]);
  });

  it('clears the report with null, and the set reads as never answered', async () => {
    await seed();
    await update({ rir: 3 });

    const cleared = await update({ rir: null });

    expect(JSON.parse(cleared.text)).toMatchObject({ setId: 'set-1', rir: null });
    expect(storedReports()).toEqual([]);
    expect(await store.getReportedRir('set-1')).toBeUndefined();
  });

  it('does not bring a cleared report back when the set is harvested again', async () => {
    await seed();
    await update({ rir: 3 });
    db().exec(
      `INSERT INTO failure_anchors SELECT 'older', user_id, set_id, exercise_id, setup_id, side,
         lifter, observed_at, source, terminal_velocity_mps, load_lbs, rep_count,
         set_index_in_session, session_position_sec, filter_inputs_json, 'abort', 'older-filter',
         self_reported_rir FROM failure_anchors`,
    );

    await update({ rir: null });
    await store.harvestFailureAnchor((await store.getSet('set-1'))!);

    expect(await store.getReportedRir('set-1')).toBeUndefined();
  });

  it('keeps "4 or more" out of the rows the fit reads, and replaces an exact count', async () => {
    await seed();
    await update({ rir: 2 });

    await update({ rir: '4+' });

    expect(storedReports()).toEqual([]);
    expect(await store.getReportedRir('set-1')).toBe('4+');

    await update({ rir: 1 });
    expect(await store.getReportedRir('set-1')).toBe(1);
    expect(await store.getSelfReportsForSession('sess-1')).toEqual([]);
  });

  it('keeps the report when a later call only corrects the lifter', async () => {
    await seed();
    await update({ rir: 3 });

    await update({ lifter: 'Jordan' });

    expect(storedReports()).toEqual([{ rir: 3, source: 'harvested' }]);
  });

  it.each([
    ['a warm-up set', { setPurpose: 'warmup' as const }, 'rir is for working sets'],
    ['a set logged with no device', { capture: 'logged' as const, loggedReps: 8 }, 'set.log'],
    ['a set with no exercise', { exerciseId: undefined }, 'names no exercise'],
  ])('refuses %s and changes nothing else', async (_name, overrides, message) => {
    await seed(overrides);

    const result = await update({ rir: 2, lifter: 'Jordan' });

    expect(result.isError).toBe(true);
    expect(result.text).toContain(message);
    expect(storedReports()).toEqual([]);
    expect((await store.getSet('set-1'))?.lifter).toBeUndefined();
  });

  it('refuses a set that is still open', async () => {
    const result = await update({ rir: 2 }, 'set-1');

    expect(result.isError).toBe(true);
    expect(result.text).toContain('still open');
  });

  it.each([-1, 11, 2.5, '2', '5+'])('refuses %s as a value', async (rir) => {
    await seed();

    const result = await update({ rir });

    expect(result.isError).toBe(true);
    expect(storedReports()).toEqual([]);
  });
});
