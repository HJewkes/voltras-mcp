// Workouts made on practice units stay on the device, also once it is used with real units
// (VW-1304).

import { afterEach, beforeEach, expect, it } from 'vitest';

import { type SqlDriver } from '../../../store/driver.js';
import { openNodeDriver } from '../../../store/node-driver.js';
import { SqliteSessionStore } from '../../../store/sqlite-store.js';
import { type StoredSet } from '../../../store/types.js';
import { markedDocuments } from '../sync-state.js';
import { readSendable } from '../workout-reader.js';
import { workoutIds } from '../workout-store.js';

const AT = '2026-03-02T17:00:00.000Z';
const PRACTICE = { source: 'mock' } as const;
const LOGGED = { capture: 'logged' } as const;

let db: SqlDriver;
let store: SqliteSessionStore;

beforeEach(() => {
  db = openNodeDriver(':memory:');
  store = SqliteSessionStore.openOn(db, ':memory:');
});

afterEach(() => store.close());

/** What a start with real units does: the same rows, and a store that no longer marks them. */
function switchToRealUnits(): void {
  store = SqliteSessionStore.openOn(db, ':memory:');
}

async function train(id: string, ...sets: Partial<StoredSet>[]): Promise<void> {
  await store.putSession({ id, startedAt: AT });
  for (const [i, extra] of sets.entries()) {
    await store.putSet({
      ...{ id: `${id}-${i}`, sessionId: id, startedAt: AT, endedAt: AT, partial: false, reps: [] },
      ...extra,
    });
  }
  await store.putSession({ id, startedAt: AT, endedAt: AT });
}

const sendable = (): string[] => {
  const ids = workoutIds(db);
  const marked = markedDocuments(db, 'workout');
  const bodies = marked.filter((id) => readSendable(db, store, id) !== null);
  expect(bodies.sort()).toEqual([...ids].sort());
  return ids;
};

it('keeps every kind of practice workout here', async () => {
  store.markNewSessionsAsPractice();
  await train('usual', PRACTICE, PRACTICE);
  await train('no-sets');
  await train('by-hand', LOGGED);
  await train('one-deleted', PRACTICE, PRACTICE);
  db.exec(`DELETE FROM sets WHERE id = 'one-deleted-0'`);
  await train('all-deleted', PRACTICE);
  db.exec(`DELETE FROM sets WHERE session_id = 'all-deleted'`);
  await train('deleted', PRACTICE);
  db.exec(
    `DELETE FROM sets WHERE session_id = 'deleted'; DELETE FROM sessions WHERE id = 'deleted'`,
  );
  await store.transaction((tx) => tx.putSession({ id: 'in-tx', startedAt: AT, endedAt: AT }));

  switchToRealUnits();
  db.exec(`UPDATE sessions SET notes = 'edited later'`);
  await store.putSession({ id: 'no-sets', startedAt: AT, endedAt: AT, notes: 'stored again' });

  expect(sendable()).toEqual([]);
});

it('sends a workout that went on with a real unit after the switch', async () => {
  store.markNewSessionsAsPractice();
  await store.putSession({ id: 'both', startedAt: AT });
  switchToRealUnits();
  await train('both', {});

  expect(sendable()).toEqual(['both']);
});

it('sends what real units made, with no sets or with a deleted one', async () => {
  await train('no-sets');
  await train('by-hand', LOGGED);
  await train('deleted', {});
  db.exec(`DELETE FROM sessions WHERE id = 'deleted'`);

  expect(sendable().sort()).toEqual(['by-hand', 'deleted', 'no-sets']);
});
