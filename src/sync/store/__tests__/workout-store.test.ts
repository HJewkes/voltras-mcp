// One workout between the real store and its document (VW-1304). All data is made up.
//
// MUTATION CONTROL: see the sibling `.mutations.json`. Writing the reps in a transaction of their own
// fails "leaves the store exactly as it was, whichever write fails".

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EMPTY_PHASE } from '@voltras/workout-analytics';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { type SqlDriver } from '../../../store/driver.js';
import { openNodeDriver } from '../../../store/node-driver.js';
import { LOCAL_USER_ID, SqliteSessionStore } from '../../../store/sqlite-store.js';
import { type StoredSet } from '../../../store/types.js';
import { sha256 } from '../../__tests__/sha256.js';
import { canonicalJson } from '../../document/canonical-json.js';
import { SyncUnreachableError, type PulledDocument } from '../../engine/ports.js';
import { Device, DeviceDied } from '../../testing/device.js';
import { createMemoryServer } from '../../testing/memory-server.js';
import { madeUpSet, madeUpWorkout } from '../../workout/__tests__/made-up-workout.js';
import {
  arrangeWorkout,
  workoutProblems,
  type WorkoutBody,
  type WorkoutContents,
} from '../../workout/schema.js';
import { WorkoutSyncStore } from '../workout-store.js';
import { SqliteDeviceStore, watchWrites } from './sqlite-device-store.js';

const START = '2026-03-02T17:00:00.000Z';
const END = '2026-03-02T18:00:00.000Z';

interface Side {
  readonly db: SqlDriver;
  readonly rows: SqliteSessionStore;
  readonly sync: WorkoutSyncStore;
  readonly rederived: string[][];
  /** Called after every statement that writes. */
  readonly watch: { onWrite: () => void };
}

const sides: Side[] = [];

function openSide(rederive: () => void = () => undefined): Side {
  const db = openNodeDriver(':memory:');
  const watch = { onWrite: (): void => undefined };
  const rows = SqliteSessionStore.openOn(
    watchWrites(db, () => watch.onWrite()),
    ':memory:',
  );
  const rederived: string[][] = [];
  const sync = new WorkoutSyncStore({
    store: rows,
    isWorkoutOpen: () => false,
    rederive: (ids) => {
      rederive();
      rederived.push([...ids]);
    },
  });
  const side: Side = { db, rows, sync, rederived, watch };
  sides.push(side);
  return side;
}

afterEach(async () => {
  for (const { rows } of sides.splice(0)) await rows.close();
});

const pulled = (
  docId: string,
  body: WorkoutBody,
  extra: Partial<PulledDocument<WorkoutBody>> = {},
): PulledDocument<WorkoutBody> => ({
  docId,
  body,
  agreed: { versionId: `version of ${docId}`, bodyHash: 'hash' },
  notes: [],
  resend: false,
  take: [],
  ...extra,
});

const text = (body: WorkoutBody | null): string =>
  canonicalJson(body === null ? null : arrangeWorkout(body));

const bodyIn = async (side: Side, docId: string): Promise<WorkoutBody | null> =>
  (await side.sync.read(docId)).body;

