// The v52 -> v53 step: how two units are joined (VW-1097), on the setup card and on each set.
// Every card and set stored before it reads with no coupling, even on a catalog bar lift: absent
// is its own state and is never guessed on read. Every id, lift and load here is invented.
//
// MUTATION CONTROL. A migration that back-fills `coupling` fails "keeps old sets and cards with
// no coupling"; a row mapping that drops it fails "stores and reads back"; a re-put that writes
// the excluded value over the stored one fails "keeps a set's coupling through a re-put".

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { openTestStore } from './open-test-store.js';
import { LOCAL_USER_ID, type StoredExerciseSetup, type StoredSet } from '../types.js';

const AT = '2026-03-02T12:00:00.000Z';
const SESSION_ID = 'synthetic-session';
const BAR_LIFT = 'vts-squat';

const V52_SHAPE = `
  ALTER TABLE sets DROP COLUMN coupling;
  ALTER TABLE exercise_setups DROP COLUMN coupling;
  PRAGMA user_version = 52;
`;

function barSet(id: string, side: 'left' | 'right'): StoredSet {
  return {
    id,
    sessionId: SESSION_ID,
    userId: LOCAL_USER_ID,
    startedAt: AT,
    endedAt: AT,
    partial: false,
    weightLbs: 30,
    exerciseId: BAR_LIFT,
    side,
    bilateralGroupId: 'synthetic-group',
    groupSource: 'live',
    reps: [],
  };
}

const OLD_SETS = [barSet('synthetic-set-l', 'left'), barSet('synthetic-set-r', 'right')];

const OLD_SETUP: StoredExerciseSetup = {
  id: 'synthetic-setup',
  userId: LOCAL_USER_ID,
  exerciseId: BAR_LIFT,
  label: 'setup 1',
  detectedAt: AT,
  confirmedAt: AT,
  clusterVersion: 'setup@1.0.0',
  card: { anchor: 'high', units: 2 },
};

let dir: string;
let path: string;

/** A bar pair and a card written by today's store, then the file put back into v52 shape. */
async function seedV52Store(): Promise<void> {
  const store = openTestStore({ path });
  await store.putSession({ id: SESSION_ID, startedAt: AT, endedAt: AT, kind: 'training' });
  for (const set of OLD_SETS) await store.putSet(set);
  await store.putExerciseSetup(OLD_SETUP);
  await store.close();
  const db = new DatabaseSync(path);
  db.exec(V52_SHAPE);
  db.close();
}

function userVersion(): number {
  const db = new DatabaseSync(path);
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number };
  db.close();
  return row.user_version;
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'vmcp-v53-'));
  path = join(dir, 'store.sqlite');
  await seedV52Store();
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('v52 -> v53 migration', () => {
  it('keeps old sets and cards with no coupling, even on a catalog bar lift', async () => {
    const store = openTestStore({ path });
    const sets = await store.getSetsForSession(SESSION_ID);
    const setup = await store.getExerciseSetup(OLD_SETUP.id);
    await store.close();

    expect(userVersion()).toBe(53);
    expect(sets.map((set) => set.id).sort()).toEqual(['synthetic-set-l', 'synthetic-set-r']);
    expect(sets.every((set) => !('coupling' in set))).toBe(true);
    expect(setup).toEqual(OLD_SETUP);
  });

  it('stores and reads back a coupling on a set and on a card', async () => {
    const store = openTestStore({ path });
    await store.putSet({ ...barSet('synthetic-set-new', 'left'), coupling: 'independent' });
    await store.putExerciseSetup({ ...OLD_SETUP, card: { anchor: 'high', coupling: 'rigid' } });
    const set = await store.getSet('synthetic-set-new');
    const setup = await store.getExerciseSetup(OLD_SETUP.id);
    await store.close();

    expect(set?.coupling).toBe('independent');
    expect(setup?.card).toEqual({ anchor: 'high', coupling: 'rigid' });
  });

  it("keeps a set's coupling through a re-put that carries none", async () => {
    const store = openTestStore({ path });
    const frozen = { ...barSet('synthetic-set-new', 'right'), coupling: 'rigid' as const };
    await store.putSet(frozen);
    const { coupling: _dropped, ...rePut } = frozen;
    await store.putSet(rePut);
    const set = await store.getSet('synthetic-set-new');
    await store.close();

    expect(set?.coupling).toBe('rigid');
  });

  it('refuses a coupling other than rigid or independent', async () => {
    await openTestStore({ path }).close();
    const db = new DatabaseSync(path);

    expect(() =>
      db.prepare(`UPDATE sets SET coupling = 'loose' WHERE id = 'synthetic-set-l'`).run(),
    ).toThrow(/CHECK/);
    expect(() =>
      db
        .prepare(`UPDATE exercise_setups SET coupling = 'loose' WHERE id = 'synthetic-setup'`)
        .run(),
    ).toThrow(/CHECK/);
    db.close();
  });
});
