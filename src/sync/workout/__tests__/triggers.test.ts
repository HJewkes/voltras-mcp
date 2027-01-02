// Which edits mark a workout for sync, and which deletes are written down (VW-1304).
//
// Every edit goes through the store's own methods where one exists. All data is made up.
//
// MUTATION CONTROL: see the sibling `.mutations.json`. Leaving out the `failure_anchors` triggers
// fails "marks a finished workout when an exact effort is added".

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { EMPTY_PHASE } from '@voltras/workout-analytics';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { openSqliteTestStore } from '../../../store/__tests__/open-test-store.js';
import { LOCAL_USER_ID, type SqliteSessionStore } from '../../../store/sqlite-store.js';
import type { StoredSession, StoredSet } from '../../../store/types.js';
import { syncedColumns, WORKOUT_COLUMNS, type WorkoutTable } from '../columns.js';
import { WORKOUT_TRIGGERS } from '../triggers.js';

const START = '2026-03-02T17:00:00.000Z';
const END = '2026-03-02T18:00:00.000Z';

const session = (id: string, extra: Partial<StoredSession> = {}): StoredSession => ({
  id,
  startedAt: START,
  endedAt: END,
  exerciseId: 'ex-row',
  exerciseName: 'Row',
  kind: 'training',
  ...extra,
});

const set = (id: string, sessionId: string, extra: Partial<StoredSet> = {}): StoredSet => ({
  id,
  sessionId,
  userId: LOCAL_USER_ID,
  startedAt: START,
  endedAt: END,
  partial: false,
  trainingMode: 'WeightTraining',
  weightLbs: 40,
  exerciseId: 'ex-row',
  reps: [
    {
      id: `${id}-rep`,
      setId: id,
      index: 0,
      repNumber: 1,
      concentric: { ...EMPTY_PHASE, peakVelocity: 0.5 },
      eccentric: { ...EMPTY_PHASE, peakVelocity: 0.3 },
    },
  ],
  ...extra,
});
const logged = (id: string, sessionId: string): StoredSet =>
  set(id, sessionId, { capture: 'logged', loggedReps: 8, reps: [] });

let dir: string;
let store: SqliteSessionStore;
let db: DatabaseSync;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'sync-triggers-'));
  const path = join(dir, 'store.sqlite');
  store = openSqliteTestStore({ path });
  db = new DatabaseSync(path);
  await store.putSession(session('done'));
  await store.putSet(set('set-1', 'done'));
  await store.putSession(session('open', { endedAt: undefined }));
  await store.putSet(set('set-open', 'open'));
});

afterEach(async () => {
  db.close();
  await store.close();
  rmSync(dir, { recursive: true, force: true });
});

const changes = (docId: string): number =>
  (
    db
      .prepare(`SELECT changes FROM sync_marks WHERE kind = 'workout' AND doc_id = ?`)
      .get(docId) as { changes: number } | undefined
  )?.changes ?? 0;

const deletions = (docId: string): string[] =>
  (
    db
      .prepare('SELECT item, item_id FROM sync_deletions WHERE doc_id = ? ORDER BY item, item_id')
      .all(docId) as { item: string; item_id: string }[]
  ).map((row) => `${row.item} ${row.item_id}`);

const links = (docId: string): string[] =>
  (
    db
      .prepare('SELECT target, target_id FROM sync_links WHERE session_id = ? ORDER BY target')
      .all(docId) as { target: string; target_id: string }[]
  ).map((row) => `${row.target} ${row.target_id}`);

async function seedPlan(): Promise<void> {
  await store.putTrainingProgram({ id: 'prog', name: 'Base', createdAt: START });
  await store.putTrainingBlock({
    id: 'block',
    programId: 'prog',
    orderIndex: 0,
    name: 'B',
    weeksCount: 4,
  });
  await store.putTrainingWeek({
    id: 'week',
    blockId: 'block',
    orderIndex: 0,
    name: 'W',
    isDeload: false,
    weekIndex: 1,
  });
  await store.putWorkoutTemplate({ id: 'tmpl', weekId: 'week', name: 'A', orderIndex: 0 });
  await store.putPlannedExercise({
    id: 'pex',
    workoutTemplateId: 'tmpl',
    exerciseId: 'ex-row',
    orderIndex: 0,
    targetSets: 3,
  });
}

