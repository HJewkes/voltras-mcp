// The v53 -> v54 step: sources for old weights (VW-1101). Both tables are rebuilt to widen the
// source CHECK, and every reading keeps its source, its batch and its unique indexes. Every
// person, weight and date here is invented.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { LOCAL_USER_ID } from '../sqlite-store.js';
import { openTestStore } from './open-test-store.js';
import type { StoredBodyMetric } from '../types.js';

const BATCH_ID = 'batch-v53';
const AT = '2026-02-10T12:00:00.000Z';

const V53_TABLES = `
  PRAGMA foreign_keys = OFF;
  CREATE TABLE import_batches_v53 (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    source TEXT NOT NULL CHECK (source IN ('scale_export','checkin_report','lab')),
    file_sha256 TEXT,
    created_at TEXT NOT NULL,
    counts_json TEXT NOT NULL CHECK (json_valid(counts_json)),
    undone_at TEXT
  );
  INSERT INTO import_batches_v53 SELECT * FROM import_batches;
  DROP TABLE import_batches;
  ALTER TABLE import_batches_v53 RENAME TO import_batches;
  CREATE TABLE body_metrics_v53 (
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
    measurement_protocol TEXT,
    source TEXT NOT NULL DEFAULT 'manual'
      CHECK (source IN ('scale_export','manual','checkin_report','lab')),
    source_ref TEXT,
    batch_id TEXT REFERENCES import_batches(id) ON DELETE SET NULL,
    day_only INTEGER NOT NULL DEFAULT 0 CHECK (day_only IN (0,1))
  );
  INSERT INTO body_metrics_v53
    SELECT id, user_id, recorded_at, bodyweight_lbs, height_in, notes, leanness_band, waist_in,
           body_fat_pct, body_fat_source, measurement_protocol, source, source_ref, batch_id,
           day_only
    FROM body_metrics;
  DROP TABLE body_metrics;
  ALTER TABLE body_metrics_v53 RENAME TO body_metrics;
  CREATE UNIQUE INDEX idx_body_metrics_user_recorded_source
    ON body_metrics(user_id, recorded_at, source);
  CREATE UNIQUE INDEX idx_body_metrics_source_ref
    ON body_metrics(user_id, source, source_ref) WHERE source_ref IS NOT NULL;
  PRAGMA user_version = 53;
`;

let dir: string;
let path: string;
let beforeMigration: StoredBodyMetric[];

/** One reading from each v53 source, one of them in a batch, then the file put into v53 shape. */
async function seedV53Store(): Promise<StoredBodyMetric[]> {
  const store = openTestStore({ path });
  await store.close();
  const db = new DatabaseSync(path);
  db.prepare(
    `INSERT INTO import_batches (id, user_id, source, file_sha256, created_at, counts_json)
     VALUES (?, ?, 'scale_export', ?, ?, '{"added":1}')`,
  ).run(BATCH_ID, LOCAL_USER_ID, 'b'.repeat(64), AT);
  db.close();
  const reopened = openTestStore({ path });
  await reopened.putBodyMetric({
    userId: LOCAL_USER_ID,
    measuredAt: AT,
    bodyweightLbs: 204.6,
    source: 'scale_export',
    sourceRef: '2026-02-10',
    batchId: BATCH_ID,
    dayOnly: true,
  });
  await reopened.putBodyMetric({ userId: LOCAL_USER_ID, measuredAt: AT, bodyweightLbs: 205.0 });
  await reopened.putBodyMetric({
    userId: LOCAL_USER_ID,
    measuredAt: '2026-02-11T08:00:00.000Z',
    bodyweightLbs: 203.9,
    source: 'checkin_report',
  });
  await reopened.putBodyMetric({
    userId: LOCAL_USER_ID,
    measuredAt: '2026-02-12T09:30:00.000Z',
    bodyweightLbs: 204.1,
    bodyFatPct: 27.5,
    bodyFatSource: 'bodpod',
    source: 'lab',
  });
  const listed = await reopened.listBodyMetrics(LOCAL_USER_ID);
  await reopened.close();
  const raw = new DatabaseSync(path);
  raw.exec(V53_TABLES);
  raw.close();
  return listed;
}

