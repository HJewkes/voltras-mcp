// The sync engine's workouts, on the real store (VW-1304). See `kind-store.ts` for what it does like
// any other kind.

import { type SqlDriver } from '../../store/driver.js';
import {
  type ApplyOutcome,
  type Awaitable,
  type OwnedElsewhere,
  type PulledDocument,
} from '../engine/ports.js';
import { WORKOUT_KIND, type WorkoutBody } from '../workout/schema.js';
import { liveSets } from '../workout/tombstones.js';
import { KindSyncStore, type KindSyncStoreOptions } from './kind-store.js';
import * as state from './sync-state.js';
import { joinWaitingLinks } from './workout-links.js';
import { IS_SENDABLE, readSendable, readWorkout, type EffortRows } from './workout-reader.js';
import { writeDeletions, writeWorkout } from './workout-writer.js';

export interface WorkoutSyncStoreOptions extends KindSyncStoreOptions {
  /**
   * Works out again what depends on these exercises' sets: setups, verdicts, baselines. They are
   * asked for again if this fails.
   */
  readonly rederive: (exerciseIds: readonly string[]) => Awaitable<void>;
}

export class WorkoutSyncStore extends KindSyncStore<WorkoutBody> {
  protected readonly kind = WORKOUT_KIND;

  constructor(private readonly options: WorkoutSyncStoreOptions) {
    super(options);
  }

  async tidyUp(): Promise<void> {
    // A plan row may have arrived since a link to it was set aside.
    await this.run((db) => state.withoutMarking(db, () => joinWaitingLinks(db)));
    const exercises = await this.run(untidyExercises);
    if (exercises.length === 0) return;
    await this.options.rederive(exercises);
    await this.run((db) => {
      const done = db.prepare('DELETE FROM sync_tidy WHERE exercise_id = ?');
      for (const id of exercises) done.run(id);
    });
  }

  protected idsIn(db: SqlDriver): string[] {
    return workoutIds(db);
  }

  protected bodyIn(db: SqlDriver, effort: EffortRows, docId: string): WorkoutBody | null {
    return readSendable(db, effort, docId);
  }

  protected ownersIn(db: SqlDriver, docId: string, ids: readonly string[]): OwnedElsewhere[] {
    return ownersOf(db, docId, ids);
  }

  protected applyIn(
    db: SqlDriver,
    effort: EffortRows,
    pulled: PulledDocument<WorkoutBody>,
  ): ApplyOutcome {
    const { docId, body, take } = pulled;
    const owners = ownersOf(db, docId, [...liveSets(body).keys()]);
    if (owners.some(({ id }) => !take.includes(id))) return 'owned_elsewhere';
    const unfinished = db
      .prepare('SELECT 1 FROM sessions WHERE id = ? AND ended_at IS NULL')
      .get(docId);
    if (unfinished !== undefined) return 'refused';
    const holdsMore = writePulled(db, effort, docId, body);
    this.recordApplied(db, pulled, holdsMore);
    return 'applied';
  }
}

/** Writes the rows, and says whether the workout holds a set that `body` forgot. */
function writePulled(db: SqlDriver, effort: EffortRows, docId: string, body: WorkoutBody): boolean {
  const before = readWorkout(db, effort, docId);
  const owners = ownersOf(db, docId, [...liveSets(body).keys()]).map((owner) => owner.docId);
  const { holdsMore } = state.withoutMarking(db, () =>
    withoutRecordingMoves(db, owners, () => writeWorkout(db, effort, docId, body, before)),
  );
  writeDeletions(db, docId, body);
  markUntidy(db, [before, body]);
  return holdsMore;
}

/** A set taken from another workout is no delete made here: that workout's own version says it. */
function withoutRecordingMoves<T>(db: SqlDriver, owners: readonly string[], work: () => T): T {
  const held = (docId: string): Set<string> =>
    new Set(
      (
        db
          .prepare(
            `SELECT item_id AS id FROM sync_deletions
              WHERE kind = ? AND doc_id = ? AND item = 'set'`,
          )
          .all(WORKOUT_KIND, docId) as { id: string }[]
      ).map(({ id }) => id),
    );
  const before = new Map(owners.map((docId) => [docId, held(docId)]));
  const result = work();
  const remove = db.prepare(
    `DELETE FROM sync_deletions WHERE kind = ? AND doc_id = ? AND item = 'set' AND item_id = ?`,
  );
  for (const [docId, ids] of before) {
    for (const id of held(docId)) if (!ids.has(id)) remove.run(WORKOUT_KIND, docId, id);
  }
  return result;
}

/** Every workout that may be sent, and every one deleted here. */
export function workoutIds(db: SqlDriver): string[] {
  const rows = db
    .prepare(
      `SELECT id FROM (
         SELECT rowid AS place, id FROM sessions WHERE ${IS_SENDABLE} ORDER BY place)
       UNION ALL
       SELECT doc_id FROM sync_deletions
        WHERE kind = ? AND item = 'document'
          AND doc_id NOT IN (SELECT id FROM sessions)`,
    )
    .all(WORKOUT_KIND);
  return (rows as { id: string }[]).map(({ id }) => id);
}

function ownersOf(db: SqlDriver, docId: string, ids: readonly string[]): OwnedElsewhere[] {
  const owner = db.prepare('SELECT session_id AS docId FROM sets WHERE id = ? AND session_id <> ?');
  return ids.flatMap((id) => {
    const row = owner.get(id, docId) as { docId: string } | undefined;
    return row === undefined ? [] : [{ id, docId: row.docId }];
  });
}

function markUntidy(db: SqlDriver, bodies: readonly (WorkoutBody | null)[]): void {
  const insert = db.prepare('INSERT OR IGNORE INTO sync_tidy (exercise_id) VALUES (?)');
  for (const body of bodies) {
    if (body === null) continue;
    for (const { row } of liveSets(body).values()) {
      if (row.exercise_id !== null) insert.run(row.exercise_id);
    }
  }
}

const untidyExercises = (db: SqlDriver): string[] =>
  (
    db.prepare('SELECT exercise_id AS id FROM sync_tidy ORDER BY exercise_id').all() as {
      id: string;
    }[]
  ).map(({ id }) => id);