const link = (id: string, sessionId: string) => ({
  id,
  sessionId,
  userId: LOCAL_USER_ID,
  plannedExerciseId: 'pex',
  workoutTemplateId: 'tmpl',
  assignedAt: START,
});

/** Runs `edit` and says whether the workout's counter rose. */
async function marks(docId: string, edit: () => unknown): Promise<boolean> {
  const before = changes(docId);
  await edit();
  return changes(docId) > before;
}

describe('a late edit marks its workout', () => {
  const report = (kind: string) => ({
    id: `report-${kind}`,
    userId: LOCAL_USER_ID,
    sessionId: 'done',
    setId: 'set-1',
    kind,
    valueText: 'made up',
    recordedAt: END,
  });

  const EDITS: [string, () => Promise<unknown>][] = [
    ['the lifter changes', () => store.patchSession('done', { lifter: 'guest' })],
    ['the carbs change', () => store.patchSession('done', { preSessionCarbs: { level: 'low' } })],
    ['its kind changes', () => store.setSessionKind(['done'], 'test')],
    ['its notes change', () => store.putSession(session('done', { notes: 'made up' }))],
    ['its end moves', () => store.moveSessionEnd('done', START)],
    ['a set changes lifter', () => store.patchSetLifter('set-1', 'guest')],
    ['a set changes limb', () => store.patchSetLimb('set-1', 'left')],
    ['a set is paired', () => store.patchSetBilateralGroup('set-1', 'group', 'live')],
    ['a load is corrected', () => store.putSet(set('set-1', 'done', { weightLbs: 45 }))],
    ['a set is added', () => store.putSet(set('set-2', 'done'))],
    ['an exact effort is added', () => store.putReportedRir(set('set-1', 'done'), 2)],
    ['a check-in is added', () => store.putSelfReport(report('soreness'))],
    ['a rep outside a set is added', () => putIdleRep()],
  ];
  const putIdleRep = (): Promise<void> =>
    store.putIdleRep({
      id: 'idle',
      userId: LOCAL_USER_ID,
      sessionId: 'done',
      observedAt: END,
      rep: set('x', 'done').reps[0]!,
    });

  it.each(EDITS)('marks a finished workout when %s', async (_name, edit) => {
    expect(await marks('done', edit)).toBe(true);
    expect(changes('open')).toBe(0);
  });

  it('marks it when an exact effort is changed, becomes "4 or more", or is cleared', async () => {
    const edited = set('set-1', 'done');
    await store.putReportedRir(edited, 2);

    expect(await marks('done', () => store.putReportedRir(edited, 1))).toBe(true);
    expect(await marks('done', () => store.putReportedRir(edited, '4+'))).toBe(true);
    expect(await marks('done', () => store.putReportedRir(edited, null))).toBe(true);
  });

  it('marks it when a plan link is added, and when one is removed', async () => {
    await seedPlan();
    await store.putSession(session('unused'));

    expect(await marks('unused', () => store.putProgramAssignment(link('a', 'unused')))).toBe(true);
    expect(await marks('unused', () => store.removeUnusedAssignments(['a'], END))).toBe(true);
  });

  it('marks the workout that holds the set now when an effort is cleared after a move', async () => {
    await store.putSession(session('later'));
    await store.putReportedRir(set('set-1', 'done'), '4+');
    await store.putSet(set('set-1', 'later'));

    const cleared = (): Promise<void> => store.putReportedRir(set('set-1', 'later'), null);
    expect(await marks('later', cleared)).toBe(true);
  });

  it('counts every edit, so a mark is not cleared under a newer one', async () => {
    const before = changes('done');
    await store.patchSetLimb('set-1', 'left');
    await store.patchSetLimb('set-1', 'right');

    expect(changes('done')).toBe(before + 2);
  });

  it('undoes the mark together with the edit', async () => {
    const before = changes('done');
    const edit = store.transaction(async (tx) => {
      await tx.patchSetLimb('set-1', 'left');
      throw new Error('made-up failure');
    });

    await expect(edit).rejects.toThrow('made-up failure');
    expect(changes('done')).toBe(before);
  });
});

