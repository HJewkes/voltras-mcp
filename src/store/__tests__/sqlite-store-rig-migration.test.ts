// The v54 -> v55 step: rigs and equipment weight (VW-1107). Every card and set stored before it
// names no rig, so its bar weight reads as unknown, never 0. Every id, rig and load is invented.
//
// MUTATION CONTROL. A migration that back-fills a rig fails "keeps old sets and cards with no
// rig"; a row mapping that drops `rig_id` fails "stores and reads back"; a re-put that writes
// the excluded value over the frozen one fails "keeps a set's rig through a re-put"; a rig
// table without its CHECKs fails "refuses a rig that holds a number without a mass".

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { openTestStore } from './open-test-store.js';
import {
  LOCAL_USER_ID,
  type StoredExerciseSetup,
  type StoredRig,
  type StoredSet,
} from '../types.js';

const AT = '2026-03-02T12:00:00.000Z';
const SESSION_ID = 'synthetic-session';

const V54_SHAPE = `
  ALTER TABLE sets DROP COLUMN rig_id;
  ALTER TABLE exercise_setups DROP COLUMN rig_id;
  DROP TABLE rigs;
  PRAGMA user_version = 54;
`;

const OLD_SET: StoredSet = {
  id: 'synthetic-set',
  sessionId: SESSION_ID,
  userId: LOCAL_USER_ID,
  startedAt: AT,
  endedAt: AT,
  partial: false,
  weightLbs: 30,
  exerciseId: 'vts-squat',
  side: 'left',
  coupling: 'rigid',
  reps: [],
};

const OLD_SETUP: StoredExerciseSetup = {
  id: 'synthetic-setup',
  userId: LOCAL_USER_ID,
  exerciseId: 'vts-squat',
  label: 'setup 1',
  detectedAt: AT,
  confirmedAt: AT,
  clusterVersion: 'setup@1.0.0',
  card: { anchor: 'high', units: 2, coupling: 'rigid' },
};

const RIG: StoredRig = {
  id: 'synthetic-rig',
  userId: LOCAL_USER_ID,
  name: 'synthetic bar',
  createdAt: AT,
};

let dir: string;
let path: string;

async function seedV54Store(): Promise<void> {
  const store = openTestStore({ path });
  await store.putSession({ id: SESSION_ID, startedAt: AT, endedAt: AT, kind: 'training' });
  await store.putSet(OLD_SET);
  await store.putExerciseSetup(OLD_SETUP);
  await store.close();
  const db = new DatabaseSync(path);
  db.exec(V54_SHAPE);
  db.close();
}

function userVersion(): number {
  const db = new DatabaseSync(path);
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number };
  db.close();
  return row.user_version;
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'vmcp-v55-'));
  path = join(dir, 'store.sqlite');
  await seedV54Store();
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('v54 -> v55 migration (VW-1107)', () => {
  it('keeps old sets and cards with no rig, and starts with no rigs', async () => {
    const store = openTestStore({ path });
    const set = await store.getSet(OLD_SET.id);
    const setup = await store.getExerciseSetup(OLD_SETUP.id);
    const rigs = await store.listRigs(LOCAL_USER_ID);
    await store.close();

    expect(userVersion()).toBe(55);
    expect(set).not.toHaveProperty('rigId');
    expect(setup).toEqual(OLD_SETUP);
    expect(rigs).toEqual([]);
  });

  it('stores and reads back a rig, and the rig on a set and on a card', async () => {
    const store = openTestStore({ path });
    await store.putRig(RIG);
    await store.putSet({ ...OLD_SET, id: 'synthetic-set-new', rigId: RIG.id });
    await store.putExerciseSetup({ ...OLD_SETUP, card: { anchor: 'high', rigId: RIG.id } });
    const set = await store.getSet('synthetic-set-new');
    const setup = await store.getExerciseSetup(OLD_SETUP.id);
    const rig = await store.getRig(RIG.id);
    await store.close();

    expect(set?.rigId).toBe(RIG.id);
    expect(setup?.card).toEqual({ anchor: 'high', rigId: RIG.id });
    expect(rig).toEqual(RIG);
  });

  it('updates a rig in place, keeping when it was first recorded', async () => {
    const store = openTestStore({ path });
    await store.putRig(RIG);
    const weighed: StoredRig = {
      ...RIG,
      movingMassLbs: 11,
      uncertaintyLbs: 1.5,
      method: 'bar_lift_test',
      measuredAt: '2026-03-09T12:00:00.000Z',
      createdAt: '2026-03-09T12:00:00.000Z',
    };
    await store.putRig(weighed);
    const rigs = await store.listRigs(LOCAL_USER_ID);
    await store.close();

    expect(rigs).toEqual([{ ...weighed, createdAt: AT }]);
  });

  it("keeps a set's rig through a re-put that carries none", async () => {
    const store = openTestStore({ path });
    await store.putRig(RIG);
    const frozen = { ...OLD_SET, id: 'synthetic-set-new', rigId: RIG.id };
    await store.putSet(frozen);
    const { rigId: _dropped, ...rePut } = frozen;
    await store.putSet(rePut);
    const set = await store.getSet('synthetic-set-new');
    await store.close();

    expect(set?.rigId).toBe(RIG.id);
  });

  it('refuses a rig that holds a number without a mass, or a mass without its method', async () => {
    await openTestStore({ path }).close();
    const db = new DatabaseSync(path);
    const insert = (columns: string, values: string): void => {
      db.prepare(
        `INSERT INTO rigs (id, user_id, name, created_at, ${columns})
         VALUES ('bad', '${LOCAL_USER_ID}', 'x', '${AT}', ${values})`,
      ).run();
    };

    expect(() => insert('friction_lbs', '2')).toThrow(/CHECK/);
    expect(() => insert('uncertainty_lbs', '2')).toThrow(/CHECK/);
    expect(() => insert('moving_mass_lbs, measured_at', `10, '${AT}'`)).toThrow(/CHECK/);
    expect(() => insert('moving_mass_lbs, method', `10, 'stated'`)).toThrow(/CHECK/);
    expect(() => insert('moving_mass_lbs, method, measured_at', `10, 'guessed', '${AT}'`)).toThrow(
      /CHECK/,
    );
    db.close();
  });
});
