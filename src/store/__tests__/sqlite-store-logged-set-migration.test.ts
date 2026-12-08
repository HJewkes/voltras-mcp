// The v47 -> v48 step: four nullable `sets` columns for a set logged with no device
// (VW-1038). Additive and back-fills nothing: every set already stored was recorded by a
// device, which is what an absent `capture` means. Every value here is synthetic.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { openTestStore } from './open-test-store.js';
import type { StoredSet } from '../types.js';

const AT = '2026-10-03T12:00:00.000Z';
const V48_COLUMNS = ['capture', 'logged_reps', 'stated_rir', 'load_basis'];

const DEVICE_SET: StoredSet = {
  id: 'set-device',
  sessionId: 'sess-1',
  startedAt: AT,
  endedAt: AT,
  partial: false,
  weightLbs: 80,
  firmwareRepCount: 6,
  reps: [],
};

let dir: string;
let path: string;

/** A current store holding a device set, then the v48 columns dropped. */
async function seedV47Store(): Promise<void> {
  const store = openTestStore({ path });
  await store.putSession({ id: 'sess-1', startedAt: AT, kind: 'training' });
  await store.putSet(DEVICE_SET);
  await store.close();
  const db = new DatabaseSync(path);
  for (const column of V48_COLUMNS) db.exec(`ALTER TABLE sets DROP COLUMN ${column}`);
  db.exec('PRAGMA user_version = 47');
  db.close();
}

function rawSetRow(id: string): Record<string, unknown> {
  const db = new DatabaseSync(path);
  const row = db.prepare('SELECT * FROM sets WHERE id = ?').get(id) as Record<string, unknown>;
  db.close();
  return row;
}

function userVersion(): number {
  const db = new DatabaseSync(path);
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number };
  db.close();
  return row.user_version;
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'vmcp-v48-'));
  path = join(dir, 'store.sqlite');
  await seedV47Store();
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('v47 -> v48 migration', () => {
  it('reads an existing set as recorded by a device and stamps v48', async () => {
    const store = openTestStore({ path });
    const [set] = await store.getSetsForSession('sess-1');
    await store.close();

    expect(set?.capture).toBeUndefined();
    expect(set?.loggedReps).toBeUndefined();
    expect(rawSetRow('set-device')).toMatchObject({
      capture: null,
      logged_reps: null,
      stated_rir: null,
      load_basis: null,
    });
    expect(userVersion()).toBe(50);
  });

  it('stores a logged set on the migrated store and reads it back across a re-open', async () => {
    const first = openTestStore({ path });
    await first.putSet({
      ...DEVICE_SET,
      id: 'set-logged',
      firmwareRepCount: undefined,
      capture: 'logged',
      loggedReps: 8,
      statedRir: 2,
      loadBasis: 'bar_and_plates',
    });
    await first.close();

    const second = openTestStore({ path });
    const set = (await second.getSetsForSession('sess-1')).find((s) => s.id === 'set-logged');
    await second.close();

    expect(set).toMatchObject({
      capture: 'logged',
      loggedReps: 8,
      statedRir: 2,
      loadBasis: 'bar_and_plates',
    });
  });

  it('refuses a capture or load basis outside the allowed values', async () => {
    const store = openTestStore({ path });
    await store.close();
    const db = new DatabaseSync(path);
    const write = (column: string, value: string) => () =>
      db.prepare(`UPDATE sets SET ${column} = ? WHERE id = 'set-device'`).run(value);

    expect(write('capture', 'typed')).toThrow(/CHECK/);
    expect(write('load_basis', 'kettlebell')).toThrow(/CHECK/);
    db.close();
  });
});
