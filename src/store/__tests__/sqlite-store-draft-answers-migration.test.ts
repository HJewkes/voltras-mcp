// The v57 -> v58 step: gear, movements to avoid and attachments (VW-1300). Every answer is made up.
//
// PLANNED BREAK: read an unanswered `avoid` as `[]`. "leaves every question unanswered" must fail.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { LOCAL_USER_ID, type StoredTrainingProfile } from '../types.js';
import { openTestStore } from './open-test-store.js';

const AT = '2026-03-02T12:00:00.000Z';
const PROFILE = { userId: LOCAL_USER_ID, updatedAt: AT, daysReliable: 3 };
const ANSWERS = {
  gear: { units: 2, bar: true, freeWeights: ['dumbbell'] },
  avoid: [],
  attachments: { belt: false, rope: true },
} as const;

let dir: string;
let path: string;

function onDb<T>(use: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(path);
  try {
    return use(db);
  } finally {
    db.close();
  }
}

async function profileAfterReopen(): Promise<StoredTrainingProfile> {
  const store = openTestStore({ path });
  const profile = await store.getTrainingProfile(LOCAL_USER_ID);
  await store.close();
  return profile!;
}

async function save(profile: StoredTrainingProfile): Promise<void> {
  const store = openTestStore({ path });
  await store.putTrainingProfile(profile);
  await store.close();
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'vmcp-v58-'));
  path = join(dir, 'store.sqlite');
  await save(PROFILE);
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('v57 -> v58 migration', () => {
  it('opens an older store and leaves every question unanswered', async () => {
    onDb((db) => {
      for (const column of ['gear_json', 'avoid_json', 'attachments_json']) {
        db.exec(`ALTER TABLE training_profile DROP COLUMN ${column}`);
      }
      db.exec('PRAGMA user_version = 57');
    });

    expect(await profileAfterReopen()).toEqual(PROFILE);
    const row = onDb((db) =>
      db.prepare('SELECT gear_json, avoid_json, attachments_json FROM training_profile').get(),
    );
    expect({ ...row }).toEqual({ gear_json: null, avoid_json: null, attachments_json: null });
    expect(onDb((db) => db.prepare('PRAGMA user_version').get())).toMatchObject({
      user_version: 58,
    });
  });

  it('keeps an answer, and tells "none to avoid" from not asked', async () => {
    await save({ ...PROFILE, ...ANSWERS });
    expect(await profileAfterReopen()).toEqual({ ...PROFILE, ...ANSWERS });
  });

  it.each([
    ['gear_json', '{"units":1,"bar":true,"freeWeights":[]}'],
    ['gear_json', '{"units":2}'],
    ['avoid_json', '["squat","a_movement_from_later"]'],
    ['avoid_json', 'not json'],
  ])('reads a broken %s as not asked', async (column, json) => {
    await save({ ...PROFILE, ...ANSWERS });
    onDb((db) => db.prepare(`UPDATE training_profile SET ${column} = ?`).run(json));
    const field = column.replace('_json', '') as 'gear' | 'avoid';
    expect((await profileAfterReopen())[field]).toBeUndefined();
  });
});
