// The column list against the schema of a real, freshly migrated store (VW-1304).

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { openTestStore } from '../../../store/__tests__/open-test-store.js';
import { type ColumnRule } from '../../document/columns.js';
import { PLAN_COLUMNS, type PlanTable } from '../columns.js';

interface StoreColumn {
  readonly name: string;
  readonly type: string;
  readonly notnull: number;
  readonly pk: number;
}

const TABLES = Object.keys(PLAN_COLUMNS) as PlanTable[];
const SLOW_DISK_MS = 60_000;

let dir: string;
let db: DatabaseSync;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'sync-plan-columns-'));
  const path = join(dir, 'store.sqlite');
  await openTestStore({ path }).close();
  db = new DatabaseSync(path, { readOnly: true });
}, SLOW_DISK_MS);

afterAll(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

/** `table_xinfo`, because `table_info` leaves out generated columns. */
const storeColumns = (table: string): StoreColumn[] =>
  db.prepare(`PRAGMA table_xinfo("${table}")`).all() as unknown as StoreColumn[];

describe('the plan column list', () => {
  it.each(TABLES)('lists every column of %s, and none that is gone', (table) => {
    const stored = storeColumns(table).map((column) => column.name);

    expect(Object.keys(PLAN_COLUMNS[table]).sort()).toEqual(stored.sort());
  });

  it.each(TABLES)('gives the columns of %s the type and NULL rule they have', (table) => {
    const rules: Record<string, ColumnRule> = PLAN_COLUMNS[table];
    for (const { name, type, notnull, pk } of storeColumns(table)) {
      const rule = rules[name]!;
      if (rule.use !== 'synced') continue;
      const affinity = rule.type === 'json_text' ? 'TEXT' : rule.type.toUpperCase();
      expect({ name, type: affinity, nullable: rule.nullable }).toEqual({
        name,
        type,
        nullable: notnull === 0 && pk === 0,
      });
      expect([name, rule.type === 'json_text']).toEqual([name, name.endsWith('_json')]);
    }
  });

  it('covers every table that hangs under a program', () => {
    const tables = db
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`)
      .all()
      .map((row) => String(row['name']));
    const planTables = new Set<string>(['training_programs']);
    for (let size = 0; size !== planTables.size; ) {
      size = planTables.size;
      for (const table of tables) {
        const parents = db.prepare(`PRAGMA foreign_key_list("${table}")`).all();
        // A link that is blanked when the plan row goes belongs to the other side's document.
        const owned = parents.some(
          (key) => planTables.has(String(key['table'])) && key['on_delete'] !== 'SET NULL',
        );
        if (owned) planTables.add(table);
      }
    }

    expect([...planTables].sort()).toEqual([...TABLES].sort());
  });
});
