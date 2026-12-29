// Importing bodyweight readings from a CSV, and undoing an import (VW-1009 D3).
//
// The store CLI calls these. A dry run opens the store read-only and writes nothing. An
// apply copies the store file beside itself first, then writes the batch row and every new
// reading in one transaction, so a failure part way leaves no rows. The key for a reading is
// (source, source_ref), never a generated id, so a second run of the same file finds every
// row already stored and writes nothing at all: no batch, no backup.
//
// Undo removes the rows that still carry the batch's id and still look as the import wrote
// them. A row someone has since edited is kept: a correction through the store's own write
// path detaches it from the batch, and a row with a note or another field filled in is
// counted as edited too. The batch row stays, stamped `undone_at`, as the record.
//
// A row is refused, with its line, when its instant already holds a stored reading from the
// same source under another key, so an apply never reaches the store's unique index (VW-1046).
//
// Reports carry counts, dates and line numbers only, never a weight.

import { randomUUID, createHash } from 'node:crypto';
import { constants, copyFileSync, existsSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

import { localDate } from '../analytics/training-days.js';
import type { BodyMetricSource } from './body-metric-source.js';
import { BUSY_TIMEOUT_MS } from './busy-timeout.js';
import { inMigrationTransaction } from './migration-transaction.js';
import { openReadOnly, readSchemaVersion } from './portable/snapshot.js';
import {
  parseReadingsCsv,
  type CsvReading,
  type RefusedRow,
  type WeightUnit,
} from './readings-csv.js';
import { SCHEMA_VERSION } from './sqlite-store.js';
import { LOCAL_USER_ID } from './types.js';

export type ImportedSource = Exclude<BodyMetricSource, 'manual'>;

/** v54 added `date_precision`, the last column an import writes (VW-1101). */
const FIRST_IMPORTABLE_SCHEMA = 54;
/** Two weights this close are the same reading. */
const SAME_WEIGHT_LBS = 0.005;

export interface ImportOptions {
  readonly source: ImportedSource;
  readonly unit?: WeightUnit;
  readonly now?: Date;
}

export interface ImportPlan {
  readonly source: ImportedSource;
  readonly fileSha256: string;
  readonly unit: WeightUnit;
  readonly unitFrom: string;
  readonly rowsRead: number;
  readonly toAdd: readonly CsvReading[];
  /** Already stored from this source with the same weight. */
  readonly duplicates: number;
  /** Already stored from this source with another weight; the stored one is kept. */
  readonly changed: number;
  readonly refused: readonly RefusedRow[];
  /** Rows the file gives to another source, left for that source's run. */
  readonly otherSource: number;
  /** Rows to add whose date is known only to its month. */
  readonly monthOnly: number;
  /** Rows to add that carry a body-fat reading. */
  readonly withBodyFat: number;
  /** Rows to add that name the machine or place of the test. */
  readonly withMachine: number;
  /** First and last local day among the rows that would be added. */
  readonly firstDay: string | null;
  readonly lastDay: string | null;
  /** Days among the rows to add that already hold a hand-logged reading. */
  readonly handEntryDays: number;
  /** Batches, not undone, that imported a file with the same hash. */
  readonly earlierBatches: readonly string[];
}

export interface ImportResult {
  readonly plan: ImportPlan;
  readonly batchId: string | null;
  readonly backupPath: string | null;
}

export interface BatchSummary {
  readonly id: string;
  readonly source: string;
  readonly createdAt: string;
  readonly undoneAt: string | null;
  readonly added: number;
  /** Rows that still carry the batch's id. */
  readonly linkedRows: number;
}

export interface UndoReport {
  readonly batchId: string;
  readonly alreadyUndone: boolean;
  readonly removable: number;
  /** Local days of rows still linked to the batch but edited since; they are kept. */
  readonly keptEditedDays: readonly string[];
  /** Rows the batch added that a later correction detached from it; they are kept. */
  readonly detached: number;
  readonly backupPath: string | null;
}

interface StoredKeyRow {
  source_ref: string;
  bodyweight_lbs: number | null;
}

interface StoredReadings {
  readonly byRef: Map<string, StoredKeyRow>;
  /** Instants holding a reading from this source. */
  readonly instants: Set<string>;
}

interface Sorted {
  readonly toAdd: CsvReading[];
  readonly duplicates: number;
  readonly changed: number;
  readonly collisions: RefusedRow[];
}

interface LinkedRow {
  id: string;
  recorded_at: string;
  edited: number;
}

/** Reads the file and the store; writes nothing. */
export function dryRunReadingsImport(
  storePath: string,
  csvPath: string,
  options: ImportOptions,
): ImportPlan {
  const bytes = readFileSync(csvPath);
  return withStore(storePath, true, (db) => planImport(db, bytes, options));
}

/** Backs the store up, then writes the batch and its readings in one transaction. */
export function applyReadingsImport(
  storePath: string,
  csvPath: string,
  options: ImportOptions,
): ImportResult {
  const preview = dryRunReadingsImport(storePath, csvPath, options);
  if (preview.toAdd.length === 0) return { plan: preview, batchId: null, backupPath: null };
  const backupPath = backupStore(storePath, options.now ?? new Date());
  const bytes = readFileSync(csvPath);
  const written = withStore(storePath, false, (db) =>
    inMigrationTransaction(db, () => writeImport(db, bytes, options)),
  );
  return { ...written, backupPath };
}

export function listImportBatches(storePath: string): BatchSummary[] {
  return withStore(storePath, true, (db) => {
    const rows = db
      .prepare(
        `SELECT b.id, b.source, b.created_at, b.undone_at, b.counts_json,
                (SELECT COUNT(*) FROM body_metrics m WHERE m.batch_id = b.id) AS linked
           FROM import_batches b WHERE b.user_id = ? ORDER BY b.created_at`,
      )
      .all(LOCAL_USER_ID) as unknown as BatchRow[];
    return rows.map(toBatchSummary);
  });
}

/** A dry run unless `apply`; an apply backs the store up first and runs in one transaction. */
export function undoReadingsImport(
  storePath: string,
  batchId: string,
  options: { apply: boolean; now?: Date },
): UndoReport {
  const preview = withStore(storePath, true, (db) => planUndo(db, batchId, null));
  if (!options.apply || preview.alreadyUndone) return preview;
  const now = options.now ?? new Date();
  const backupPath = backupStore(storePath, now);
  return withStore(storePath, false, (db) =>
    inMigrationTransaction(db, () => writeUndo(db, batchId, now, backupPath)),
  );
}

function planImport(db: DatabaseSync, bytes: Buffer, options: ImportOptions): ImportPlan {
  const now = options.now ?? new Date();
  const parsed = parseReadingsCsv(bytes.toString('utf8'), {
    now,
    source: options.source,
    ...(options.unit === undefined ? {} : { unit: options.unit }),
  });
  const { toAdd, duplicates, changed, collisions } = sortAgainstStore(
    parsed.readings,
    storedReadings(db, options.source),
  );
  const days = toAdd.map((reading) => localDate(reading.recordedAt)).sort();
  const handDays = manualDays(db);
  const fileSha256 = createHash('sha256').update(bytes).digest('hex');
  return {
    source: options.source,
    fileSha256,
    unit: parsed.unit,
    unitFrom: parsed.unitFrom,
    rowsRead: parsed.rowsRead,
    toAdd,
    duplicates,
    changed,
    refused: [...parsed.refused, ...collisions].sort((a, b) => a.line - b.line),
    otherSource: parsed.otherSource,
    monthOnly: toAdd.filter((reading) => reading.datePrecision === 'month').length,
    withBodyFat: toAdd.filter((reading) => reading.bodyFat !== undefined).length,
    withMachine: toAdd.filter((reading) => reading.measurementProtocol !== undefined).length,
    firstDay: days[0] ?? null,
    lastDay: days[days.length - 1] ?? null,
    handEntryDays: new Set(days.filter((day) => handDays.has(day))).size,
    earlierBatches: earlierBatches(db, fileSha256),
  };
}

/**
 * A reading stored under the same key is a duplicate or a change. One whose instant holds
 * another stored reading from this source is refused: the store keeps one per instant.
 */
function sortAgainstStore(readings: readonly CsvReading[], stored: StoredReadings): Sorted {
  const toAdd: CsvReading[] = [];
  const collisions: RefusedRow[] = [];
  let duplicates = 0;
  let changed = 0;
  for (const reading of readings) {
    const existing = stored.byRef.get(reading.sourceRef);
    if (existing !== undefined) {
      if (sameWeight(existing, reading.bodyweightLbs)) duplicates += 1;
      else changed += 1;
    } else if (stored.instants.has(reading.recordedAt)) {
      collisions.push({
        line: reading.line,
        reason: 'another reading from this source is stored at that time',
      });
    } else toAdd.push(reading);
  }
  return { toAdd, duplicates, changed, collisions };
}

function writeImport(
  db: DatabaseSync,
  bytes: Buffer,
  options: ImportOptions,
): Omit<ImportResult, 'backupPath'> {
  const plan = planImport(db, bytes, options);
  if (plan.toAdd.length === 0) return { plan, batchId: null };
  const batchId = randomUUID();
  db.prepare(
    `INSERT INTO import_batches (id, user_id, source, file_sha256, created_at, counts_json)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(
    batchId,
    LOCAL_USER_ID,
    plan.source,
    plan.fileSha256,
    (options.now ?? new Date()).toISOString(),
    JSON.stringify(batchCounts(plan)),
  );
  const insert = db.prepare(
    `INSERT INTO body_metrics (id, user_id, recorded_at, bodyweight_lbs, source, source_ref,
                               batch_id, day_only, date_precision, body_fat_pct, body_fat_source,
                               measurement_protocol)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const reading of plan.toAdd) {
    insert.run(
      randomUUID(),
      LOCAL_USER_ID,
      reading.recordedAt,
      reading.bodyweightLbs,
      plan.source,
      reading.sourceRef,
      batchId,
      reading.dayOnly ? 1 : 0,
      reading.datePrecision,
      reading.bodyFat?.pct ?? null,
      reading.bodyFat?.source ?? null,
      reading.measurementProtocol ?? null,
    );
  }
  return { plan, batchId };
}

function batchCounts(plan: ImportPlan): Record<string, number | string> {
  return {
    rowsRead: plan.rowsRead,
    added: plan.toAdd.length,
    duplicates: plan.duplicates,
    changed: plan.changed,
    refused: plan.refused.length,
    otherSource: plan.otherSource,
    unit: plan.unit,
  };
}

function planUndo(db: DatabaseSync, batchId: string, backupPath: string | null): UndoReport {
  const batch = db
    .prepare(`SELECT counts_json, undone_at FROM import_batches WHERE id = ? AND user_id = ?`)
    .get(batchId, LOCAL_USER_ID) as { counts_json: string; undone_at: string | null } | undefined;
  if (batch === undefined) throw new Error(`no import batch ${batchId}`);
  const linked = linkedRows(db, batchId);
  const added = Number((JSON.parse(batch.counts_json) as { added?: number }).added ?? 0);
  return {
    batchId,
    alreadyUndone: batch.undone_at !== null,
    removable: linked.filter((row) => row.edited === 0).length,
    keptEditedDays: linked
      .filter((row) => row.edited === 1)
      .map((row) => localDate(row.recorded_at)),
    detached: batch.undone_at === null ? Math.max(0, added - linked.length) : 0,
    backupPath,
  };
}

function writeUndo(db: DatabaseSync, batchId: string, now: Date, backupPath: string): UndoReport {
  const report = planUndo(db, batchId, backupPath);
  if (report.alreadyUndone) return report;
  const remove = db.prepare(`DELETE FROM body_metrics WHERE id = ?`);
  for (const row of linkedRows(db, batchId)) {
    if (row.edited === 0) remove.run(row.id);
  }
  db.prepare(`UPDATE import_batches SET undone_at = ? WHERE id = ?`).run(
    now.toISOString(),
    batchId,
  );
  return report;
}

/**
 * An import writes the weight, and on a lab row its body fat and its machine or place; any other
 * field filled in means someone edited the row.
 */
function linkedRows(db: DatabaseSync, batchId: string): LinkedRow[] {
  return db
    .prepare(
      `SELECT id, recorded_at,
              (notes IS NOT NULL OR height_in IS NOT NULL OR leanness_band IS NOT NULL
               OR waist_in IS NOT NULL
               OR (source <> 'lab'
                   AND (body_fat_pct IS NOT NULL OR body_fat_source IS NOT NULL
                        OR measurement_protocol IS NOT NULL))) AS edited
         FROM body_metrics WHERE batch_id = ? AND user_id = ? ORDER BY recorded_at`,
    )
    .all(batchId, LOCAL_USER_ID) as unknown as LinkedRow[];
}

function storedReadings(db: DatabaseSync, source: ImportedSource): StoredReadings {
  const rows = db
    .prepare(
      `SELECT recorded_at, source_ref, bodyweight_lbs FROM body_metrics
        WHERE user_id = ? AND source = ?`,
    )
    .all(LOCAL_USER_ID, source) as unknown as (StoredKeyRow & { recorded_at: string })[];
  return {
    byRef: new Map(
      rows.filter((row) => row.source_ref !== null).map((row) => [row.source_ref, row]),
    ),
    instants: new Set(rows.map((row) => row.recorded_at)),
  };
}

function sameWeight(row: StoredKeyRow, lbs: number): boolean {
  return row.bodyweight_lbs !== null && Math.abs(row.bodyweight_lbs - lbs) < SAME_WEIGHT_LBS;
}

function manualDays(db: DatabaseSync): Set<string> {
  const rows = db
    .prepare(`SELECT recorded_at FROM body_metrics WHERE user_id = ? AND source = 'manual'`)
    .all(LOCAL_USER_ID) as unknown as { recorded_at: string }[];
  return new Set(rows.map((row) => localDate(row.recorded_at)));
}

function earlierBatches(db: DatabaseSync, fileSha256: string): string[] {
  const rows = db
    .prepare(
      `SELECT id FROM import_batches
        WHERE user_id = ? AND file_sha256 = ? AND undone_at IS NULL ORDER BY created_at`,
    )
    .all(LOCAL_USER_ID, fileSha256) as unknown as { id: string }[];
  return rows.map((row) => row.id);
}

interface BatchRow {
  id: string;
  source: string;
  created_at: string;
  undone_at: string | null;
  counts_json: string;
  linked: number;
}

function toBatchSummary(row: BatchRow): BatchSummary {
  const counts = JSON.parse(row.counts_json) as { added?: number };
  return {
    id: row.id,
    source: row.source,
    createdAt: row.created_at,
    undoneAt: row.undone_at,
    added: Number(counts.added ?? 0),
    linkedRows: row.linked,
  };
}

function withStore<T>(storePath: string, readOnly: boolean, fn: (db: DatabaseSync) => T): T {
  const db = openChecked(storePath, readOnly);
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

/** Refuses a store too old to hold sources, one this build does not know, or one never started. */
function openChecked(storePath: string, readOnly: boolean): DatabaseSync {
  const db = readOnly ? openReadOnly(storePath) : new DatabaseSync(storePath);
  if (!readOnly) db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
  const problem = storeProblem(db);
  if (problem !== null) {
    db.close();
    throw new Error(problem);
  }
  return db;
}

function storeProblem(db: DatabaseSync): string | null {
  const version = readSchemaVersion(db);
  if (version < FIRST_IMPORTABLE_SCHEMA) {
    return `the store is at schema ${version}; start the server on it once to migrate it, then retry`;
  }
  if (version > SCHEMA_VERSION) {
    return `the store is at schema ${version}, newer than this build (${SCHEMA_VERSION}); update first`;
  }
  const hasLifter = db.prepare(`SELECT 1 FROM users WHERE id = ?`).get(LOCAL_USER_ID) !== undefined;
  return hasLifter ? null : 'the store has no lifter yet; start the server on it once, then retry';
}

/** A plain copy beside the store, taken before the first write; never over an earlier one. */
export function backupStore(storePath: string, now: Date): string {
  const stem = `${storePath}.backup-${now.toISOString().replace(/[:.]/g, '-')}`;
  let dest = stem;
  for (let n = 1; existsSync(dest); n += 1) dest = `${stem}-${n}`;
  copyFileSync(storePath, dest, constants.COPYFILE_EXCL);
  return dest;
}