/** Every row of every table, so that nothing written can go unnoticed. */
function everything({ db }: Side): unknown {
  const tables = db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`)
    .all() as { name: string }[];
  return tables.map(({ name }) => [name, db.prepare(`SELECT * FROM ${name}`).all()]);
}

const workout = (...ids: string[]): WorkoutContents =>
  madeUpWorkout({
    sets: ids.map((id) => madeUpSet(id)),
    deletedSets: [],
    reports: [],
    idleReps: [],
    links: [],
    deletedLinks: [],
  });

async function seedPlan({ rows }: Side): Promise<void> {
  await rows.putTrainingProgram({ id: 'prog', name: 'Base', createdAt: START });
  const at = { orderIndex: 0, name: 'x' };
  await rows.putTrainingBlock({ ...at, id: 'block', programId: 'prog', weeksCount: 4 });
  await rows.putTrainingWeek({
    ...at,
    id: 'week',
    blockId: 'block',
    isDeload: false,
    weekIndex: 1,
  });
  await rows.putWorkoutTemplate({ ...at, id: 'template-1', weekId: 'week' });
  await rows.putPlannedExercise({
    id: 'planned-1',
    workoutTemplateId: 'template-1',
    exerciseId: 'made-up-row',
    orderIndex: 0,
    targetSets: 3,
  });
}

function recorded(id: string, extra: Partial<StoredSet> = {}): StoredSet {
  const phase = { ...EMPTY_PHASE, peakVelocity: 0.5 };
  return {
    id,
    sessionId: 'done',
    userId: LOCAL_USER_ID,
    startedAt: START,
    endedAt: END,
    partial: false,
    trainingMode: 'WeightTraining',
    weightLbs: 42.5,
    exerciseId: 'made-up-row',
    reps: [0, 1].map((index) => ({
      id: `${id}-${index}`,
      setId: id,
      index,
      repNumber: index + 1,
      concentric: phase,
      eccentric: phase,
    })),
    ...extra,
  };
}

/** A workout written the way the server writes one, with something in every part of the body. */
async function train(side: Side): Promise<void> {
  const { rows } = side;
  await seedPlan(side);
  await rows.putSession({ id: 'done', startedAt: START, kind: 'training', notes: 'é 💪' });
  await rows.putSet(recorded('exact', { side: 'left', limb: 'left', rigId: 'rig-far-away' }));
  await rows.putSet(recorded('bound'));
  await rows.putSet(recorded('no-lift', { exerciseId: undefined }));
  await rows.putSet(recorded('hand', { capture: 'logged', loggedReps: 8, statedRir: 1, reps: [] }));
  await rows.putSet(recorded('wrong', { capture: 'logged', loggedReps: 1, reps: [] }));
  await rows.putSession({ id: 'done', startedAt: START, endedAt: END, kind: 'training' });
  await rows.putReportedRir(recorded('exact'), 2);
  await rows.putReportedRir(recorded('bound'), '4+');
  await rows.deleteLoggedSet('wrong');
  const at = { userId: LOCAL_USER_ID, sessionId: 'done' };
  await rows.putSelfReport({ ...at, id: 'n', setId: 'exact', kind: 'set_note', recordedAt: END });
  await rows.putSelfReport({ ...at, id: 'c', kind: 'checkin', valueNum: 3, recordedAt: END });
  await rows.putIdleRep({ ...at, id: 'i', observedAt: END, rep: recorded('x').reps[0]! });
  await rows.putProgramAssignment({
    id: 'link',
    sessionId: 'done',
    plannedExerciseId: 'planned-1',
    workoutTemplateId: 'template-1',
    assignedAt: START,
  });
}

describe('a workout through its document', () => {
  it('comes out of an empty store as the very same document', async () => {
    const [from, to] = [openSide(), openSide()];
    await train(from);
    const body = (await bodyIn(from, 'done')) as WorkoutContents;

    expect(workoutProblems(arrangeWorkout(body))).toEqual([]);
    expect(Object.values(body).filter((part) => Array.isArray(part) && part.length === 0)).toEqual(
      [[]], // only deletedLinks
    );
    expect(await to.sync.apply(pulled('done', body))).toBe('applied');

    expect(text(await bodyIn(to, 'done'))).toBe(text(body));
    expect(await to.rows.getReportedRir('exact')).toBe(2);
    expect(await to.rows.getReportedRir('bound')).toBe('4+');
    expect(await to.rows.getSet('hand')).toMatchObject({ statedRir: 1, loggedReps: 8 });
  });

  it('keeps an effort answer on a set that no report can be written for', async () => {
    const side = openSide();
    const set = madeUpSet('s', { exercise_id: null });
    const body = { ...workout(), sets: [{ ...set, statedEffort: { kind: 'exact', rir: 2 } }] };

    await side.sync.apply(pulled('w', body as WorkoutContents));

    expect(text(await bodyIn(side, 'w'))).toBe(text(body as WorkoutContents));
  });

  it('carries a delete of the whole workout, and the workout coming back', async () => {
    const side = openSide();
    const gone: WorkoutBody = {
      deleted: true,
      deletedAt: END,
      deletedSets: ['set-a', 'set-b', 'set-c'].map((id) => ({ id, deletedAt: END })),
    };
    const full = madeUpWorkout({ deletedSets: [] });

    for (const body of [full, gone, full]) {
      expect(await side.sync.apply(pulled('w', body))).toBe('applied');
      expect(text(await bodyIn(side, 'w'))).toBe(text(body));
    }
  });

  it('blanks the set of a note when that set is not here, as deleting the set does', async () => {
    const side = openSide();
    const { reports } = madeUpWorkout();
    await side.sync.apply(pulled('w', { ...workout('set-b'), reports }));

    const kept = (await bodyIn(side, 'w')) as WorkoutContents;
    expect(kept.reports.map(({ id, set_id }) => [id, set_id])).toEqual([
      ['report-1', null],
      ['report-2', null],
    ]);
  });

  it('changes what changed and removes what was deleted', async () => {
    const side = openSide();
    await side.sync.apply(pulled('w', madeUpWorkout()));
    const [a, b] = madeUpWorkout().sets;
    const next = madeUpWorkout({
      sets: [
        { ...a!, reps: a!.reps.slice(1), statedEffort: { kind: 'at_least', rir: 4 } },
        { ...b!, row: { ...b!.row, weight_lbs: 50 }, statedEffort: null },
      ],
      deletedSets: [{ id: 'set-c', deletedAt: END }],
      reports: [],
      links: [],
      idleReps: [],
    });

    expect(await side.sync.apply(pulled('w', next))).toBe('applied');

    expect(text(await bodyIn(side, 'w'))).toBe(text(next));
  });
});

describe('what may leave this device', () => {
  it('has no body for a practice workout, until a real set was taken out of it', async () => {
    const side = openSide();
    await side.rows.putSession({ id: 'done', startedAt: START, endedAt: END });
    await side.rows.putSet(recorded('p', { source: 'mock' }));

    expect(await bodyIn(side, 'done')).toBeNull();
    expect(await side.sync.documentIds()).toEqual([]);

    await side.rows.putSet(recorded('real', { capture: 'logged', loggedReps: 1, reps: [] }));
    await side.rows.deleteLoggedSet('real');

    expect(await bodyIn(side, 'done')).toMatchObject({ deletedSets: [{ id: 'real' }] });
    expect(await side.sync.documentIds()).toEqual(['done']);
  });

  it('has no body for an unfinished or unknown workout', async () => {
    const side = openSide();
    await side.rows.putSession({ id: 'open', startedAt: START });

    expect(await bodyIn(side, 'open')).toBeNull();
    expect(await bodyIn(side, 'nobody')).toBeNull();
  });
});

describe('applying a pulled workout', () => {
  it('leaves the store exactly as it was, whichever write fails', async () => {
    const side = openSide();
    await side.sync.apply(pulled('w', madeUpWorkout()));
    const before = everything(side);
    const next = madeUpWorkout({
      sets: [madeUpSet('set-new'), madeUpSet('set-b', { weight_lbs: 50 })],
      deletedSets: ['set-a', 'set-c'].map((id) => ({ id, deletedAt: END })),
      reports: [],
    });
    let writes = 0;
    for (let failAt = 1; ; failAt += 1) {
      writes = 0;
      side.watch.onWrite = () => {
        writes += 1;
        if (writes === failAt) throw new Error('made-up failure');
      };
      const outcome = await side.sync.apply(pulled('w', next)).catch((error: Error) => {
        expect(error.message).toBe('made-up failure');
        return 'failed';
      });
      side.watch.onWrite = () => undefined;
      if (outcome !== 'failed') {
        expect(outcome).toBe('applied');
        break;
      }
      expect(everything(side), `write ${failAt}`).toEqual(before);
    }

    expect(writes).toBeGreaterThan(20);
    expect(text(await bodyIn(side, 'w'))).toBe(text(next));
  });

  it('marks nothing, and leaves the marks of other workouts as they were', async () => {
    const side = openSide();
    await side.rows.putSession({ id: 'done', startedAt: START, endedAt: END });
    await side.rows.putSet(recorded('mine'));
    const before = await side.sync.read('done');

    await side.sync.apply(pulled('w', madeUpWorkout()));

    expect(await side.sync.markedDocuments()).toEqual(['done']);
    expect(await side.sync.read('done')).toEqual(before);
  });

  it('refuses while the workout has a change of its own', async () => {
    const side = openSide();
    await side.sync.apply(pulled('w', workout('a')));
    await side.rows.patchSetLimb('a', 'left');

    expect(await side.sync.apply(pulled('w', workout('a', 'b')))).toBe('changed');
    expect(await side.rows.getSet('a')).toMatchObject({ limb: 'left' });
  });

  it('keeps a set that the document forgot, and sends the workout again', async () => {
    const side = openSide();
    await side.sync.apply(pulled('w', workout('a', 'b')));

    await side.sync.apply(pulled('w', workout('b')));

    expect((await bodyIn(side, 'w')) as WorkoutContents).toMatchObject({
      sets: [{ row: { id: 'a' } }, { row: { id: 'b' } }],
    });
    expect(await side.sync.markedDocuments()).toEqual(['w']);
  });

  it('waits for a transaction that is already open', async () => {
    const side = openSide();
    let finish!: () => void;
    const open = side.rows.transaction(() => new Promise<void>((resolve) => (finish = resolve)));
    let outcome: string | undefined;
    const applying = side.sync.apply(pulled('w', workout('a'))).then((done) => (outcome = done));
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(outcome).toBeUndefined();

    finish();
    await open;
    expect(await applying).toBe('applied');
  });
});

describe('ids that clash', () => {
  const other = madeUpWorkout({ deletedSets: [] });
  const fresh = { ...workout('set-new') };

  it.each<[string, WorkoutBody, string]>([
    ['a set of another workout', workout('set-a'), 'owned_elsewhere'],
    [
      'a rep of another set',
      { ...fresh, sets: [{ ...madeUpSet('set-new'), reps: madeUpSet('set-a').reps }] },
      'refused',
    ],
    ['a report of another workout', { ...fresh, reports: other.reports }, 'refused'],
    ['a rep outside a set of another workout', { ...fresh, idleReps: other.idleReps }, 'refused'],
    [
      'an owner this store does not know',
      { ...fresh, session: { ...fresh.session, user_id: 'nobody' } },
      'refused',
    ],
  ])('leave everything as it was: %s', async (_name, body, outcome) => {
    const side = openSide();
    await side.sync.apply(pulled('other', other));
    const before = everything(side);

    expect(await side.sync.apply(pulled('w', body))).toBe(outcome);

    expect(everything(side)).toEqual(before);
  });

  it('move a set over when told to, without calling it deleted in the old workout', async () => {
    const side = openSide();
    await side.sync.apply(pulled('old', workout('a', 'b')));

    const take = ['a'];
    expect(await side.sync.apply(pulled('new', workout('a'), { take }))).toBe('applied');

    expect(await bodyIn(side, 'old')).toMatchObject({
      sets: [{ row: { id: 'b' } }],
      deletedSets: [],
    });
    expect(await side.sync.markedDocuments()).toEqual([]);
  });
});

describe('plan links', () => {
  const linked = { ...workout('a'), links: madeUpWorkout().links };

  it('wait for a plan that has not arrived, and join it without marking the workout', async () => {
    const side = openSide();
    await side.sync.apply(pulled('w', linked));
    expect(await side.rows.getAssignmentsForSession('w')).toEqual([]);

    await seedPlan(side);
    await side.sync.tidyUp();

    const joined = await side.rows.getAssignmentsForSession('w');
    expect(joined.map((row) => row.plannedExerciseId ?? row.workoutTemplateId).sort()).toEqual([
      'planned-1',
      'template-1',
    ]);
    expect(text(await bodyIn(side, 'w'))).toBe(text(linked));
    expect(await side.sync.markedDocuments()).toEqual([]);
  });

  it('go one at a time when a stored row holds both', async () => {
    const side = openSide();
    await train(side);
    const { body, changes } = await side.sync.read('done');
    await side.sync.clearMark('done', changes!);
    const [planned, template] = arrangeWorkout(body!) && (body as WorkoutContents).links;
    const next = {
      ...(body as WorkoutContents),
      links: [template!],
      deletedLinks: [{ target: planned!.target, targetId: planned!.targetId, deletedAt: END }],
    };

    await side.sync.apply(pulled('done', next));

    expect(text(await bodyIn(side, 'done'))).toBe(text(next));
    const rows = await side.rows.getAssignmentsForSession('done');
    expect(rows).toMatchObject([{ id: 'link', workoutTemplateId: 'template-1' }]);
    expect(rows[0]!.plannedExerciseId).toBeUndefined();
  });
});

describe('tidying up', () => {
  it('asks for every exercise touched, and asks again after a failure', async () => {
    let fail = true;
    const side = openSide(() => {
      if (fail) throw new Error('made-up failure');
    });
    await side.sync.apply(pulled('w', workout('a')));
    const moved = madeUpSet('a', { exercise_id: 'made-up-press' });
    await side.sync.apply(pulled('w', { ...workout(), sets: [moved] }));

    await expect(side.sync.tidyUp()).rejects.toThrow('made-up failure');
    fail = false;
    await side.sync.tidyUp();
    await side.sync.tidyUp();

    expect(side.rederived).toEqual([['made-up-press', 'made-up-row']]);
  });
});

describe('an answer that was lost, then a restart, then an undo', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sync-restart-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const setNotes = (device: Device, notes: string | null): void =>
    device.store.edit('w', (body) => {
      const contents = body as WorkoutContents;
      return { ...contents, session: { ...contents.session, notes } };
    });

  it.each([
    ['the network went', () => new SyncUnreachableError()],
    ['the app died', () => new DeviceDied('push: answered')],
  ])('ends with the undo on both devices when %s', async (_name, failure) => {
    const server = createMemoryServer({ sha256 });
    const path = join(dir, 'ipad.sqlite');
    const ipadStore = new SqliteDeviceStore(path);
    const ipad = new Device('ipad', server, sha256, ipadStore);
    const mac = new Device('mac', server, sha256, new SqliteDeviceStore());
    ipad.store.startWorkout('w', workout('a'));
    ipad.store.finishWorkout();
    await ipad.sync();
    await mac.sync();

    setNotes(ipad, 'a mistake');
    const lose = (step: string): void => {
      if (step === 'push: answered') throw failure();
    };
    await ipad.sync(lose).catch((error: unknown) => {
      if (!(error instanceof DeviceDied)) throw error;
    });
    await ipadStore.close();

    const restartedStore = new SqliteDeviceStore(path);
    const restarted = new Device('ipad', server, sha256, restartedStore);
    expect((await restartedStore.forEngine.read('w')).sending).not.toBeNull();
    setNotes(restarted, null);
    for (const device of [restarted, mac, restarted]) await device.sync();

    for (const device of [restarted, mac]) {
      const body = device.store.documents().get('w') as WorkoutContents;
      expect(body.session.notes).toBeNull();
    }
    expect((await restartedStore.forEngine.read('w')).sending).toBeNull();
    await restartedStore.close();
    await (mac.store as SqliteDeviceStore).close();
  });
});
