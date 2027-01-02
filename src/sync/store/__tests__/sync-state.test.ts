// What the store remembers about each kind of document, kept apart (VW-1304). Made-up data.
//
// MUTATION CONTROL: see the sibling `.mutations.json`.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { type SqlDriver } from '../../../store/driver.js';
import { openNodeDriver } from '../../../store/node-driver.js';
import { SqliteSessionStore } from '../../../store/sqlite-store.js';
import { type DocumentVersion } from '../../document/version.js';
import { type ParkedDocument } from '../../engine/ports.js';
import * as state from '../sync-state.js';

const KINDS = ['workout', 'rig'];

let db: SqlDriver;
let store: SqliteSessionStore;

beforeEach(() => {
  db = openNodeDriver(':memory:');
  store = SqliteSessionStore.openOn(db, ':memory:');
  // All of them first, so that starting one cannot empty what the test is about.
  for (const kind of KINDS) state.startEpoch(db, kind, 'epoch-1');
  for (const kind of KINDS) {
    state.savePosition(db, kind, 42);
    state.mark(db, kind, 'same-id');
    state.saveAgreed(db, kind, 'same-id', { versionId: 'v1', bodyHash: 'h1' });
    state.saveSending(db, kind, 'same-id', { versionId: 'v2' } as DocumentVersion);
    db.prepare(
      `INSERT INTO sync_parked (kind, doc_id, heads_json, reason) VALUES (?, ?, ?, ?)`,
    ).run(kind, 'waits', '[]', 'missing');
  }
});

afterEach(() => store.close());

const about = (kind: string): unknown => ({
  position: state.readPosition(db, kind),
  tracking: state.readTracking(db, kind, 'same-id'),
  parked: state.parkedDocuments(db).filter((parked) => parked.kind === kind),
});

describe('starting over with one kind', () => {
  it('leaves everything about the workouts alone when the rigs start over', () => {
    const before = about('workout');
    expect(before).toMatchObject({ position: { position: 42 }, tracking: { agreed: {} } });

    state.startEpoch(db, 'rig', 'epoch-2');

    expect(about('workout')).toEqual(before);
  });

  it('forgets what the old server had of that kind, but not what changed here', () => {
    state.startEpoch(db, 'rig', 'epoch-2');

    expect(about('rig')).toEqual({
      position: { epoch: 'epoch-2', position: 0 },
      tracking: { changes: 1, agreed: null, sending: null },
      parked: [],
    });
  });

  it('has no epoch and begins at 0 for a kind never synced', () => {
    expect(state.readPosition(db, 'plan')).toEqual({ epoch: null, position: 0 });
  });

  it('moves the place of one kind only', () => {
    state.savePosition(db, 'rig', 50);

    expect(KINDS.map((kind) => state.readPosition(db, kind).position)).toEqual([42, 50]);
  });
});

describe('a document that waits for a choice', () => {
  const waiting: ParkedDocument = {
    kind: 'plan',
    docId: 'p',
    heads: [],
    reason: 'needs_choice',
    question: { versions: [{ versionId: 'v1' } as DocumentVersion], chosen: 'v1' },
  };

  it('keeps the versions whole, and the answer', () => {
    state.park(db, waiting);

    expect(state.parkedDocuments(db)).toContainEqual(waiting);
  });

  it('loses its question when it is parked again without one', () => {
    state.park(db, waiting);
    const again: ParkedDocument = { ...waiting, reason: 'missing', question: null };

    state.park(db, again);

    expect(state.parkedDocuments(db).filter(({ kind }) => kind === 'plan')).toEqual([again]);
  });
});
