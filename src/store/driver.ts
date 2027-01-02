// The small part of SQLite the store needs, so the same store runs on Node and in the app.
//
// `node-driver.ts` is the Node one. Any other driver must pass the same contract suite,
// `__tests__/sql-driver-contract.ts`. This file imports nothing, so a phone can load it.

/** A value a statement can bind. `undefined` is not one: a driver throws a TypeError for it. */
export type SqlValue = null | number | bigint | string | Uint8Array;

export interface SqlStatement {
  run(...args: SqlValue[]): { changes: number };
  /** The first row, or `undefined` when there is none (never `null`). */
  get(...args: SqlValue[]): unknown;
  all(...args: SqlValue[]): unknown[];
}

export interface SqlDriver {
  /** The driver releases the statement itself, at the latest in `close`. */
  prepare(sql: string): SqlStatement;
  /** Runs one or more statements that take no values and return no rows. */
  exec(sql: string): void;
  /**
   * Runs `fn` in a transaction that holds the write lock from the start. A throw undoes it and
   * is rethrown as it was. A call inside another is a savepoint: its throw undoes only its own
   * writes. Never mix it with a transaction opened through `exec`.
   */
  inTransaction<T>(fn: () => T): T;
  close(): void;
}

/** Builds `inTransaction` from a driver's own `exec`, so every driver nests the same way. */
export function transactionRunner(exec: (sql: string) => void): SqlDriver['inTransaction'] {
  let depth = 0;
  return <T>(fn: () => T): T => {
    const level = depth;
    openLevel(exec, level);
    depth = level + 1;
    try {
      const result = fn();
      // An async callback would be committed before its later writes ran.
      if (isThenable(result)) throw new TypeError('inTransaction needs a synchronous callback');
      keepLevel(exec, level);
      return result;
    } catch (err) {
      undoLevel(exec, level);
      throw err;
    } finally {
      depth = level;
    }
  };
}

function openLevel(exec: (sql: string) => void, level: number): void {
  exec(level === 0 ? 'BEGIN IMMEDIATE' : `SAVEPOINT driver_sp_${level}`);
}

function keepLevel(exec: (sql: string) => void, level: number): void {
  exec(level === 0 ? 'COMMIT' : `RELEASE driver_sp_${level}`);
}

function undoLevel(exec: (sql: string) => void, level: number): void {
  const savepoint = `driver_sp_${level}`;
  try {
    exec(level === 0 ? 'ROLLBACK' : `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}`);
  } catch {
    // SQLite itself ends the transaction on some errors, such as a full disk. The caller
    // needs that first error, not "no transaction is active".
  }
}

export function isThenable(value: unknown): boolean {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}
