// Which edits mark a rig for sync (VW-1304). Made-up data.
//
// MUTATION CONTROL: see the sibling `.mutations.json`.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { openTestStore, type SessionStore } from '../../../store/__tests__/open-test-store.js';
import { LOCAL_USER_ID, type StoredRig } from '../../../store/types.js';
import { RIG_COLUMNS } from '../columns.js';

const AT = '2026-03-02T17:00:00.000Z';
const RIG: StoredRig = { id: 'rig-1', userId: LOCAL_USER_ID, name: 'Long bar', createdAt: AT };

let dir: string;
let store: SessionStore;
let db: DatabaseSync;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'sync-rig-'));
  const path = join(dir, 'store.sqlite');
  store = openTestStore({ path });
  db = new DatabaseSync(path);
  await store.putRig(RIG);
});

afterEach(async () => {
  db.close();
  await store.close();
  rmSync(dir, { recursive: true, force: true });
});

const marks = (): unknown[] =>
  db
    .prepare('SELECT kind, doc_id, changes FROM sync_marks')
    .all()
    .map((row) => ({ ...row }));

describe('the marks of a rig', () => {
  it('has one as soon as it is recorded', () => {
    expect(marks()).toEqual([{ kind: 'rig', doc_id: 'rig-1', changes: 1 }]);
  });

  it('counts up when it is measured again', async () => {
    await store.putRig({ ...RIG, movingMassLbs: 12, method: 'stated', measuredAt: AT });

    expect(marks()).toEqual([{ kind: 'rig', doc_id: 'rig-1', changes: 2 }]);
  });

  it('does not mark the workouts done on it', async () => {
    const at = { startedAt: AT, endedAt: AT };
    await store.putSession({ id: 'done', ...at });
    await store.putSet({
      id: 's',
      sessionId: 'done',
      rigId: 'rig-1',
      ...at,
      partial: false,
      reps: [],
    });
    db.exec('DELETE FROM sync_marks');

    await store.putRig({ ...RIG, movingMassLbs: 12, method: 'stated', measuredAt: AT });

    expect(marks()).toEqual([{ kind: 'rig', doc_id: 'rig-1', changes: 1 }]);
  });
});

describe('the rig column list', () => {
  const stored = (): { name: string; type: string; notnull: number; pk: number }[] =>
    db.prepare('PRAGMA table_xinfo(rigs)').all() as never;

  it('lists every column, and none that is gone', () => {
    expect(Object.keys(RIG_COLUMNS).sort()).toEqual(
      stored()
        .map(({ name }) => name)
        .sort(),
    );
  });

  it('gives each synced column the type and NULL rule it has', () => {
    for (const { name, type, notnull } of stored()) {
      const rule = RIG_COLUMNS[name as keyof typeof RIG_COLUMNS];
      if (rule.use !== 'synced') continue;
      expect([name, rule.type.toUpperCase(), rule.nullable]).toEqual([name, type, notnull === 0]);
    }
  });
});
