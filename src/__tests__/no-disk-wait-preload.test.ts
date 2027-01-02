// The preload that keeps the token budget run off the disk's clock (VW-1301).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { openTestStore } from '../store/__tests__/open-test-store.js';

const WAITS = 2;
const NEVER_WAITS = 0;

describe('the preload for a scratch store', () => {
  const original = { exec: DatabaseSync.prototype.exec, prepare: DatabaseSync.prototype.prepare };
  const dir = mkdtempSync(join(tmpdir(), 'no-disk-wait-'));
  const waiting = (db: DatabaseSync) => db.prepare('PRAGMA synchronous').get()?.synchronous;

  beforeAll(async () => {
    const untouched = new DatabaseSync(join(dir, 'before.sqlite'));
    expect(waiting(untouched)).toBe(WAITS);
    untouched.close();
    const preload = '../../scripts/no-disk-wait-preload.mjs';
    await import(preload);
  });
  afterAll(() => {
    Object.assign(DatabaseSync.prototype, original);
    rmSync(dir, { recursive: true, force: true });
  });

  it('turns the wait off on every connection, whichever call comes first', () => {
    for (const first of ['exec', 'prepare'] as const) {
      const db = new DatabaseSync(join(dir, `${first}.sqlite`));
      db[first]('SELECT 1');
      expect(waiting(db)).toBe(NEVER_WAITS);
      db.close();
    }
  });

  it('leaves the store able to open, write and read back', async () => {
    const path = join(dir, 'store.sqlite');
    const at = '2026-06-14T10:00:00.000Z';
    const store = openTestStore({ path });
    await store.putTrainingProgram({ id: 'program', name: 'Synthetic plan', createdAt: at });
    await store.close();

    const again = openTestStore({ path });
    expect(await again.getTrainingProgram('program')).toMatchObject({ name: 'Synthetic plan' });
    await again.close();
  });
});
