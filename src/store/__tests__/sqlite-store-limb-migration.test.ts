// The v51 -> v52 step: `sets.limb` (VW-1055). Every set stored before it reads as having no
// stated limb, so its per-side reads and its report are exactly what they were. Every id,
// lift and load here is invented.
//
// MUTATION CONTROL. A migration that back-fills `limb` fails "reads an old store's sides and
// report as before"; a row mapping that drops `limb` fails "stores and reads back".

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { ServerState } from '../../state/server-state.js';
import { buildSessionResults } from '../../tools/report-tools.js';
import { openTestStore, type SessionStore } from './open-test-store.js';
import { LOCAL_USER_ID, type StoredSet, type StoredSide } from '../types.js';

const AT = '2026-10-05T12:00:00.000Z';
const LATER = '2026-10-05T12:10:00.000Z';
const SESSION_ID = 'sess-old';
const EXERCISE_ID = 'synthetic-curl';

function oldSet(id: string, side: StoredSide, groupId?: string): StoredSet {
  return {
    id,
    sessionId: SESSION_ID,
    userId: LOCAL_USER_ID,
    startedAt: AT,
    endedAt: AT,
    partial: false,
    weightLbs: 25,
    exerciseId: EXERCISE_ID,
    firmwareRepCount: 8,
    side,
    ...(groupId !== undefined ? { bilateralGroupId: groupId, groupSource: 'live' as const } : {}),
    reps: [],
  };
}

const OLD_SETS = [oldSet('s1', 'left', 'g1'), oldSet('s2', 'right', 'g1')];

let dir: string;
let path: string;

/** A paired session written by today's store, then the file put back into v51 shape. */
async function seedV51Store(): Promise<void> {
  const store = openTestStore({ path });
  await store.putSession({ id: SESSION_ID, startedAt: AT, endedAt: AT, kind: 'training' });
  for (const set of OLD_SETS) await store.putSet(set);
  await store.close();
  const db = new DatabaseSync(path);
  db.exec('ALTER TABLE sets DROP COLUMN limb');
  db.exec('PRAGMA user_version = 51');
  db.close();
}

function userVersion(): number {
  const db = new DatabaseSync(path);
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number };
  db.close();
  return row.user_version;
}

function reportState(store: SessionStore): ServerState {
  return {
    config: { adapter: 'node' },
    store,
    exercises: { getById: (id: string) => ({ id, name: 'Synthetic Curl' }) },
  } as unknown as ServerState;
}

async function idsOnSide(store: SessionStore, side: StoredSide): Promise<string[]> {
  const sets = await store.getSetsForExercise({
    userId: LOCAL_USER_ID,
    exerciseId: EXERCISE_ID,
    side,
  });
  return sets.map((set) => set.id);
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'vmcp-v52-'));
  path = join(dir, 'store.sqlite');
  await seedV51Store();
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('v51 -> v52 migration', () => {
  it("reads an old store's sides and report as before, with no limb stated", async () => {
    const store = openTestStore({ path });
    const sets = await store.getSetsForSession(SESSION_ID);
    const left = await idsOnSide(store, 'left');
    const right = await idsOnSide(store, 'right');
    const results = await buildSessionResults(reportState(store), SESSION_ID);
    await store.close();

    expect(userVersion()).toBe(54);
    expect(sets.map((set) => set.limb)).toEqual([undefined, undefined]);
    expect(left).toEqual(['s1']);
    expect(right).toEqual(['s2']);
    expect(results.exercises[0]?.result).toBe('L 25 lb x 8\nR 25 lb x 8');
  });

  it('stores and reads back a stated limb, and its body side wins the side filter', async () => {
    const store = openTestStore({ path });
    await store.putSet({
      ...oldSet('s3', 'right'),
      startedAt: LATER,
      endedAt: LATER,
      limb: 'left',
    });
    const stored = await store.getSet('s3');
    const left = await idsOnSide(store, 'left');
    await store.close();

    expect(stored).toMatchObject({ side: 'right', limb: 'left' });
    expect(left).toEqual(['s1', 's3']);
  });

  it('keeps a both-limbs set out of either side, unless a volume read asks for it', async () => {
    const store = openTestStore({ path });
    await store.putSet({
      ...oldSet('s3', 'right'),
      startedAt: LATER,
      endedAt: LATER,
      limb: 'both',
    });
    const stored = await store.getSet('s3');
    const right = await idsOnSide(store, 'right');
    const forVolume = await store.getSetsForExercise({
      userId: LOCAL_USER_ID,
      exerciseId: EXERCISE_ID,
      side: 'left',
      includeBothLimbs: true,
    });
    await store.close();

    expect(stored?.limb).toBe('both');
    expect(right).toEqual(['s2']);
    expect(forVolume.map((set) => set.id)).toEqual(['s1', 's3']);
  });

  it('refuses a limb other than left, right or both', async () => {
    await openTestStore({ path }).close();
    const db = new DatabaseSync(path);

    expect(() => db.prepare(`UPDATE sets SET limb = 'neither' WHERE id = 's1'`).run()).toThrow(
      /CHECK/,
    );
    db.close();
  });
});
