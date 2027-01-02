// What the store does for the sync engine in the same way for every kind of document (VW-1304). Each
// method is one transaction, and waits for any other that is open.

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
import * as state from './sync-state.js';
import { type EffortRows } from './workout-reader.js';
import { CannotHoldError } from './workout-writer.js';

/** What the training store lends to sync. `SqliteSessionStore` is one. */
export interface SyncTransactions {
  /** Runs `work` in one transaction once no other is open. A throw undoes all of it. */
  inSyncTransaction<T>(work: (db: SqlDriver, effort: EffortRows) => T): Promise<T>;
}

export interface KindSyncStoreOptions {
  readonly store: SyncTransactions;
  /**
   * True while a workout is being recorded. The host has to say: a session row without an end may
   * also be one that a crash left behind. Asked inside a transaction, whose `db` must not be kept.
   */
  readonly isWorkoutOpen: (db: SqlDriver) => boolean;
}

/** The parked documents are of every kind, so any one of these stores can be the engine's list. */
export abstract class KindSyncStore<Body> implements SyncStore<Body>, ParkedList {
  protected abstract readonly kind: string;

  constructor(private readonly base: KindSyncStoreOptions) {}

  /** Every document that may be sent, deleted ones included. */
  protected abstract idsIn(db: SqlDriver): string[];
  /** `null` when there is none, or when it stays on this device. */
  protected abstract bodyIn(db: SqlDriver, effort: EffortRows, docId: string): Body | null;
  /** Called only when no workout is open and the document has no unsent change here. */
  protected abstract applyIn(
    db: SqlDriver,
    effort: EffortRows,
    pulled: PulledDocument<Body>,
  ): ApplyOutcome;
  protected abstract ownersIn(
    db: SqlDriver,
    docId: string,
    ids: readonly string[],
  ): OwnedElsewhere[];
  abstract tidyUp(): Awaitable<void>;

  isWorkoutOpen(): Promise<boolean> {
    return this.run((db) => this.base.isWorkoutOpen(db));
  }

  readPosition(): Promise<{ epoch: string | null; position: number }> {
    return this.run((db) => state.readPosition(db, this.kind));
  }

  savePosition(position: number): Promise<void> {
    return this.run((db) => state.savePosition(db, this.kind, position));
  }

  startEpoch(epoch: string): Promise<void> {
    return this.run((db) => {
      state.startEpoch(db, this.kind, epoch);
      for (const docId of this.idsIn(db)) state.mark(db, this.kind, docId);
    });
  }

  markedDocuments(): Promise<string[]> {
    return this.run((db) => state.markedDocuments(db, this.kind));
  }

  documentIds(): Promise<string[]> {
    return this.run((db) => this.idsIn(db));
  }

  forgetSent(docIds: readonly string[]): Promise<void> {
    return this.run((db) => docIds.forEach((id) => state.forgetSent(db, this.kind, id)));
  }

  read(docId: string): Promise<LocalDocument<Body>> {
    return this.run((db, effort) => ({
      body: this.bodyIn(db, effort, docId),
      ...state.readTracking(db, this.kind, docId),
    }));
  }

  recordSending(docId: string, version: DocumentVersion | null): Promise<void> {
    return this.run((db) => state.saveSending(db, this.kind, docId, version));
  }

  recordSent(docId: string, agreed: AgreedVersion, changes: number | null): Promise<void> {
    return this.run((db) => {
      state.saveAgreed(db, this.kind, docId, agreed);
      state.saveSending(db, this.kind, docId, null);
      if (changes !== null) state.clearMark(db, this.kind, docId, changes);
    });
  }

  clearMark(docId: string, changes: number): Promise<void> {
    return this.run((db) => state.clearMark(db, this.kind, docId, changes));
  }

  async apply(pulled: PulledDocument<Body>): Promise<ApplyOutcome> {
    try {
      return await this.run((db, effort) => {
        if (this.base.isWorkoutOpen(db)) return 'workout_open';
        if (state.readTracking(db, this.kind, pulled.docId).changes !== null) return 'changed';
        return this.applyIn(db, effort, pulled);
      });
    } catch (error) {
      if (error instanceof CannotHoldError || isConstraint(error)) return 'refused';
      throw error;
    }
  }

  ownersOf(docId: string, ids: readonly string[]): Promise<OwnedElsewhere[]> {
    return this.run((db) => this.ownersIn(db, docId, ids));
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

  protected run<T>(work: (db: SqlDriver, effort: EffortRows) => T): Promise<T> {
    return this.base.store.inSyncTransaction(work);
  }

  /** Records what was applied. Call it after the rows are written, in the same transaction. */
  protected recordApplied(
    db: SqlDriver,
    { docId, agreed, notes, resend }: PulledDocument<Body>,
    holdsMore = false,
  ): void {
    state.saveAgreed(db, this.kind, docId, agreed);
    state.saveNotes(db, this.kind, docId, agreed.versionId, notes);
    state.unpark(db, this.kind, docId);
    if (resend || holdsMore) state.mark(db, this.kind, docId);
  }
}

/** Every SQLite says it in these words, whatever shape its error has. */
const isConstraint = (error: unknown): boolean =>
  error instanceof Error && /constraint failed/i.test(error.message);
