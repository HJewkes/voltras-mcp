// The v56 -> v57 step: the tables sync will use, its triggers and the first marks (VW-1304).
// Every id and number is made up.
//
// MUTATION CONTROL: see `src/sync/workout/__tests__/triggers.test.mutations.json`.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { PLAN_TRIGGERS } from '../../sync/plan/triggers.js';
import { dropSyncTriggers } from '../../sync/triggers.js';
import { exportStore } from '../portable/export.js';
import { importStore } from '../portable/import.js';
import { stepBackToV55 } from '../step-back-v56.js';
import type { StoredSet } from '../types.js';
import { seedEveryTable, FIXTURE_SESSION_ID } from './fixtures/every-table-store.js';
import { openTestStore } from './open-test-store.js';

const START = '2026-03-02T17:00:00.000Z';
const END = '2026-03-02T18:00:00.000Z';

let dir: string;
let path: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'vmcp-v57-'));
  path = join(dir, 'store.sqlite');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function onDb<T>(read: (db: DatabaseSync) => T, file = path): T {
  const db = new DatabaseSync(file);
  try {
    return read(db);
  } finally {
    db.close();
  }
}

const rows = (sql: string, file = path): unknown[] =>
  onDb(
    (db) =>
      db
        .prepare(sql)
        .all()
        .map((row) => ({ ...row })),
    file,
  );

