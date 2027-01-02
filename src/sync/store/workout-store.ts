// The sync engine's store, on the real one (VW-1304). Each method is one transaction, and waits for
// any other that is open.

import { type SqlDriver } from '../../store/driver.js';
import { type DocumentVersion } from '../document/version.js';
import {
  type AgreedVersion,
  type ApplyOutcome,
  type Awaitable,
  type LocalDocument,
  type OwnedElsewhere,
  type ParkedDocument,
  type ParkedList,
  type PulledDocument,
  type SyncStore,
} from '../engine/ports.js';
import { WORKOUT_KIND, type WorkoutBody } from '../workout/schema.js';
import { liveSets } from '../workout/tombstones.js';
import * as state from './sync-state.js';
import { joinWaitingLinks } from './workout-links.js';
import { IS_SENDABLE, readSendable, readWorkout, type EffortRows } from './workout-reader.js';
import { CannotHoldError, writeDeletions, writeWorkout } from './workout-writer.js';

/** What the training store lends to sync. `SqliteSessionStore` is one. */
export interface SyncTransactions {
  /** Runs `work` in one transaction once no other is open. A throw undoes all of it. */
  inSyncTransaction<T>(work: (db: SqlDriver, effort: EffortRows) => T): Promise<T>;
}

export interface WorkoutSyncStoreOptions {
  readonly store: SyncTransactions;
  /**
   * True while a workout is being recorded. The host has to say: a session row without an end may
   * also be one that a crash left behind.
   */
  readonly isWorkoutOpen: () => boolean;
  /**
   * Works out again what depends on these exercises' sets: setups, verdicts, baselines. They are
   * asked for again if this fails.
   */
  readonly rederive: (exerciseIds: readonly string[]) => Awaitable<void>;
}

type Work<T> = (db: SqlDriver, effort: EffortRows) => T;

export class WorkoutSyncStore implements SyncStore<WorkoutBody>, ParkedList {
  constructor(private readonly options: WorkoutSyncStoreOptions) {}

  isWorkoutOpen(): boolean {
    return this.options.isWorkoutOpen();
  }

  readPosition(): Promise<{ epoch: string | null; position: number }> {
    return this.run((db) => state.readPosition(db, WORKOUT_KIND));
  }

  savePosition(position: number): Promise<void> {
    return this.run((db) => state.savePosition(db, WORKOUT_KIND, position));
  }

  startEpoch(epoch: string): Promise<void> {
    return this.run((db) => {
      state.startEpoch(db, WORKOUT_KIND, epoch);
      for (const docId of documentIds(db)) state.mark(db, WORKOUT_KIND, docId);
    });
  }

  markedDocuments(): Promise<string[]> {
    return this.run((db) => state.markedDocuments(db, WORKOUT_KIND));
  }

  documentIds(): Promise<string[]> {
    return this.run(documentIds);
  }

  forgetSent(docIds: readonly string[]): Promise<void> {
    return this.run((db) => docIds.forEach((id) => state.forgetSent(db, WORKOUT_KIND, id)));
  }

  read(docId: string): Promise<LocalDocument<WorkoutBody>> {
    return this.run((db, effort) => ({
      body: readSendable(db, effort, docId),
      ...state.readTracking(db, WORKOUT_KIND, docId),
    }));
  }

  recordSending(docId: string, version: DocumentVersion | null): Promise<void> {
    return this.run((db) => state.saveSending(db, WORKOUT_KIND, docId, version));
  }

  recordSent(docId: string, agreed: AgreedVersion, changes: number | null): Promise<void> {
    return this.run((db) => {
      state.saveAgreed(db, WORKOUT_KIND, docId, agreed);
      state.saveSending(db, WORKOUT_KIND, docId, null);
      if (changes !== null) state.clearMark(db, WORKOUT_KIND, docId, changes);
    });
  }

  clearMark(docId: string, changes: number): Promise<void> {
    return this.run((db) => state.clearMark(db, WORKOUT_KIND, docId, changes));
  }

  async apply(pulled: PulledDocument<WorkoutBody>): Promise<ApplyOutcome> {
    try {
      return await this.run((db, effort) => {
        const obstacle = this.obstacleTo(db, pulled);
        if (obstacle !== null) return obstacle;
        applyPulled(db, effort, pulled);
        return 'applied';
      });
    } catch (error) {
      if (error instanceof CannotHoldError || isConstraint(error)) return 'refused';
      throw error;
    }
  }

  ownersOf(docId: string, ids: readonly string[]): Promise<OwnedElsewhere[]> {
    return this.run((db) => ownersOf(db, docId, ids));
  }

  park(parked: ParkedDocument): Promise<void> {
    return this.run((db) => state.park(db, parked));
  }

  unpark(kind: string, docId: string): Promise<void> {
    return this.run((db) => state.unpark(db, kind, docId));
  }

  parkedDocuments(): Promise<ParkedDocument[]> {
    return this.run(state.parkedDocuments);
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

  private run<T>(work: Work<T>): Promise<T> {
    return this.options.store.inSyncTransaction(work);
  }

  private obstacleTo(
    db: SqlDriver,
    { docId, body, take }: PulledDocument<WorkoutBody>,
  ): Exclude<ApplyOutcome, 'applied'> | null {
    if (this.isWorkoutOpen()) return 'workout_open';
    if (state.readTracking(db, WORKOUT_KIND, docId).changes !== null) return 'changed';
    const owners = ownersOf(db, docId, [...liveSets(body).keys()]);
    if (owners.some(({ id }) => !take.includes(id))) return 'owned_elsewhere';
    const unfinished = db
      .prepare('SELECT 1 FROM sessions WHERE id = ? AND ended_at IS NULL')
      .get(docId);
    return unfinished === undefined ? null : 'refused';
  }
}

function applyPulled(
  db: SqlDriver,
  effort: EffortRows,
  { docId, body, agreed, notes, resend }: PulledDocument<WorkoutBody>,
): void {
  const before = readWorkout(db, effort, docId);
  const owners = ownersOf(db, docId, [...liveSets(body).keys()]).map((owner) => owner.docId);
  const { holdsMore } = state.withoutMarking(db, () =>
    withoutRecordingMoves(db, owners, () => writeWorkout(db, effort, docId, body, before)),
  );
  writeDeletions(db, docId, body);
  markUntidy(db, [before, body]);
  state.saveAgreed(db, WORKOUT_KIND, docId, agreed);
  state.saveNotes(db, WORKOUT_KIND, docId, agreed.versionId, notes);
  state.unpark(db, WORKOUT_KIND, docId);
  if (resend || holdsMore) state.mark(db, WORKOUT_KIND, docId);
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
function documentIds(db: SqlDriver): string[] {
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

/** Every SQLite says it in these words, whatever shape its error has. */
const isConstraint = (error: unknown): boolean =>
  error instanceof Error && /constraint failed/i.test(error.message);
