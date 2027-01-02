// The column list against the schema of a real, freshly migrated store (VW-1304).
//
// MUTATION CONTROL. Removing `limb` from the list fails "lists every column of sets".

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { openTestStore } from '../../../store/__tests__/open-test-store.js';
import {
  rowColumns,
  syncedColumns,
  WORKOUT_COLUMNS,
  type ColumnRule,
  type WorkoutTable,
} from '../columns.js';

interface StoreColumn {
  readonly name: string;
  readonly type: string;
  readonly notnull: number;
  readonly pk: number;
  readonly hidden: number;
}

const TABLES = Object.keys(WORKOUT_COLUMNS) as WorkoutTable[];
const rulesOf = (table: WorkoutTable): Record<string, ColumnRule> => WORKOUT_COLUMNS[table];

let dir: string;
let db: DatabaseSync;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'sync-columns-'));
  const path = join(dir, 'store.sqlite');
  await openTestStore({ path }).close();
  db = new DatabaseSync(path, { readOnly: true });
});

afterAll(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

/** `table_xinfo`, because `table_info` leaves out generated columns. */
const storeColumns = (table: string): StoreColumn[] =>
  db.prepare(`PRAGMA table_xinfo("${table}")`).all() as unknown as StoreColumn[];

describe('deleting a set in the store', () => {
  // `set-notes.ts` rests on this: a cleared `set_id` can be the trace of a delete.
  it('clears the set of its reports', () => {
    const keys = db.prepare(`PRAGMA foreign_key_list("self_reports")`).all();

    expect(keys).toContainEqual(
      expect.objectContaining({ from: 'set_id', table: 'sets', on_delete: 'SET NULL' }),
    );
  });
});

describe('the workout column list', () => {
  it.each(TABLES)('lists every column of %s, and none that is gone', (table) => {
    const stored = storeColumns(table).map((column) => column.name);

    expect(Object.keys(rulesOf(table)).sort()).toEqual(stored.sort());
  });

  it.each(TABLES)('gives the synced columns of %s the type and NULL rule they have', (table) => {
    for (const { name, type, notnull, pk } of storeColumns(table)) {
      const rule = rulesOf(table)[name]!;
      if (rule.use !== 'synced') continue;
      const affinity = rule.type === 'json_text' ? 'TEXT' : rule.type.toUpperCase();
      expect({ name, type: affinity, nullable: rule.nullable }).toEqual({
        name,
        type,
        nullable: notnull === 0 && pk === 0,
      });
    }
  });

  it('never sends a generated column, which no store can write', () => {
    const sent = TABLES.flatMap((table) =>
      storeColumns(table)
        .filter((column) => column.hidden !== 0)
        .filter((column) => rulesOf(table)[column.name]?.use === 'synced'),
    );

    expect(sent).toEqual([]);
  });

  it('calls a column JSON exactly when its name says so', () => {
    for (const table of TABLES) {
      for (const [name, rule] of Object.entries(rulesOf(table))) {
        if (rule.use !== 'synced') continue;
        const isJson = name.endsWith('_json') || name === 'payload';
        expect([table, name, rule.type === 'json_text']).toEqual([table, name, isJson]);
      }
    }
  });
});

describe('the two readings of the list', () => {
  it('marks a workout for stated effort but carries it outside the set row', () => {
    const inRow = rowColumns('sets').map((column) => column.name);

    expect(syncedColumns('sets')).toContain('stated_rir');
    expect(inRow).not.toContain('stated_rir');
    expect(inRow).toContain('limb');
    expect(syncedColumns('failure_anchors')).toEqual(['self_reported_rir']);
  });

  it('leaves out what each device works out or already knows', () => {
    for (const name of ['setup_id', 'is_warmup', 'kind', 'session_id']) {
      expect(syncedColumns('sets')).not.toContain(name);
    }
  });
});
