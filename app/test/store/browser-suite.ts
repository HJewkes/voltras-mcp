// Runs in a browser, on expo-sqlite's own SQLite. scripts/check-store.mjs reads `storeReport`.

import { deleteDatabaseAsync, openDatabaseSync } from 'expo-sqlite';
import { JestChaiExpect } from '@vitest/expect';
import * as chai from 'chai';

import { sqlDriverContract } from '../../../src/store/__tests__/sql-driver-contract';
import type { SqlDriver } from '../../../src/store/driver';
import { SCHEMA_VERSION, SqliteSessionStore } from '../../../src/store/sqlite-store';
import { hostContract } from '../host/host-contract';
import { wholeWorkout } from '../runtime/whole-workout';
import { deviceSyncCheck } from '../sync/device-sync-check';
import { expoDriver, openAppDriver } from '../../store/expo-driver';

chai.use(JestChaiExpect);
// Chai's type does not know the matchers vitest adds to it.
const expect = chai.expect as unknown as jest.Expect;

interface Report {
  passed: string[];
  failed: string[];
}
const page = globalThis as { storeReport?: Report };

const tests: [name: string, body: () => void | Promise<void>][] = [];
const names: string[] = [];

function describe(name: string, body: () => void): void {
  names.push(name);
  body();
  names.pop();
}

function it(name: string, body: () => void | Promise<void>): void {
  tests.push([[...names, name].join(' > '), body]);
}

const inMemory = (): SqlDriver =>
  expoDriver(openDatabaseSync(':memory:', { useNewConnection: true }));

/** The tables of schema 1, with one made-up workout. */
const SCHEMA_1 = `
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY, started_at TEXT NOT NULL, ended_at TEXT,
    exercise_id TEXT, exercise_name TEXT, notes TEXT
  );
  CREATE TABLE sets (
    id TEXT PRIMARY KEY, session_id TEXT NOT NULL, started_at TEXT NOT NULL,
    ended_at TEXT NOT NULL, partial INTEGER NOT NULL, partial_reason TEXT,
    training_mode TEXT NOT NULL, weight_lbs REAL NOT NULL, chains_lbs REAL, eccentric_percent REAL
  );
  INSERT INTO sessions VALUES
    ('s-1', '2024-01-02T10:00:00.000Z', '2024-01-02T11:00:00.000Z', 'made-up', 'Made-up row', 'kept');
  INSERT INTO sets VALUES ('set-1', 's-1', '2024-01-02T10:05:00.000Z', '2024-01-02T10:06:00.000Z',
    0, NULL, 'WeightTraining', 42.5, NULL, NULL);
  PRAGMA user_version = 1;
`;

const COLUMNS = `
  SELECT m.name || '.' || c.name AS name FROM sqlite_master m, pragma_table_xinfo(m.name) c
  WHERE m.type = 'table' ORDER BY 1`;

const columns = (db: SqlDriver): unknown[] => db.prepare(COLUMNS).all();
const version = (db: SqlDriver): unknown => db.prepare('PRAGMA user_version').get();

/** Each part has a page of its own, because one page runs out of shared memory. */
const PARTS: Record<string, () => void> = {
  store: storeSuite,
  workout: workoutSuite,
  sync: syncSuite,
};
PARTS[location.hash.slice(1)]!();

function workoutSuite(): void {
  wholeWorkout({ describe, it, expect });
}

function syncSuite(): void {
  deviceSyncCheck({ describe, it, expect });
}

function storeSuite(): void {
  sqlDriverContract({ describe, it, expect: expect as never }, 'expo-sqlite', inMemory);

  hostContract({ describe, it, expect });

  describe("the app's driver", () => {
    it('runs a write once when get finds no row to return', () => {
      const db = inMemory();
      db.exec('CREATE TABLE counted (n INTEGER); INSERT INTO counted VALUES (0)');
      db.exec(`CREATE TABLE log (n); CREATE TRIGGER one_more BEFORE INSERT ON log
      BEGIN UPDATE counted SET n = n + 1; SELECT RAISE(IGNORE); END`);

      expect(db.prepare('INSERT INTO log VALUES (1) RETURNING n').get()).toBe(undefined);

      expect(db.prepare('SELECT n FROM counted').get()).toEqual({ n: 1 });
      db.close();
    });

    it('keeps working past the number of statements it holds', () => {
      const db = inMemory();
      const first = db.prepare('SELECT 0 AS n');
      for (let n = 1; n <= 500; n += 1) db.prepare(`SELECT ${n} AS n`).get();

      expect(first.get()).toEqual({ n: 0 });
      db.close();
    });

    it('takes a bigint that fits a number, and refuses a larger one', () => {
      const db = inMemory();
      const echo = db.prepare('SELECT ? AS value');

      expect(echo.get(7n)).toEqual({ value: 7 });
      expect(() => echo.get(2n ** 60n)).toThrow(RangeError);
      db.close();
    });
  });

  describe('the store on the app driver', () => {
    it('upgrades a file from schema 1 and still has the workout after reopening', async () => {
      const name = 'made-up-v1.sqlite';
      const old = await openAppDriver(name);
      old.exec(SCHEMA_1);
      old.close();

      await SqliteSessionStore.openOn(await openAppDriver(name), name).close();

      const fresh = inMemory();
      SqliteSessionStore.openOn(fresh, 'fresh');
      const upgraded = await openAppDriver(name);
      expect(version(upgraded)).toEqual({ user_version: SCHEMA_VERSION });
      expect(columns(upgraded)).toEqual(columns(fresh));
      const store = SqliteSessionStore.openOn(upgraded, name);
      expect(await store.getSession('s-1')).toMatchObject({ id: 's-1', notes: 'kept' });
      expect(upgraded.prepare('SELECT id, weight_lbs FROM sets').all()).toEqual([
        { id: 'set-1', weight_lbs: 42.5 },
      ]);
      await store.close();
      await deleteDatabaseAsync(name);
    });
  });
}

/** With both values in full, which the message of a failed check cuts short. */
function describeError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const { actual, expected } = error as { actual?: unknown; expected?: unknown };
  try {
    return actual === undefined
      ? `${error.stack}`
      : `${error.stack}\n${JSON.stringify({ actual, expected })}`;
  } catch {
    return `${error.stack}`; // The engine's own state points at itself.
  }
}

async function runAll(): Promise<Report> {
  const report: Report = { passed: [], failed: [] };
  // Waits for expo-sqlite's worker; the contract opens without waiting.
  (await openAppDriver(':memory:')).close();
  for (const [name, body] of tests) {
    try {
      await body();
      report.passed.push(name);
    } catch (error) {
      report.failed.push(`${name}\n${describeError(error)}`);
    }
  }
  return report;
}

void runAll()
  .catch((error: unknown) => ({ passed: [], failed: [`could not start: ${String(error)}`] }))
  .then((report) => {
    page.storeReport = report;
  });