const syncTables = (db: DatabaseSync): string[] =>
  (
    db
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'sync_%'`)
      .all() as { name: string }[]
  ).map((row) => row.name);

/** Takes this build's store back to the shape v56 left. */
function makeV56(): void {
  onDb((db) => {
    dropSyncTriggers(db);
    for (const name of syncTables(db)) db.exec(`DROP TABLE ${name}`);
    db.exec('PRAGMA user_version = 56');
  });
}

const reopen = (): Promise<void> => openTestStore({ path }).close();
const marked = (): unknown[] =>
  rows(`SELECT doc_id, changes FROM sync_marks WHERE kind = 'workout' ORDER BY doc_id`);
const syncSchema = (): unknown[] =>
  rows(`SELECT type, name, sql FROM sqlite_master WHERE name LIKE '%sync_%' ORDER BY type, name`);

/** Everything the lifter recorded, which the step must leave as it was. */
const training = (): unknown[] =>
  ['sessions', 'sets', 'reps', 'program_assignments', 'failure_anchors', 'self_reports'].map(
    (table) => rows(`SELECT * FROM ${table} ORDER BY id`),
  );

function set(id: string, sessionId: string, source: StoredSet['source']): StoredSet {
  const at = { startedAt: START, endedAt: END };
  return { id, sessionId, ...at, partial: false, reps: [], ...(source ? { source } : {}) };
}

async function seedHistory(): Promise<void> {
  const store = openTestStore({ path });
  const finished = { startedAt: START, endedAt: END };
  await store.putSession({ id: 'trained', ...finished, kind: 'training' });
  await store.putSession({ id: 'bench-test', ...finished, kind: 'test' });
  await store.putSession({ id: 'no-sets', ...finished });
  await store.putSession({ id: 'practice', ...finished });
  await store.putSession({ id: 'mixed', ...finished });
  await store.putSession({ id: 'still-open', startedAt: START });
  await store.putSet(set('s1', 'trained', 'local'));
  await store.putSet(set('s2', 'bench-test', 'local'));
  await store.putSet(set('s3', 'practice', 'mock'));
  await store.putSet(set('s4', 'mixed', 'mock'));
  await store.putSet(set('s5', 'mixed', 'local'));
  await store.putSet(set('s6', 'still-open', 'local'));
  await store.close();
}

describe('v56 -> v57 migration (VW-1304)', () => {
  it('marks every finished workout once, except one done wholly on practice units', async () => {
    await seedHistory();
    makeV56();

    await reopen();
    const first = marked();
    await reopen();

    expect(first).toEqual(
      ['bench-test', 'mixed', 'no-sets', 'trained'].map((doc_id) => ({ doc_id, changes: 1 })),
    );
    expect(marked()).toEqual(first);
    expect(rows('PRAGMA user_version')).toEqual([{ user_version: 60 }]);
  });

  it('copies the plan links that are there and leaves the training rows alone', async () => {
    await seedEveryTable(path);
    const before = training();
    makeV56();

    await reopen();

    expect(training()).toEqual(before);
    expect(rows('SELECT * FROM sync_links ORDER BY target')).toEqual(
      [
        ['planned_exercise', 'pex-1'],
        ['workout_template', 'tmpl-1'],
      ].map(([target, target_id]) => ({
        session_id: FIXTURE_SESSION_ID,
        target,
        target_id,
        assigned_at: START,
        assignment_id: 'assign-1',
      })),
    );
  });

  it('gives a store from before plans could be sent the triggers that watch them', async () => {
    await reopen();
    const fresh = syncSchema();
    onDb((db) => {
      for (const { name } of PLAN_TRIGGERS) db.exec(`DROP TRIGGER ${name}`);
      db.exec('PRAGMA user_version = 58');
    });
    await reopen();

    expect(syncSchema()).toEqual(fresh);
  });

  it('gives an upgraded store the same tables, indexes and triggers as a new one', async () => {
    await reopen();
    const fresh = syncSchema();
    makeV56();
    await reopen();

    expect(fresh.length).toBeGreaterThan(9);
    expect(syncSchema()).toEqual(fresh);
  });

  it('holds a place in the feed for each kind, and has started none', async () => {
    await seedEveryTable(path);
    makeV56();
    await reopen();
    expect(rows('SELECT * FROM sync_state')).toEqual([]);

    onDb((db) => db.exec(`INSERT INTO sync_state (kind) VALUES ('workout'), ('rig')`));

    expect(rows('SELECT * FROM sync_state')).toEqual(
      ['workout', 'rig'].map((kind) => ({ kind, server_epoch: null, pull_position: 0 })),
    );
  });

  it('can be stepped back to 55 and upgraded again without losing a mark', async () => {
    await seedHistory();
    const before = marked();

    stepBackToV55(path, { apply: true });
    await reopen();

    expect(rows('PRAGMA user_version')).toEqual([{ user_version: 60 }]);
    expect(marked()).toEqual(before);
  });
});

describe('an imported store', () => {
  it('holds the marks the export held, then counts on from them', async () => {
    await seedEveryTable(path);
    const before = marked();
    const copy = join(dir, 'copy.sqlite');
    await exportStore(path, join(dir, 'export'));
    await importStore(join(dir, 'export'), copy);
    path = copy;
    expect(marked()).toEqual(before);

    const store = openTestStore({ path });
    await store.patchSession(FIXTURE_SESSION_ID, { lifter: 'guest' });
    await store.close();

    const [mark] = before as { doc_id: string; changes: number }[];
    expect(marked()).toEqual([{ ...mark, changes: mark!.changes + 1 }]);
  });
});

describe('a version being sent when the answer is lost', () => {
  /**
   * The server may hold the edit. After an undo the workout looks just like the agreed version, so
   * without the kept version the next run would see nothing to send, then pull the edit back.
   */
  it('is still known after a restart and an undo, and the undo is still marked', async () => {
    await seedHistory();
    const setLimb = async (limb: 'left' | null): Promise<void> => {
      const store = openTestStore({ path });
      await store.patchSetLimb('s1', limb);
      await store.close();
    };
    const limb = (): unknown[] => rows(`SELECT limb FROM sets WHERE id = 's1'`);
    const agreed = { kind: 'workout', doc_id: 'trained', version_id: 'v1', body_hash: 'h1' };
    const sending = { kind: 'workout', doc_id: 'trained', version_json: '{"versionId":"v2"}' };
    const before = limb();
    onDb((db) => db.exec(`INSERT INTO sync_docs VALUES ('workout', 'trained', 'v1', 'h1')`));

    await setLimb('left');
    const sent = rows(`SELECT changes FROM sync_marks WHERE doc_id = 'trained'`);
    onDb((db) =>
      db
        .prepare(`INSERT INTO sync_sending VALUES ('workout', 'trained', ?)`)
        .run(sending.version_json),
    );
    await setLimb(null);

    expect(limb()).toEqual(before);
    expect(rows('SELECT * FROM sync_docs')).toEqual([agreed]);
    expect(rows('SELECT * FROM sync_sending')).toEqual([sending]);
    expect(rows(`SELECT changes FROM sync_marks WHERE doc_id = 'trained'`)).not.toEqual(sent);
  });
});
