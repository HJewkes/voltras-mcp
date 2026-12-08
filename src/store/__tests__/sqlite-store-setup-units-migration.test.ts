// The v49 -> v50 step: a setup card gains its unit count and slot (VW-1054). Existing setup rows,
// cards and all, read back exactly as before with no count stated; nothing is back-filled. Every
// id, label and value here is invented.
//
// MUTATION CONTROL. A migration that skips the `units` column fails "stores a one-unit card" and
// "refuses a unit count other than one or two"; a row mapping that drops `units` fails the first
// of those and the portable round trip's card case.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { LOCAL_USER_ID } from '../sqlite-store.js';
import { openTestStore } from './open-test-store.js';
import type { StoredExerciseSetup } from '../types.js';

const AT = '2026-02-10T12:00:00.000Z';

const V49_EXERCISE_SETUPS = `
  ALTER TABLE exercise_setups DROP COLUMN units;
  ALTER TABLE exercise_setups DROP COLUMN unit_slot;
  PRAGMA user_version = 49;
`;

const SETUPS: StoredExerciseSetup[] = [
  {
    id: 'synthetic-setup-a',
    userId: LOCAL_USER_ID,
    exerciseId: 'synthetic-row',
    label: 'low bench',
    detectedAt: AT,
    confirmedAt: AT,
    clusterVersion: 'setup@1.0.0',
    card: { anchor: 'low', mountHole: 4, cableLengthSetting: 'synthetic-7', mode: 'Normal' },
  },
  {
    id: 'synthetic-setup-b',
    userId: LOCAL_USER_ID,
    exerciseId: 'synthetic-row',
    label: 'setup 2',
    detectedAt: AT,
    clusterVersion: 'setup@1.0.0',
  },
];

let dir: string;
let path: string;

/** Two setup rows written by today's store, then the file put back into v49 shape. */
async function seedV49Store(): Promise<void> {
  const store = openTestStore({ path });
  for (const setup of SETUPS) await store.putExerciseSetup(setup);
  await store.close();
  const db = new DatabaseSync(path);
  db.exec(V49_EXERCISE_SETUPS);
  db.close();
}

function userVersion(): number {
  const db = new DatabaseSync(path);
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number };
  db.close();
  return row.user_version;
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'vmcp-v50-'));
  path = join(dir, 'store.sqlite');
  await seedV49Store();
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('v49 -> v50 migration', () => {
  it('keeps every setup row and card, with no unit count stated', async () => {
    const store = openTestStore({ path });
    const rows = await store.listExerciseSetups({
      userId: LOCAL_USER_ID,
      exerciseId: 'synthetic-row',
    });
    await store.close();

    expect(userVersion()).toBe(54);
    expect(rows).toEqual(SETUPS);
  });

  it('stores a one-unit card with its slot, and a two-unit card without one', async () => {
    const store = openTestStore({ path });
    await store.putExerciseSetup({
      ...SETUPS[0]!,
      card: { anchor: 'low', units: 1, unitSlot: 'left' },
    });
    await store.putExerciseSetup({ ...SETUPS[1]!, card: { anchor: 'mid', units: 2 } });
    const a = await store.getExerciseSetup('synthetic-setup-a');
    const b = await store.getExerciseSetup('synthetic-setup-b');
    await store.close();

    expect(a?.card).toEqual({ anchor: 'low', units: 1, unitSlot: 'left' });
    expect(b?.card).toEqual({ anchor: 'mid', units: 2 });
  });

  it('refuses a unit count other than one or two', async () => {
    await openTestStore({ path }).close();
    const db = new DatabaseSync(path);

    expect(() =>
      db.prepare(`UPDATE exercise_setups SET units = 3 WHERE id = 'synthetic-setup-a'`).run(),
    ).toThrow(/CHECK/);
    db.close();
  });
});