describe('every synced column is watched', () => {
  const TABLES = Object.keys(WORKOUT_COLUMNS) as WorkoutTable[];
  // Covered above: an anchor marks only when the answer really differs, and a link likewise.
  const COMPARED: readonly WorkoutTable[] = ['failure_anchors', 'program_assignments'];

  beforeEach(async () => {
    const at = { userId: LOCAL_USER_ID, sessionId: 'done' };
    await store.putIdleRep({ ...at, id: 'i', observedAt: END, rep: set('x', 'done').reps[0]! });
    await store.putSelfReport({ ...at, id: 'r', setId: 'set-1', kind: 'note', recordedAt: END });
  });

  it.each(TABLES.filter((table) => !COMPARED.includes(table)))('in %s', async (table) => {
    for (const column of syncedColumns(table)) {
      const edit = (): void => db.exec(`UPDATE ${table} SET ${column} = ${column}`);
      expect([column, await marks('done', edit)]).toEqual([column, true]);
    }
  });

  it.each(TABLES)('and no column that is worked out or stays here, in %s', async (table) => {
    const rules = Object.entries(WORKOUT_COLUMNS[table]).filter(
      ([name, rule]) => (rule.use === 'derived' || rule.use === 'local') && name !== 'is_warmup',
    );
    for (const [column] of rules) {
      const edit = (): void => db.exec(`UPDATE ${table} SET ${column} = ${column}`);
      expect([column, await marks('done', edit)]).toEqual([column, false]);
    }
  });
});

describe('what does not mark a workout', () => {
  it('marks nothing while the workout is open, and marks it once it ends', async () => {
    await store.patchSetLimb('set-open', 'left');
    await store.putReportedRir(set('set-open', 'open'), 2);
    expect(changes('open')).toBe(0);

    await store.putSession(session('open'));
    expect(changes('open')).toBe(1);
  });

  it('marks nothing when setups are worked out', async () => {
    await store.putExerciseSetup({
      id: 'setup-1',
      userId: LOCAL_USER_ID,
      exerciseId: 'ex-row',
      label: 'Setup 1',
      detectedAt: END,
      clusterVersion: 'setup@1',
    });

    expect(await marks('done', () => store.stampSetSetup('set-1', 'setup-1'))).toBe(false);
  });

  it('marks nothing when a verdict without an answer is written', async () => {
    const anchor = {
      id: 'anchor',
      userId: LOCAL_USER_ID,
      setId: 'set-1',
      exerciseId: 'ex-row',
      observedAt: END,
      source: 'harvested' as const,
      filterInputs: {},
      filterVerdict: 'failure' as const,
      filterVersion: 'test@1',
    };

    expect(await marks('done', () => store.putFailureAnchor(anchor))).toBe(false);
  });

  it('marks nothing when a deleted plan row blanks a link, and keeps the link', async () => {
    await seedPlan();
    await store.putProgramAssignment(link('a', 'done'));

    expect(await marks('done', () => store.deletePlannedExercise('pex'))).toBe(false);

    const row = db.prepare('SELECT planned_exercise_id AS id FROM program_assignments').get();
    expect({ ...row }).toEqual({ id: null });
    expect(links('done')).toEqual(['planned_exercise pex', 'workout_template tmpl']);
    expect(deletions('done')).toEqual([]);
  });
});

describe('a set moved to another workout', () => {
  beforeEach(() => store.putSession(session('later')));

  it('marks both workouts and is written as deleted from the old one only', async () => {
    const before = changes('done');
    expect(await marks('later', () => store.putSet(set('set-1', 'later')))).toBe(true);

    expect(changes('done')).toBeGreaterThan(before);
    expect(deletions('done')).toEqual(['set set-1']);
    expect(deletions('later')).toEqual([]);
  });

  it('is no longer deleted from the old one once it is moved back', async () => {
    await store.putSet(set('set-1', 'later'));
    await store.putSet(set('set-1', 'done'));

    expect(deletions('done')).toEqual([]);
    expect(deletions('later')).toEqual(['set set-1']);
  });

  it('leaves no record in an open workout, which nobody has been sent', async () => {
    await store.putSet(set('set-open', 'done'));

    expect(deletions('open')).toEqual([]);
    expect(changes('open')).toBe(0);
  });
});

