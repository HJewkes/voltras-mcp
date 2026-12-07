// The v46 -> v47 step: `training_profile.return_break_months` (VW-1003). Additive and back-fills
// nothing: a past break (`last_break_months`) is not copied into it, because it is not a return.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { openTestStore } from './open-test-store.js';
import { LOCAL_USER_ID } from '../types.js';

const AT = '2026-10-03T12:00:00.000Z';

let dir: string;
let path: string;

/** A current store with a profile row holding a past break, then the v47 column dropped. */
async function seedV46Store(): Promise<void> {
  const store = openTestStore({ path });
  await store.putTrainingProfile({ userId: LOCAL_USER_ID, updatedAt: AT, lastBreakMonths: 24 });
  await store.close();
  const db = new DatabaseSync(path);
  db.exec('ALTER TABLE training_profile DROP COLUMN return_break_months');
  db.exec('PRAGMA user_version = 46');
  db.close();
}

function userVersion(): number {
  const db = new DatabaseSync(path);
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number };
  db.close();
  return row.user_version;
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'vmcp-v47-'));
  path = join(dir, 'store.sqlite');
  await seedV46Store();
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('v46 -> v47 migration', () => {
  it('keeps the past break, leaves the return break unanswered and stamps v47', async () => {
    const store = openTestStore({ path });
    const profile = await store.getTrainingProfile(LOCAL_USER_ID);
    await store.close();

    expect(profile).toMatchObject({ lastBreakMonths: 24 });
    expect(profile?.returnBreakMonths).toBeUndefined();
    expect(userVersion()).toBe(48);
  });

  it('round-trips a return break across a re-open', async () => {
    const first = openTestStore({ path });
    const profile = await first.getTrainingProfile(LOCAL_USER_ID);
    await first.putTrainingProfile({ ...profile!, returnBreakMonths: 9 });
    await first.close();

    const second = openTestStore({ path });
    const reread = await second.getTrainingProfile(LOCAL_USER_ID);
    await second.close();

    expect(reread?.returnBreakMonths).toBe(9);
  });
});