function query<T>(sql: string): T[] {
  const db = new DatabaseSync(path);
  try {
    return db.prepare(sql).all() as T[];
  } finally {
    db.close();
  }
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'vmcp-v54-'));
  path = join(dir, 'store.sqlite');
  beforeMigration = await seedV53Store();
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('v53 -> v54 migration (VW-1101)', () => {
  it('keeps every reading with its source, its batch and an exact day', async () => {
    const store = openTestStore({ path });
    const listed = await store.listBodyMetrics(LOCAL_USER_ID);
    await store.close();

    expect(listed).toEqual(beforeMigration);
    expect(
      query<{ source: string; batch_id: string | null }>(
        'SELECT source, batch_id FROM body_metrics ORDER BY recorded_at, source',
      ),
    ).toEqual([
      { source: 'manual', batch_id: null },
      { source: 'scale_export', batch_id: BATCH_ID },
      { source: 'checkin_report', batch_id: null },
      { source: 'lab', batch_id: null },
    ]);
    expect(query('SELECT DISTINCT date_precision FROM body_metrics')).toEqual([
      { date_precision: 'day' },
    ]);
    expect(query('SELECT id FROM import_batches')).toEqual([{ id: BATCH_ID }]);
    expect(query<{ user_version: number }>('PRAGMA user_version')[0].user_version).toBe(55);
  });

  it('keeps both unique indexes on readings', async () => {
    await openTestStore({ path }).close();

    const indexes = query<{ name: string }>(
      `SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'body_metrics'
         AND name NOT LIKE 'sqlite_autoindex%' ORDER BY name`,
    );
    expect(indexes.map((index) => index.name)).toEqual([
      'idx_body_metrics_source_ref',
      'idx_body_metrics_user_recorded_source',
    ]);
  });

  it('stores a clinic reading with a month-only date in a clinic batch', async () => {
    await openTestStore({ path }).close();
    const db = new DatabaseSync(path);
    db.prepare(
      `INSERT INTO import_batches (id, user_id, source, file_sha256, created_at, counts_json)
       VALUES ('batch-clinic', ?, 'clinic_scale', NULL, ?, '{"added":1}')`,
    ).run(LOCAL_USER_ID, AT);
    db.close();
    const store = openTestStore({ path });
    const clinic = await store.putBodyMetric({
      userId: LOCAL_USER_ID,
      measuredAt: AT,
      bodyweightLbs: 212.3,
      source: 'clinic_scale',
      batchId: 'batch-clinic',
      datePrecision: 'month',
    });
    const log = await store.putBodyMetric({
      userId: LOCAL_USER_ID,
      measuredAt: AT,
      bodyweightLbs: 204.4,
      source: 'personal_log',
    });
    await store.close();

    expect(clinic).toMatchObject({ source: 'clinic_scale', datePrecision: 'month' });
    expect(log.source).toBe('personal_log');
    expect(log.datePrecision).toBeUndefined();
  });

  it('refuses a source outside the list and a precision other than day or month', async () => {
    await openTestStore({ path }).close();
    const db = new DatabaseSync(path);
    const insert = (id: string, source: string, precision: string) => () =>
      db
        .prepare(
          `INSERT INTO body_metrics (id, user_id, recorded_at, bodyweight_lbs, source,
                                     date_precision)
           VALUES (?, ?, '2026-03-01T12:00:00.000Z', 200, ?, ?)`,
        )
        .run(id, LOCAL_USER_ID, source, precision);

    expect(insert('odd-source', 'smartwatch', 'day')).toThrow(/CHECK/);
    expect(insert('odd-precision', 'clinic_scale', 'year')).toThrow(/CHECK/);
    db.close();
  });

  it('gives a fresh store the same reading columns as a migrated one', async () => {
    await openTestStore({ path }).close();
    const columns = (file: string) => {
      const db = new DatabaseSync(file);
      try {
        const rows = db.prepare('PRAGMA table_xinfo(body_metrics)').all() as { name: string }[];
        return rows.map((row) => row.name).sort();
      } finally {
        db.close();
      }
    };
    const freshPath = join(dir, 'fresh.sqlite');
    await openTestStore({ path: freshPath }).close();

    expect(columns(path)).toEqual(columns(freshPath));
  });
});
