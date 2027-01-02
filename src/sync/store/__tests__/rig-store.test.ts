// One rig between the real store and its document (VW-1304). Made-up data.
//
// MUTATION CONTROL: see the sibling `.mutations.json`.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { type SqlDriver } from '../../../store/driver.js';
import { openNodeDriver } from '../../../store/node-driver.js';
import { SqliteSessionStore } from '../../../store/sqlite-store.js';
import { LOCAL_USER_ID, type StoredRig } from '../../../store/types.js';
import { type PulledDocument } from '../../engine/ports.js';
import { madeUpRig, weighed } from '../../rig/__tests__/made-up-rig.js';
import { type RigBody } from '../../rig/schema.js';
import { RigSyncStore } from '../rig-store.js';

const AT = '2026-03-02T12:00:00.000Z';
const STORED: StoredRig = {
  id: 'rig-1',
  userId: LOCAL_USER_ID,
  name: 'Long bar',
  createdAt: AT,
  movingMassLbs: 12,
  frictionLbs: 1.5,
  uncertaintyLbs: 0.5,
  method: 'bar_lift_test',
  measuredAt: '2026-03-03T12:00:00.000Z',
};
const BODY = madeUpRig('Long bar', weighed(12));

let db: SqlDriver;
let rows: SqliteSessionStore;
let sync: RigSyncStore;
let isOpen: boolean;

beforeEach(() => {
  isOpen = false;
  db = openNodeDriver(':memory:');
  rows = SqliteSessionStore.openOn(db, ':memory:');
  sync = new RigSyncStore({ store: rows, isWorkoutOpen: () => isOpen });
});
afterEach(() => rows.close());

const pulled = (
  body: RigBody,
  extra: Partial<PulledDocument<RigBody>> = {},
): PulledDocument<RigBody> => ({
  docId: 'rig-1',
  body,
  agreed: { versionId: 'v1', bodyHash: 'h1' },
  notes: [],
  resend: false,
  take: [],
  ...extra,
});

describe('a rig recorded here', () => {
  it('is read as the document it is, with a mark to send it', async () => {
    await rows.putRig(STORED);

    expect(await sync.read('rig-1')).toEqual({
      body: BODY,
      changes: 1,
      agreed: null,
      sending: null,
    });
    expect(await sync.documentIds()).toEqual(['rig-1']);
  });

  it('has no document when the store does not hold it', async () => {
    expect((await sync.read('rig-9')).body).toBeNull();
  });
});

describe('a pulled rig', () => {
  it('is stored as it was recorded, and is not sent back', async () => {
    expect(await sync.apply(pulled(BODY))).toBe('applied');

    expect(await rows.getRig('rig-1')).toEqual(STORED);
    expect(await sync.markedDocuments()).toEqual([]);
  });

  it('replaces the weight, and leaves the sets done on the rig unmarked', async () => {
    await rows.putSession({ id: 'done', startedAt: AT, endedAt: AT });
    const set = {
      id: 's',
      sessionId: 'done',
      startedAt: AT,
      endedAt: AT,
      partial: false,
      reps: [],
    };
    await rows.putSet({ ...set, rigId: 'rig-1' });
    await sync.apply(pulled(BODY));
    db.exec('DELETE FROM sync_marks');

    await sync.apply(pulled(madeUpRig('Long bar', weighed(14))));

    expect(await rows.getRig('rig-1')).toEqual({ ...STORED, movingMassLbs: 14 });
    expect((await rows.getSet('s'))?.rigId).toBe('rig-1');
    expect(db.prepare('SELECT * FROM sync_marks').all()).toEqual([]);
  });

  it('is marked when the engine wants it sent again', async () => {
    await sync.apply(pulled(BODY, { resend: true }));

    expect(await sync.markedDocuments()).toEqual(['rig-1']);
  });

  it('waits while a workout is open, and while this device has a change of its own', async () => {
    await rows.putRig(STORED);

    expect(await sync.apply(pulled(madeUpRig('Renamed')))).toBe('changed');
    isOpen = true;
    expect(await sync.apply(pulled(madeUpRig('Renamed')))).toBe('workout_open');
    expect(await rows.getRig('rig-1')).toEqual(STORED);
  });

  it.each([
    ['a lifter this store does not have', { user_id: 'someone-else' }],
    ['a method this build does not know', { ...weighed(12), method: 'laser' }],
  ])('is refused, with nothing written, when it names %s', async (_name, change) => {
    const before = madeUpRig('Long bar', change);

    expect(await sync.apply(pulled(before))).toBe('refused');

    expect(await rows.getRig('rig-1')).toBeUndefined();
    expect((await sync.read('rig-1')).agreed).toBeNull();
  });
});

describe('a new server', () => {
  it('gets every rig, also those recorded before rigs could be sent', async () => {
    await rows.putRig(STORED);
    db.exec('DELETE FROM sync_marks');

    await sync.startEpoch('epoch-1');

    expect(await sync.markedDocuments()).toEqual(['rig-1']);
  });
});
