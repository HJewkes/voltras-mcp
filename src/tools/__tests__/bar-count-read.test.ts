// VW-1102: the bar count and notes read back from the stored rows, after a restart, in the
// session report and in the list of past disagreements. A real store on a temp file.
// Every id, time and number is synthetic.
//
// MUTATION CONTROL. A note stored under another kind, or a pair read as a bar when only one
// row says rigid, fails a test here; see the sibling `.mutations.json`.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Rep } from '@voltras/workout-analytics';
import { afterEach, describe, expect, it } from 'vitest';

import type { ServerState } from '../../state/server-state.js';
import { openTestStore } from '../../store/__tests__/open-test-store.js';
import {
  LOCAL_USER_ID,
  type SessionStore,
  type StoredRep,
  type StoredSet,
} from '../../store/types.js';
import {
  addSetNote,
  barCountForSet,
  listBarDisagreements,
  notesForSets,
} from '../bar-count-read.js';
import { buildSessionResults } from '../report-tools.js';

const T0 = Date.parse('2026-01-05T10:10:00.000Z');
const GAP_MS = 3000;

const dirs: string[] = [];
const stores: SessionStore[] = [];

function dbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'vmcp-bar-count-'));
  dirs.push(dir);
  return join(dir, 'store.sqlite');
}

function open(path: string): SessionStore {
  const store = openTestStore({ path });
  stores.push(store);
  return store;
}

afterEach(async () => {
  for (const store of stores.splice(0)) await store.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function cableRep(setId: string, n: number): StoredRep {
  const phase = {
    samples: [],
    startTime: T0 + n * GAP_MS - 1000,
    endTime: T0 + n * GAP_MS,
    startPosition: 0,
    endPosition: 0.6,
    _totalVelocity: 0,
    _totalForce: 0,
    _totalLoad: 0,
    _movementSampleCount: 0,
    _totalHoldDuration: 0,
    _peakVelocityTime: 0,
    _lastMovementVelocity: 0,
    peakVelocity: 0.5,
    peakForce: 100,
    peakLoad: 100,
  };
  const rep: Rep = {
    repNumber: n,
    concentric: phase,
    eccentric: { ...phase, startPosition: 0.6, endPosition: 0 },
  };
  return { ...rep, id: `${setId}-rep-${n}`, setId, index: n - 1 };
}

interface Unit {
  id: string;
  sessionId: string;
  side: 'left' | 'right';
  deviceId: string;
  count: number;
}

function unitSet(
  unit: Unit,
  groupId: string,
  startedAt: string,
  coupling: 'rigid' | 'independent',
): StoredSet {
  const reps = Array.from({ length: unit.count }, (_, i) => cableRep(unit.id, i + 1));
  const deviceList = reps.map((_, i) => ({ ts: T0 + (i + 1) * GAP_MS, repNumber: i + 1 }));
  return {
    id: unit.id,
    sessionId: unit.sessionId,
    userId: LOCAL_USER_ID,
    startedAt,
    endedAt: startedAt,
    partial: false,
    exerciseId: 'vts-squat',
    weightLbs: 40,
    trainingMode: 'WeightTraining',
    side: unit.side,
    deviceId: unit.deviceId,
    firmwareRepCount: unit.count,
    firmwareRepsJson: JSON.stringify(deviceList),
    bilateralGroupId: groupId,
    groupSource: 'live',
    coupling,
    reps,
  };
}

async function putPair(
  store: SessionStore,
  key: string,
  counts: [number, number],
  startedAt: string,
  coupling: 'rigid' | 'independent' = 'rigid',
): Promise<[StoredSet, StoredSet]> {
  const sessions = [`sess-${key}-L`, `sess-${key}-R`];
  for (const id of sessions)
    await store.putSession({ id, startedAt, endedAt: startedAt, exerciseId: 'vts-squat' });
  const left = unitSet(
    { id: `${key}-L`, sessionId: sessions[0]!, side: 'left', deviceId: 'unit-A', count: counts[0] },
    `group-${key}`,
    startedAt,
    coupling,
  );
  const right = unitSet(
    {
      id: `${key}-R`,
      sessionId: sessions[1]!,
      side: 'right',
      deviceId: 'unit-B',
      count: counts[1],
    },
    `group-${key}`,
    startedAt,
    coupling,
  );
  await store.putSet(left);
  await store.putSet(right);
  return [left, right];
}

describe('a bar set read back from the store (VW-1102)', () => {
  it('keeps the note and the units disagreement across a restart', async () => {
    const path = dbPath();
    const first = open(path);
    const [left] = await putPair(first, 'a', [8, 9], '2026-01-05T10:10:00.000Z');
    await addSetNote(first, left, 'right unit beeped twice', new Date('2026-01-05T10:12:00.000Z'));
    await first.close();
    stores.splice(stores.indexOf(first), 1);

    const reopened = open(path);
    const stored = await reopened.getSet(left.id);
    const pair = await barCountForSet(reopened, stored!);
    const notes = await notesForSets(reopened, pair!.rows);

    expect(pair?.bar).toMatchObject({ count: 8, unitsDisagree: true, higherSetId: 'a-R' });
    expect(notes).toEqual([
      { set_id: 'a-L', text: 'right unit beeped twice', recorded_at: '2026-01-05T10:12:00.000Z' },
    ]);
  });

  it('reads no bar count when only one of the two rows says rigid', async () => {
    const store = open(dbPath());
    const [left, right] = await putPair(store, 'm', [8, 9], '2026-01-05T10:10:00.000Z');
    await store.putSet({ ...right, coupling: 'independent' });

    expect(await barCountForSet(store, left)).toBeUndefined();
  });

  it('reads no bar count for an independent pair', async () => {
    const store = open(dbPath());
    const [left] = await putPair(store, 'b', [8, 9], '2026-01-05T10:10:00.000Z', 'independent');

    expect(await barCountForSet(store, left)).toBeUndefined();
  });

  it('renders the bar as one line with its note in the session report', async () => {
    const store = open(dbPath());
    const [left] = await putPair(store, 'c', [8, 9], '2026-01-05T10:10:00.000Z');
    await addSetNote(store, left, 'rack bumped');
    const state = {
      config: { adapter: 'node' },
      store,
      exercises: { getById: (id: string) => ({ id, name: 'VTS Squat' }) },
    } as unknown as ServerState;

    const results = await buildSessionResults(state, left.sessionId);

    expect(results.exercises[0]?.result).toBe(
      '80 lb x 8 (2 × 40 lb) · units 8/9, counted 8 (left unit 8, right unit 9) · note: "rack bumped"',
    );
  });

  it('lists only the bar sets whose units disagreed, and which unit read higher', async () => {
    const store = open(dbPath());
    await putPair(store, 'd', [8, 8], '2026-01-05T10:10:00.000Z');
    await putPair(store, 'e', [8, 9], '2026-01-06T10:10:00.000Z');
    await putPair(store, 'f', [10, 11], '2026-01-07T10:10:00.000Z');
    await putPair(store, 'g', [8, 9], '2026-01-08T10:10:00.000Z', 'independent');

    const found = await listBarDisagreements(store, { from: '2026-01-01T00:00:00.000Z' });

    expect(found.disagreements.map((d) => [d.started_at, d.counted, d.higher_set_id])).toEqual([
      ['2026-01-06T10:10:00.000Z', 8, 'e-R'],
      ['2026-01-07T10:10:00.000Z', 10, 'f-R'],
    ]);
    expect(found.higher_unit).toEqual([{ unit: 'right', device_id: 'unit-B', sets: 2 }]);
  });
});
