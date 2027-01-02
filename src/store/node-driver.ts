// The Node driver: `node:sqlite` behind `SqlDriver`. The only file the store needs swapped to
// run on another SQLite.

import { DatabaseSync, type StatementSync } from 'node:sqlite';

import { transactionRunner, type SqlDriver, type SqlStatement, type SqlValue } from './driver.js';

/** Opens (or creates) the database at `path`; `:memory:` and `file:` URIs work too. */
export function openNodeDriver(path: string): SqlDriver {
  return driverOn(new DatabaseSync(path));
}

/** For a database that is open already, such as one opened read-only. */
export const driverOn = (db: DatabaseSync): SqlDriver => new NodeDriver(db);

class NodeDriver implements SqlDriver {
  readonly inTransaction: SqlDriver['inTransaction'];

  constructor(private readonly db: DatabaseSync) {
    this.inTransaction = transactionRunner((sql) => db.exec(sql));
  }

  prepare(sql: string): SqlStatement {
    return new NodeStatement(this.db.prepare(sql));
  }

  exec(sql: string): void {
    this.db.exec(sql);
  }

  close(): void {
    this.db.close();
  }
}

class NodeStatement implements SqlStatement {
  constructor(private readonly statement: StatementSync) {}

  run(...args: SqlValue[]): { changes: number } {
    return { changes: Number(this.statement.run(...args).changes) };
  }

  get(...args: SqlValue[]): unknown {
    return this.statement.get(...args);
  }

  all(...args: SqlValue[]): unknown[] {
    return this.statement.all(...args);
  }
}
