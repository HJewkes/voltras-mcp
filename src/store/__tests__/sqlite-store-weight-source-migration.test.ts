// The v48 -> v49 step: every bodyweight reading carries its source (VW-1009). Existing rows were
// logged by hand and read back exactly as before; an imported reading at the same instant is a
// second row, never an overwrite. Every person, weight and date here is invented.
//
// MUTATION CONTROL. Leaving the v26 index in place fails "keeps a scale reading and a
// hand-logged one at the same noon"; a `putBodyMetric` that drops `source` from its write or
// its read-back fails "re-logging a hand reading leaves the scale reading alone".

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { LOCAL_USER_ID } from '../sqlite-store.js';
import { openTestStore } from './open-test-store.js';
import type { StoredBodyMetric } from '../types.js';

const NOON = '2026-02-10T12:00:00.000Z';
const MORNING = '2026-02-09T07:15:00.000Z';
const BATCH_ID = 'batch-1';

const V48_BODY_METRICS = `
  CREATE TABLE body_metrics_v48 (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    recorded_at TEXT NOT NULL,
    bodyweight_lbs REAL,
    height_in REAL,
    notes TEXT,
    leanness_band TEXT,
    waist_in REAL,
    body_fat_pct REAL,
    body_fat_source TEXT,
    measurement_protocol TEXT
  );
  INSERT INTO body_metrics_v48
    SELECT id, user_id, recorded_at, bodyweight_lbs, height_in, notes, leanness_band,
           waist_in, body_fat_pct, body_fat_source, measurement_protocol
    FROM body_metrics;
  DROP TABLE body_metrics;
  ALTER TABLE body_metrics_v48 RENAME TO body_metrics;
  CREATE UNIQUE INDEX idx_body_metrics_user_recorded ON body_metrics(user_id, recorded_at);
  DROP TABLE import_batches;
  DROP TABLE weight_milestones;
  PRAGMA user_version = 48;
`;

let dir: string;
let path: string;
let beforeMigration: StoredBodyMetric[];

/** Two hand-logged readings written by today's store, then the file put back into v48 shape. */
async function seedV48Store(): Promise<StoredBodyMetric[]> {
  const store = openTestStore({ path });
  await store.putBodyMetric({ userId: LOCAL_USER_ID, measuredAt: NOON, bodyweightLbs: 211.4 });
  await store.putBodyMetric({
    userId: LOCAL_USER_ID,
    measuredAt: MORNING,
    bodyweightLbs: 212.0,
    note: 'before breakfast',
    waistIn: 38.5,
  });
  const listed = await store.listBodyMetrics(LOCAL_USER_ID);
  await store.close();
  const db = new DatabaseSync(path);
  db.exec(V48_BODY_METRICS);
  db.close();
  return listed;
}

function rawRows(): Record<string, unknown>[] {
  const db = new DatabaseSync(path);
  const rows = db
    .prepare('SELECT * FROM body_metrics ORDER BY recorded_at, source')
    .all() as Record<string, unknown>[];
  db.close();
  return rows;
}

function userVersion(): number {
  const db = new DatabaseSync(path);
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number };
  db.close();
  return row.user_version;
}

/** Opens the store once to migrate it, then records an import batch beside it. */
async function migrateAndAddBatch(): Promise<void> {
  await openTestStore({ path }).close();
  const db = new DatabaseSync(path);
  db.prepare(
    `INSERT INTO import_batches (id, user_id, source, file_sha256, created_at, counts_json)
     VALUES (?, ?, 'scale_export', ?, ?, '{"new":1}')`,
  ).run(BATCH_ID, LOCAL_USER_ID, 'a'.repeat(64), NOON);
  db.close();
}

const SCALE_READING = {
  userId: LOCAL_USER_ID,
  measuredAt: NOON,
  bodyweightLbs: 210.8,
  source: 'scale_export',
  sourceRef: '2026-02-10',
  batchId: BATCH_ID,
  dayOnly: true,
} as const;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'vmcp-v49-'));
  path = join(dir, 'store.sqlite');
  beforeMigration = await seedV48Store();
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('v48 -> v49 migration', () => {
  it('keeps every existing reading, marks it manual and reads it back as before', async () => {
    const store = openTestStore({ path });
    const listed = await store.listBodyMetrics(LOCAL_USER_ID);
    await store.close();

    expect(listed).toEqual(beforeMigration);
    expect(rawRows()).toEqual([
      expect.objectContaining({ recorded_at: MORNING, source: 'manual', day_only: 0 }),
      expect.objectContaining({ recorded_at: NOON, source: 'manual', day_only: 0 }),
    ]);
    expect(rawRows().every((row) => row.source_ref === null && row.batch_id === null)).toBe(true);
    expect(userVersion()).toBe(49);
  });

  it('keeps a scale reading and a hand-logged one at the same noon', async () => {
    await migrateAndAddBatch();
    const store = openTestStore({ path });
    const scale = await store.putBodyMetric(SCALE_READING);
    const listed = await store.listBodyMetrics(LOCAL_USER_ID);
    await store.close();

    expect(scale).toMatchObject({ bodyweightLbs: 210.8, source: 'scale_export', dayOnly: true });
    expect(listed.filter((m) => m.measuredAt === NOON)).toHaveLength(2);
    expect(listed.find((m) => m.measuredAt === NOON && m.source === undefined)).toMatchObject({
      bodyweightLbs: 211.4,
    });
  });

  it('re-logging a hand reading leaves the scale reading alone', async () => {
    await migrateAndAddBatch();
    const store = openTestStore({ path });
    const scale = await store.putBodyMetric(SCALE_READING);
    const relogged = await store.putBodyMetric({
      userId: LOCAL_USER_ID,
      measuredAt: NOON,
      bodyweightLbs: 211.0,
    });
    const listed = await store.listBodyMetrics(LOCAL_USER_ID);
    await store.close();

    expect(relogged.bodyweightLbs).toBe(211.0);
    expect(relogged.source).toBeUndefined();
    expect(relogged.id).toBe(beforeMigration.find((m) => m.measuredAt === NOON)?.id);
    expect(listed.find((m) => m.id === scale.id)).toEqual(scale);
    expect(listed).toHaveLength(3);
  });

  it('refuses a second reading with the same source key, and an unknown source', async () => {
    await migrateAndAddBatch();
    const store = openTestStore({ path });
    await store.putBodyMetric(SCALE_READING);
    await store.close();
    const db = new DatabaseSync(path);
    const insert = (id: string, at: string, source: string, ref: string) => () =>
      db
        .prepare(
          `INSERT INTO body_metrics (id, user_id, recorded_at, bodyweight_lbs, source, source_ref)
           VALUES (?, ?, ?, 200, ?, ?)`,
        )
        .run(id, LOCAL_USER_ID, at, source, ref);

    expect(insert('dup-ref', MORNING, 'scale_export', '2026-02-10')).toThrow(/UNIQUE/);
    expect(insert('odd-source', MORNING, 'smartwatch', 'x')).toThrow(/CHECK/);
    db.close();
  });
});