describe('deletes that are written down', () => {
  it('writes down a deleted set with the time, and forgets it if the set returns', async () => {
    await store.putSet(logged('by-hand', 'done'));
    await store.deleteLoggedSet('by-hand');

    expect(deletions('done')).toEqual(['set by-hand']);
    const { at } = db.prepare('SELECT deleted_at AS at FROM sync_deletions').get() as {
      at: string;
    };
    expect(new Date(at).toISOString()).toBe(at);

    await store.putSet(logged('by-hand', 'done'));
    expect(deletions('done')).toEqual([]);
  });

  it('writes down a whole workout with every set it had', async () => {
    const day = session('day', { exerciseId: undefined, exerciseName: 'Free weights' });
    await store.putSession(day);
    await store.putSet(logged('hand-1', 'day'));
    await store.putSet(logged('hand-2', 'day'));
    await seedPlan();
    await store.putProgramAssignment(link('a', 'day'));
    await store.deleteLoggedSet('hand-1');

    expect(await marks('day', () => db.exec(`DELETE FROM sessions WHERE id = 'day'`))).toBe(true);
    expect(deletions('day')).toEqual(['document day', 'set hand-1', 'set hand-2']);
    expect(links('day')).toEqual([]);
  });

  it('forgets that a workout was deleted when it is stored again', async () => {
    db.exec(`DELETE FROM sessions WHERE id = 'done'`);
    await store.putSession(session('done'));
    await store.putSet(set('set-1', 'done'));

    expect(deletions('done')).not.toContain('document done');
  });

  it('writes nothing down for an open workout', () => {
    db.exec(`DELETE FROM sets WHERE id = 'set-open'`);
    db.exec(`DELETE FROM sessions WHERE id = 'open'`);

    expect(deletions('open')).toEqual([]);
    expect(changes('open')).toBe(0);
  });

  it('writes down a removed link, even one whose plan row is gone, until it returns', async () => {
    await seedPlan();
    await store.putSession(session('unused'));
    await store.putProgramAssignment(link('a', 'unused'));
    await store.deletePlannedExercise('pex');
    await store.removeUnusedAssignments(['a'], END);

    expect(deletions('unused')).toEqual(['planned_exercise pex', 'workout_template tmpl']);
    expect(links('unused')).toEqual([]);

    await store.putProgramAssignment({
      id: 'b',
      sessionId: 'unused',
      workoutTemplateId: 'tmpl',
      assignedAt: END,
    });
    expect(deletions('unused')).toEqual(['planned_exercise pex']);
    expect(links('unused')).toEqual(['workout_template tmpl']);
  });

  it('swaps the link when a stored one is pointed at another plan row', async () => {
    await seedPlan();
    await store.putWorkoutTemplate({ id: 'tmpl-2', weekId: 'week', name: 'B', orderIndex: 1 });
    await store.putProgramAssignment(link('a', 'done'));
    const moved = { ...link('a', 'done'), workoutTemplateId: 'tmpl-2' };

    expect(await marks('done', () => store.putProgramAssignment(moved))).toBe(true);
    expect(links('done')).toEqual(['planned_exercise pex', 'workout_template tmpl-2']);
    expect(deletions('done')).toEqual(['workout_template tmpl']);
  });
});

describe('the triggers in a real store', () => {
  it('are exactly the ones this build makes', () => {
    const stored = db
      .prepare(`SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'sync_%'`)
      .all()
      .map((row) => ({ ...row }));

    const byName = (a: { name?: unknown }, b: { name?: unknown }): number =>
      String(a.name).localeCompare(String(b.name));
    expect(stored.sort(byName)).toEqual([...WORKOUT_TRIGGERS].sort(byName));
  });
});
