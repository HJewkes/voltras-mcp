// The v50 -> v51 step: `sets.purpose_stated` (VW-1053). Every set stored before it reads as
// not stated, so a report rendered from an old session lists exactly what it listed before.
// Every id, lift and load here is invented.
//
// MUTATION CONTROL. A migration that back-fills `purpose_stated = 1` on old 'working' rows
// fails "keeps an old session's report unchanged"; a row mapping that drops the column fails
// "stores and reads back a stated purpose".

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { ServerState } from '../../state/server-state.js';
import { buildSessionResults } from '../../tools/report-tools.js';
import { openTestStore, type SessionStore } from './open-test-store.js';
import type { StoredSet } from '../types.js';

const AT = '2026-10-05T12:00:00.000Z';
const SESSION_ID = 'sess-old';
const EXERCISE_ID = 'synthetic-row';

function oldSet(id: string, weightLbs: number, reps: number): StoredSet {
  return {
    id,
    sessionId: SESSION_ID,
    startedAt: AT,
    endedAt: AT,
    partial: false,
    weightLbs,
    exerciseId: EXERCISE_ID,
    firmwareRepCount: reps,
    reps: [],
  };
}

const OLD_SETS = [oldSet('s1', 32, 10), oldSet('s2', 48, 8), oldSet('s3', 120, 6)];

let dir: string;
let path: string;

/** A session written by today's store, then the file put back into v50 shape. */
async function seedV50Store(): Promise<void> {
  const store = openTestStore({ path });
  await store.putSession({ id: SESSION_ID, startedAt: AT, endedAt: AT, kind: 'training' });
  for (const set of OLD_SETS) await store.putSet(set);
  await store.close();
  const db = new DatabaseSync(path);
  db.exec('ALTER TABLE sets DROP COLUMN purpose_stated');
  db.exec('PRAGMA user_version = 50');
  db.close();
}

function userVersion(): number {
  const db = new DatabaseSync(path);
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number };
  db.close();
  return row.user_version;
}

function reportState(store: SessionStore): ServerState {
  return {
    config: { adapter: 'node' },
    store,
    exercises: { getById: (id: string) => ({ id, name: 'Synthetic Row' }) },
  } as unknown as ServerState;
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'vmcp-v51-'));
  path = join(dir, 'store.sqlite');
  await seedV50Store();
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('v50 -> v51 migration', () => {
  it("keeps an old session's report unchanged, its sets read as not stated", async () => {
    const store = openTestStore({ path });
    const sets = await store.getSetsForSession(SESSION_ID);
    const results = await buildSessionResults(reportState(store), SESSION_ID);
    await store.close();

    expect(userVersion()).toBe(55);
    expect(sets.map((set) => set.purposeStated)).toEqual([undefined, undefined, undefined]);
    expect(results.exercises[0]?.result).toBe('120 lb x 6');
  });

  it('stores and reads back a stated purpose on the migrated store', async () => {
    const store = openTestStore({ path });
    const later = '2026-10-05T12:10:00.000Z';
    await store.putSet({
      ...oldSet('s4', 70, 10),
      startedAt: later,
      endedAt: later,
      purposeStated: true,
    });
    const [stated] = (await store.getSetsForSession(SESSION_ID)).filter((s) => s.id === 's4');
    const results = await buildSessionResults(reportState(store), SESSION_ID);
    await store.close();

    expect(stated?.purposeStated).toBe(true);
    expect(results.exercises[0]?.result).toBe('120 lb x 6\n70 lb x 10');
  });

  it('refuses a purpose_stated value other than 1', async () => {
    await openTestStore({ path }).close();
    const db = new DatabaseSync(path);

    expect(() => db.prepare(`UPDATE sets SET purpose_stated = 2 WHERE id = 's1'`).run()).toThrow(
      /CHECK/,
    );
    db.close();
  });
});
