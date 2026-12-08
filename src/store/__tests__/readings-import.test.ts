// Importing bodyweight readings from a scale's CSV, and undoing an import (VW-1009 D3).
// Every person, date and weight here is invented.
//
// MUTATIONS (readings-import.test.mutations.json):
// - Keying a reading on a generated id instead of (source, source_ref) fails "a second run of
//   the same file writes nothing".
// - Writing without the transaction fails "a failure part way leaves no rows".

import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  applyReadingsImport,
  dryRunReadingsImport,
  listImportBatches,
  undoReadingsImport,
} from '../readings-import.js';
import { readWeightOverview } from '../../dashboard/read-models/weight-overview.js';
import { renderDryRun } from '../readings-report.js';
import { LOCAL_USER_ID } from '../types.js';
import { openTestStore } from './open-test-store.js';

const NOW = new Date('2026-03-20T15:00:00.000Z');
const SCALE = { source: 'scale_export', now: NOW } as const;

const LB_FILE = [
  'date,weight_lb,body_fat_pct,bmi',
  '2026-03-01,201.4,24.1,29.0',
  '2026-03-02,200.8,24.0,28.9',
  '2026-03-03,200.2,23.9,28.8',
  '2026-03-04,199.6,23.8,28.7',
].join('\n');

let dir: string;
let storePath: string;
let csvPath: string;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'readings-import-'));
  storePath = join(dir, 'store.sqlite');
  csvPath = join(dir, 'scale.csv');
  const store = openTestStore({ path: storePath });
  await store.close();
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function writeCsv(text: string): void {
  writeFileSync(csvPath, text);
}

