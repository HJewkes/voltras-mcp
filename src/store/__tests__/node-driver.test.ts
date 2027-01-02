// The Node driver against the contract every `SqlDriver` must meet, and the store opened on a
// driver it is handed.

import { describe, expect, it } from 'vitest';

import type { SqlDriver } from '../driver.js';
import { openNodeDriver } from '../node-driver.js';
import { SqliteSessionStore } from '../sqlite-store.js';
import { sqlDriverContract } from './sql-driver-contract.js';

sqlDriverContract({ describe, it, expect }, 'node', () => openNodeDriver(':memory:'));

/** `driver`, with a count of `close` calls. */
function watched(driver: SqlDriver): SqlDriver & { closes: number } {
  const watch = {
    closes: 0,
    prepare: (sql: string) => driver.prepare(sql),
    exec: (sql: string) => driver.exec(sql),
    inTransaction: <T>(fn: () => T): T => driver.inTransaction(fn),
    close: () => {
      watch.closes += 1;
      driver.close();
    },
  };
  return watch;
}

describe('a store opened on a driver', () => {
  it('builds its schema there, keeps a session, and closes the driver', async () => {
    const driver = watched(openNodeDriver(':memory:'));
    const store = SqliteSessionStore.openOn(driver, 'made-up');

    await store.putSession({ id: 's-1', startedAt: '2026-01-05T10:00:00.000Z' });

    expect(await store.getSession('s-1')).toMatchObject({ id: 's-1' });
    await store.close();
    expect(driver.closes).toBe(1);
  });

  it('closes the driver when it refuses the database', () => {
    const driver = watched(openNodeDriver(':memory:'));
    driver.exec('PRAGMA user_version = 9999');

    expect(() => SqliteSessionStore.openOn(driver, 'made-up')).toThrow(
      expect.objectContaining({ code: 'SCHEMA_INCOMPATIBLE' }),
    );
    expect(driver.closes).toBe(1);
  });
});
