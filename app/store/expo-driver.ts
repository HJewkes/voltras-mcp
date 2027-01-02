// The app's driver: expo-sqlite behind the store's `SqlDriver`.

import { openDatabaseAsync, type SQLiteDatabase, type SQLiteStatement } from 'expo-sqlite';

import {
  transactionRunner,
  type SqlDriver,
  type SqlStatement,
  type SqlValue,
} from '../../src/store/driver';
import { refuseOtherDatabase } from '../runtime/real-units';
import { reuseResultMemory } from './reuse-result-memory';

/** Enough for the store's usual statements. Past it, the one used longest ago is released. */
const KEPT_STATEMENTS = 200;

/** Waits, because in a browser the first call fails until expo-sqlite's worker has loaded. */
export async function openAppDriver(name: string): Promise<SqlDriver> {
  refuseOtherDatabase(name);
  reuseResultMemory();
  return expoDriver(await openDatabaseAsync(name, { useNewConnection: true }));
}

/** `db` belongs to the driver from here, and must be opened with `useNewConnection`. */
export function expoDriver(db: SQLiteDatabase): SqlDriver {
  const statements = new StatementCache(db);
  return {
    prepare(sql) {
      // Now, so bad SQL or a closed database fails here as it does on Node.
      statements.take(sql);
      return new ExpoStatement(statements, sql);
    },
    exec: (sql) => db.execSync(sql),
    inTransaction: transactionRunner((sql) => db.execSync(sql)),
    close() {
      statements.releaseAll();
      db.closeSync();
    },
  };
}

/**
 * Keeps one native statement for each SQL text. expo-sqlite frees a statement only when told to,
 * and the store prepares on every call and never says when it is done.
 */
class StatementCache {
  private readonly kept = new Map<string, SQLiteStatement>();

  constructor(private readonly db: SQLiteDatabase) {}

  take(sql: string): SQLiteStatement {
    const statement = this.kept.get(sql) ?? this.db.prepareSync(sql);
    // Moved to the end, so the first one is always the one used longest ago.
    this.kept.delete(sql);
    this.kept.set(sql, statement);
    if (this.kept.size > KEPT_STATEMENTS) this.release(this.kept.keys().next().value!);
    return statement;
  }

  release(sql: string): void {
    const statement = this.kept.get(sql);
    this.kept.delete(sql);
    try {
      statement?.finalizeSync();
    } catch {
      // Freeing a statement that failed can report that first failure again.
    }
  }

  releaseAll(): void {
    for (const sql of [...this.kept.keys()]) this.release(sql);
  }
}

class ExpoStatement implements SqlStatement {
  constructor(
    private readonly statements: StatementCache,
    private readonly sql: string,
  ) {}

  run(...args: SqlValue[]): { changes: number } {
    return { changes: this.execute(args).changes };
  }

  get(...args: SqlValue[]): unknown {
    // Not getFirstSync: when there is no row it runs the statement again, and a write would repeat.
    return this.execute(args).rows[0];
  }

  all(...args: SqlValue[]): unknown[] {
    return this.execute(args).rows;
  }

  private execute(args: SqlValue[]): { changes: number; rows: unknown[] } {
    const values = args.map(bindable);
    try {
      const result = this.statements.take(this.sql).executeSync(values);
      // Always to the last row: a statement left partway keeps its table locked.
      return { changes: result.changes, rows: result.getAllSync() };
    } catch (error) {
      this.statements.release(this.sql);
      throw error;
    }
  }
}

/** expo-sqlite would store `undefined` as NULL and cannot take a bigint. */
function bindable(value: SqlValue): null | number | string | Uint8Array {
  if (typeof value === 'bigint') {
    const number = Number(value);
    if (Number.isSafeInteger(number)) return number;
    throw new RangeError(`${value} is too large for the app's database`);
  }
  if (value === null || ['number', 'string'].includes(typeof value)) return value;
  if (value instanceof Uint8Array) return value;
  throw new TypeError(`A statement cannot take a value of type ${typeof value}`);
}