function fileHash(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

interface Row {
  recorded_at: string;
  bodyweight_lbs: number;
  source: string;
  source_ref: string | null;
  batch_id: string | null;
  day_only: number;
}

function rows(): Row[] {
  const db = new DatabaseSync(storePath, { readOnly: true });
  try {
    return db
      .prepare(
        `SELECT recorded_at, bodyweight_lbs, source, source_ref, batch_id, day_only
           FROM body_metrics ORDER BY recorded_at, source`,
      )
      .all() as unknown as Row[];
  } finally {
    db.close();
  }
}

function sql(statement: string, ...params: (string | number)[]): void {
  const db = new DatabaseSync(storePath);
  try {
    db.prepare(statement).run(...params);
  } finally {
    db.close();
  }
}

async function logByHand(measuredAt: string, bodyweightLbs: number): Promise<void> {
  const store = openTestStore({ path: storePath });
  await store.putBodyMetric({ userId: LOCAL_USER_ID, measuredAt, bodyweightLbs });
  await store.close();
}

describe('readings import: dry run', () => {
  it('leaves the store file byte for byte unchanged', () => {
    writeCsv(LB_FILE);
    const before = fileHash(storePath);

    const plan = dryRunReadingsImport(storePath, csvPath, SCALE);

    expect(plan.toAdd).toHaveLength(4);
    expect(fileHash(storePath)).toBe(before);
    expect(rows()).toEqual([]);
  });

  it('reports what an approval needs: counts, range, hand-entry days and the unit', async () => {
    await logByHand('2026-03-02T07:10:00.000Z', 201.0);
    writeCsv(LB_FILE);

    const plan = dryRunReadingsImport(storePath, csvPath, SCALE);

    expect(plan).toMatchObject({
      rowsRead: 4,
      duplicates: 0,
      changed: 0,
      firstDay: '2026-03-01',
      lastDay: '2026-03-04',
      handEntryDays: 1,
      unit: 'lb',
      unitFrom: 'the weight_lb column',
    });
  });

  it('refuses a malformed row with its line number and still reports the rest', () => {
    writeCsv(
      [
        'date,weight_lb',
        '2026-03-01,201.4',
        '2026-03-02,heavy',
        '2026-02-30,200.0',
        '2026-03-04',
        '2026-03-05,1400',
        '2026-03-01,201.6',
        '2026-03-21,199.0',
        '2026-03-06,199.2',
      ].join('\n'),
    );

    const plan = dryRunReadingsImport(storePath, csvPath, SCALE);

    expect(plan.rowsRead).toBe(8);
    expect(plan.toAdd.map((reading) => reading.line)).toEqual([2, 9]);
    expect(plan.refused).toEqual([
      { line: 3, reason: 'the weight is not a number' },
      { line: 4, reason: 'the date is not a YYYY-MM-DD calendar day' },
      { line: 5, reason: 'no weight' },
      { line: 6, reason: 'the weight is outside 50 to 1000 lb' },
      { line: 7, reason: 'repeats the reading on line 2' },
      { line: 8, reason: 'the date is in the future' },
    ]);
    const report = renderDryRun(plan).join('\n');
    expect(report).toContain('line 3: the weight is not a number');
    expect(report).toContain('new readings  2');
    expect(report).not.toMatch(/201\.4|199\.2|1400/);
  });

  it('refuses a file whose weight column does not name its unit', () => {
    writeCsv('date,weight\n2026-03-01,91.2\n');

    expect(() => dryRunReadingsImport(storePath, csvPath, SCALE)).toThrow(/--unit lb\|kg/);
  });
});

describe('readings import: units', () => {
  it('stores a pound file as written', () => {
    writeCsv(LB_FILE);

    applyReadingsImport(storePath, csvPath, SCALE);

    expect(rows().map((row) => row.bodyweight_lbs)).toEqual([201.4, 200.8, 200.2, 199.6]);
  });

  it('converts a kilogram file to pounds', () => {
    writeCsv('date,weight_kg\n2026-03-01,90.0\n2026-03-02,100\n');

    const result = applyReadingsImport(storePath, csvPath, SCALE);

    expect(result.plan.unit).toBe('kg');
    expect(rows().map((row) => row.bodyweight_lbs)).toEqual([198.42, 220.46]);
  });

  it('reads a bare weight column in the unit the caller names', () => {
    writeCsv('date,weight\n2026-03-01,90.0\n');

    const plan = dryRunReadingsImport(storePath, csvPath, { ...SCALE, unit: 'kg' });

    expect(plan.unitFrom).toBe('the --unit flag');
    expect(plan.toAdd[0]?.bodyweightLbs).toBe(198.42);
  });
});

describe('readings import: apply', () => {
  it('writes each date as a date-only scale reading at noon UTC, keyed by its date', () => {
    writeCsv(LB_FILE);

    const result = applyReadingsImport(storePath, csvPath, SCALE);

    expect(rows()[0]).toEqual({
      recorded_at: '2026-03-01T12:00:00.000Z',
      bodyweight_lbs: 201.4,
      source: 'scale_export',
      source_ref: '2026-03-01',
      batch_id: result.batchId,
      day_only: 1,
    });
    expect(result.backupPath).not.toBeNull();
    expect(existsSync(result.backupPath as string)).toBe(true);
  });

  it('keeps a hand-logged reading on the same day beside the imported one', async () => {
    await logByHand('2026-03-01T12:00:00.000Z', 202.0);
    writeCsv(LB_FILE);

    applyReadingsImport(storePath, csvPath, SCALE);

    const day = rows().filter((row) => row.recorded_at.startsWith('2026-03-01'));
    expect(day.map((row) => [row.source, row.bodyweight_lbs])).toEqual([
      ['manual', 202.0],
      ['scale_export', 201.4],
    ]);
  });

  it('a second run of the same file writes nothing', () => {
    writeCsv(LB_FILE);
    const first = applyReadingsImport(storePath, csvPath, SCALE);
    const afterFirst = fileHash(storePath);

    const second = applyReadingsImport(storePath, csvPath, SCALE);

    expect(second.batchId).toBeNull();
    expect(second.backupPath).toBeNull();
    expect(second.plan.duplicates).toBe(4);
    expect(second.plan.earlierBatches).toEqual([first.batchId]);
    expect(fileHash(storePath)).toBe(afterFirst);
  });

  it('reports a changed weight and keeps the stored one', () => {
    writeCsv(LB_FILE);
    applyReadingsImport(storePath, csvPath, SCALE);
    writeCsv(LB_FILE.replace('2026-03-02,200.8', '2026-03-02,205.0'));

    const second = applyReadingsImport(storePath, csvPath, SCALE);

    expect(second.plan).toMatchObject({ duplicates: 3, changed: 1 });
    expect(rows().find((row) => row.source_ref === '2026-03-02')?.bodyweight_lbs).toBe(200.8);
  });

  it('a failure part way leaves no rows and no batch', () => {
    writeCsv(LB_FILE);
    sql(`CREATE TRIGGER fail_third BEFORE INSERT ON body_metrics
           WHEN NEW.source_ref = '2026-03-03' BEGIN SELECT RAISE(ABORT, 'disk gave out'); END`);

    expect(() => applyReadingsImport(storePath, csvPath, SCALE)).toThrow(/disk gave out/);

    expect(rows()).toEqual([]);
    expect(listImportBatches(storePath)).toEqual([]);
  });
});

describe('readings import: undo', () => {
  it('removes only its own batch', () => {
    writeCsv(LB_FILE);
    const first = applyReadingsImport(storePath, csvPath, SCALE);
    writeCsv('date,weight_lb\n2026-03-05,199.0\n2026-03-06,198.8\n');
    const second = applyReadingsImport(storePath, csvPath, SCALE);

    const report = undoReadingsImport(storePath, first.batchId as string, {
      apply: true,
      now: NOW,
    });

    expect(report.removable).toBe(4);
    expect(rows().map((row) => [row.source_ref, row.batch_id])).toEqual([
      ['2026-03-05', second.batchId],
      ['2026-03-06', second.batchId],
    ]);
    const batches = listImportBatches(storePath);
    expect(batches.map((batch) => [batch.id, batch.undoneAt])).toEqual([
      [first.batchId, NOW.toISOString()],
      [second.batchId, null],
    ]);
  });

  it('keeps a row edited since the import, whether annotated or corrected', async () => {
    writeCsv(LB_FILE);
    const { batchId } = applyReadingsImport(storePath, csvPath, SCALE);
    sql(`UPDATE body_metrics SET notes = 'after a long run' WHERE source_ref = '2026-03-01'`);
    const store = openTestStore({ path: storePath });
    await store.putBodyMetric({
      userId: LOCAL_USER_ID,
      measuredAt: '2026-03-02T12:00:00.000Z',
      bodyweightLbs: 200.6,
      source: 'scale_export',
      sourceRef: '2026-03-02',
      dayOnly: true,
    });
    await store.close();

    const report = undoReadingsImport(storePath, batchId as string, { apply: true, now: NOW });

    expect(report).toMatchObject({ removable: 2, keptEditedDays: ['2026-03-01'], detached: 1 });
    expect(rows().map((row) => row.source_ref)).toEqual(['2026-03-01', '2026-03-02']);
  });

  it('is a dry run unless asked to apply', () => {
    writeCsv(LB_FILE);
    const { batchId } = applyReadingsImport(storePath, csvPath, SCALE);
    const before = fileHash(storePath);

    const report = undoReadingsImport(storePath, batchId as string, { apply: false });

    expect(report.removable).toBe(4);
    expect(fileHash(storePath)).toBe(before);
  });

  it('lets the same file be imported again after an undo', () => {
    writeCsv(LB_FILE);
    const { batchId } = applyReadingsImport(storePath, csvPath, SCALE);
    undoReadingsImport(storePath, batchId as string, { apply: true, now: NOW });

    const again = applyReadingsImport(storePath, csvPath, SCALE);

    expect(again.plan.toAdd).toHaveLength(4);
    expect(again.plan.earlierBatches).toEqual([]);
    expect(rows()).toHaveLength(4);
  });
});

/** One file holding three sources, the shape an import of old weights takes (VW-1101). */
const MIXED_FILE = [
  'date,weight_lb,source,date_precision,body_fat_pct,body_fat_source,measurement_protocol',
  '2025-11-03,212.6,clinic_scale,,,,Harbor Row Clinic',
  '2025-11-17,210.9,clinic_scale,,31.0,consumer_bia,',
  '2025-11-10,204.2,personal_log,,,,',
  '2025-11-19,205.0,lab,,26.4,bodpod,Elmstead Lab',
  '2026-01-31,201.8,lab,month,25.1,bodpod,',
].join('\n');

interface SourcedRow {
  recorded_at: string;
  source: string;
  date_precision: string;
  body_fat_pct: number | null;
  body_fat_source: string | null;
}

function sourcedRows(): SourcedRow[] {
  const db = new DatabaseSync(storePath, { readOnly: true });
  try {
    return db
      .prepare(
        `SELECT recorded_at, source, date_precision, body_fat_pct, body_fat_source
           FROM body_metrics ORDER BY recorded_at`,
      )
      .all() as unknown as SourcedRow[];
  } finally {
    db.close();
  }
}

function protocols(): (string | null)[] {
  const db = new DatabaseSync(storePath, { readOnly: true });
  try {
    const rows = db
      .prepare('SELECT measurement_protocol FROM body_metrics ORDER BY recorded_at')
      .all() as unknown as { measurement_protocol: string | null }[];
    return rows.map((row) => row.measurement_protocol);
  } finally {
    db.close();
  }
}

describe('readings import: sources and dates for old weights (VW-1101)', () => {
  it('reads only the rows of its own source and leaves the rest for their run', () => {
    writeCsv(MIXED_FILE);

    const result = applyReadingsImport(storePath, csvPath, { source: 'clinic_scale', now: NOW });

    expect(result.plan).toMatchObject({ rowsRead: 5, otherSource: 3, refused: [] });
    expect(sourcedRows().map((row) => row.source)).toEqual(['clinic_scale', 'clinic_scale']);
    expect(listImportBatches(storePath)).toEqual([
      expect.objectContaining({ source: 'clinic_scale', added: 2 }),
    ]);
  });

  it('reads body fat only on a lab row, and keeps a month-only date as the file gives it', () => {
    writeCsv(MIXED_FILE);

    applyReadingsImport(storePath, csvPath, { source: 'clinic_scale', now: NOW });
    const lab = applyReadingsImport(storePath, csvPath, { source: 'lab', now: NOW });

    expect(lab.plan).toMatchObject({ monthOnly: 1, withBodyFat: 2 });
    expect(sourcedRows()).toEqual([
      expect.objectContaining({ source: 'clinic_scale', body_fat_pct: null }),
      expect.objectContaining({ source: 'clinic_scale', body_fat_pct: null }),
      {
        recorded_at: '2025-11-19T12:00:00.000Z',
        source: 'lab',
        date_precision: 'day',
        body_fat_pct: 26.4,
        body_fat_source: 'bodpod',
      },
      {
        recorded_at: '2026-01-31T12:00:00.000Z',
        source: 'lab',
        date_precision: 'month',
        body_fat_pct: 25.1,
        body_fat_source: 'bodpod',
      },
    ]);
  });

  it("keeps a lab test's machine or place, and reads it on no other source", () => {
    writeCsv(MIXED_FILE);

    applyReadingsImport(storePath, csvPath, { source: 'clinic_scale', now: NOW });
    const lab = applyReadingsImport(storePath, csvPath, { source: 'lab', now: NOW });

    expect(lab.plan).toMatchObject({ withMachine: 1 });
    expect(renderDryRun(lab.plan).join('\n')).toContain(
      '1 of the new readings name a machine or place',
    );
    expect(protocols()).toEqual([null, null, 'Elmstead Lab', null]);
  });

  it('lets the page read two tests at one place as one machine, and a blank as not stated', async () => {
    writeCsv(
      [
        'date,weight_lb,source,date_precision,body_fat_pct,body_fat_source,measurement_protocol',
        '2025-06-02,209.0,lab,,30.0,bodpod,Elmstead Lab',
        '2025-09-15,206.0,lab,,29.0,bodpod,elmstead  lab',
        '2026-01-31,201.8,lab,month,27.0,bodpod,',
      ].join('\n'),
    );
    applyReadingsImport(storePath, csvPath, { source: 'lab', now: NOW });

    const store = openTestStore({ path: storePath });
    const page = await readWeightOverview(store, NOW);
    await store.close();

    expect(page.lab.changes.map((change) => change.machine)).toEqual(['same', 'not_stated']);
  });

  it('refuses a machine or place too long to be a label', () => {
    writeCsv(
      [
        'date,weight_lb,source,body_fat_pct,body_fat_source,measurement_protocol',
        `2025-11-19,205.0,lab,26.4,bodpod,${'x'.repeat(121)}`,
        `2025-11-20,205.0,lab,26.4,bodpod,${'x'.repeat(120)}`,
      ].join('\n'),
    );

    const result = applyReadingsImport(storePath, csvPath, { source: 'lab', now: NOW });

    expect(result.plan.refused).toEqual([
      { line: 2, reason: 'measurement_protocol is longer than 120 characters' },
    ]);
    expect(result.plan.withMachine).toBe(1);
  });

  it('undoes a lab import whole: its own body fat and machine are not edits', () => {
    writeCsv(MIXED_FILE);
    const { batchId } = applyReadingsImport(storePath, csvPath, { source: 'lab', now: NOW });

    const report = undoReadingsImport(storePath, batchId!, { apply: true, now: NOW });

    expect(report).toMatchObject({ removable: 2, keptEditedDays: [] });
    expect(sourcedRows()).toEqual([]);
  });

  it('refuses an unknown source, a bad precision, half a body fat and a month-only time', () => {
    writeCsv(
      [
        'date,measured_at,weight_lb,source,date_precision,body_fat_pct,body_fat_source',
        '2025-11-03,,212.6,manual,,,',
        '2025-11-04,,212.4,lab,week,,',
        '2025-11-05,,212.2,lab,,24.0,',
        ',2025-11-06T08:00:00Z,212.0,lab,month,,',
        '2025-11-07,,211.8,lab,,24.0,calipers',
        '2025-11-08,,211.6,lab,,,',
      ].join('\n'),
    );

    const plan = dryRunReadingsImport(storePath, csvPath, { source: 'lab', now: NOW });

    expect(plan.refused).toEqual([
      { line: 2, reason: 'the source is not one an import may carry' },
      { line: 3, reason: 'date_precision is not day or month' },
      { line: 4, reason: 'body fat needs both body_fat_pct and body_fat_source' },
      { line: 5, reason: 'a month-only reading takes a date, not a time' },
      { line: 6, reason: 'body_fat_source is not a known method' },
    ]);
    expect(plan.toAdd.map((reading) => reading.line)).toEqual([7]);
  });
});

describe('readings import: colliding times (VW-1046)', () => {
  it('refuses a date-only row whose noon already holds a reading from this source', () => {
    writeCsv(['measured_at,weight_lb', '2026-03-02T12:00:00Z,200.8'].join('\n'));
    applyReadingsImport(storePath, csvPath, SCALE);
    writeCsv(['date,weight_lb', '2026-03-01,201.4', '2026-03-02,200.6'].join('\n'));

    const result = applyReadingsImport(storePath, csvPath, SCALE);

    expect(result.plan.refused).toEqual([
      { line: 3, reason: 'another reading from this source is stored at that time' },
    ]);
    expect(rows().map((row) => row.recorded_at)).toEqual([
      '2026-03-01T12:00:00.000Z',
      '2026-03-02T12:00:00.000Z',
    ]);
  });

  it('refuses a second row in the file at the same instant under another key', () => {
    writeCsv(
      ['date,measured_at,weight_lb', '2026-03-02,,200.8', ',2026-03-02T12:00:00Z,200.6'].join('\n'),
    );

    const result = applyReadingsImport(storePath, csvPath, SCALE);

    expect(result.plan.refused).toEqual([{ line: 3, reason: 'repeats the reading on line 2' }]);
    expect(rows()).toHaveLength(1);
  });
});

describe('readings import: the store it reads', () => {
  it('refuses a store not yet migrated to the schema that holds date precision', () => {
    sql('PRAGMA user_version = 53');
    writeCsv(LB_FILE);

    expect(() => dryRunReadingsImport(storePath, csvPath, SCALE)).toThrow(
      /schema 53; start the server on it once/,
    );
  });
});
