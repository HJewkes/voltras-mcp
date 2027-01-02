// A made-up device whose store is the real one (VW-1304). The engine gets `WorkoutSyncStore`; the
// lifter's acts are written straight to the rows, with the real change triggers watching.

import { type SqlDriver, type SqlStatement } from '../../../store/driver.js';
import { openNodeDriver } from '../../../store/node-driver.js';
import { SqliteSessionStore } from '../../../store/sqlite-store.js';
import { type MergeNote } from '../../document/version.js';
import { type SyncStore } from '../../engine/ports.js';
import {
  type DeviceParkedList,
  type DeviceStore,
  type StepHook,
} from '../../testing/device-store.js';
import { type WorkoutBody } from '../../workout/schema.js';
import { goneSets, liveSets } from '../../workout/tombstones.js';
import { markedDocuments, parkedDocuments } from '../sync-state.js';
import { readWorkout } from '../workout-reader.js';
import { WorkoutSyncStore } from '../workout-store.js';
import { writeDeletions, writeWorkout } from '../workout-writer.js';

/** Methods that write, and so have steps at which a device can die. */
const WRITES: readonly string[] = [
  'savePosition',
  'startEpoch',
  'forgetSent',
  'recordSending',
  'recordSent',
  'clearMark',
  'apply',
  'park',
  'unpark',
  'tidyUp',
] satisfies (keyof WorkoutSyncStore)[];

/** Calls `onWrite` after every statement that writes. */
export function watchWrites(db: SqlDriver, onWrite: () => void): SqlDriver {
  const watch = (statement: SqlStatement): SqlStatement => ({
    get: (...args) => statement.get(...args),
    all: (...args) => statement.all(...args),
    run: (...args) => {
      const result = statement.run(...args);
      onWrite();
      return result;
    },
  });
  return {
    prepare: (sql) => watch(db.prepare(sql)),
    exec: (sql) => db.exec(sql),
    inTransaction: (work) => db.inTransaction(work),
    close: () => db.close(),
  };
}

export class SqliteDeviceStore implements DeviceStore {
  onStep: StepHook = () => undefined;
  readonly forEngine: SyncStore<WorkoutBody>;
  readonly parked: DeviceParkedList;
  private readonly db: SqlDriver;
  private readonly rows: SqliteSessionStore;
  /** Writes of the `apply` under way; the second one is its half-way point. */
  private applied: number | null = null;

  constructor(path = ':memory:') {
    this.db = openNodeDriver(path);
    this.rows = SqliteSessionStore.openOn(
      watchWrites(this.db, () => this.countWrite()),
      path,
    );
    const store = new WorkoutSyncStore({
      store: this.rows,
      isWorkoutOpen: () => this.isWorkoutOpen(),
      rederive: () => undefined,
    });
    const watched = this.withSteps(store);
    this.forEngine = watched;
    this.parked = {
      onStep: () => undefined, // the store calls its own
      park: (parked) => watched.park(parked),
      unpark: (kind, docId) => watched.unpark(kind, docId),
      parkedDocuments: () => parkedDocuments(this.db),
      remove: (kind, docId) =>
        void this.db
          .prepare('DELETE FROM sync_parked WHERE kind = ? AND doc_id = coalesce(?, doc_id)')
          .run(kind, docId ?? null),
    };
  }

  close(): Promise<void> {
    return this.rows.close();
  }

  startWorkout(docId: string, body: WorkoutBody): void {
    if (body.deleted) throw new Error('a deleted workout cannot be started');
    writeWorkout(this.db, this.rows, docId, body, null);
    writeDeletions(this.db, docId, body);
    this.endOf.set(docId, body.session.ended_at);
    this.reopen(docId);
  }

  finishWorkout(): void {
    const { id } = this.openSession()!;
    this.db.prepare('UPDATE sessions SET ended_at = ? WHERE id = ?').run(this.endOf.get(id)!, id);
  }

  edit(docId: string, change: (body: WorkoutBody) => WorkoutBody): void {
    const before = this.body(docId)!;
    const after = change(before);
    const [live, gone] = [liveSets(after), goneSets(after)];
    // The delete trigger writes the record; a set that was forgotten must not have one.
    const forget = this.db.prepare(
      `DELETE FROM sync_deletions WHERE doc_id = ? AND item = 'set' AND item_id = ?`,
    );
    for (const id of liveSets(before).keys()) {
      if (live.has(id)) continue;
      this.db.prepare('DELETE FROM sets WHERE id = ?').run(id);
      if (!gone.has(id)) forget.run(docId, id);
    }
    writeWorkout(this.db, this.rows, docId, after, before);
  }

  moveSet(setId: string, _from: string, to: string): void {
    this.db.prepare('UPDATE sets SET session_id = ? WHERE id = ?').run(to, setId);
  }

  migrate(): void {
    throw new Error('the real store cannot hold the made-up next version');
  }

  loseMark(docId: string): void {
    this.db.prepare('DELETE FROM sync_marks WHERE doc_id = ?').run(docId);
  }

  isWorkoutOpen(): boolean {
    return this.openSession() !== undefined;
  }

  documents(): ReadonlyMap<string, WorkoutBody> {
    const ids = this.db
      .prepare(
        `SELECT id FROM sessions WHERE ended_at IS NOT NULL
         UNION SELECT doc_id FROM sync_deletions WHERE item = 'document' ORDER BY id`,
      )
      .all() as { id: string }[];
    return new Map(ids.map(({ id }) => [id, this.body(id)!]));
  }

  /** With the end it will get, so that the rest can be compared with what was started. */
  openWorkout(): WorkoutBody | null {
    const open = this.openSession();
    if (open === undefined) return null;
    this.finishWorkout();
    const body = this.body(open.id);
    this.reopen(open.id);
    return body;
  }

  notes(docId: string): readonly MergeNote[] {
    const rows = this.db
      .prepare(
        `SELECT note_json AS note FROM sync_notes
          WHERE version_id = (SELECT version_id FROM sync_notes WHERE doc_id = ?
                               ORDER BY rowid DESC LIMIT 1)
          ORDER BY note_index`,
      )
      .all(docId) as { note: string }[];
    return rows.map(({ note }) => JSON.parse(note) as MergeNote);
  }

  untidy(): readonly string[] {
    const rows = this.db.prepare('SELECT exercise_id AS id FROM sync_tidy').all();
    return (rows as { id: string }[]).map(({ id }) => id);
  }

  markedDocuments(): readonly string[] {
    return markedDocuments(this.db, 'workout');
  }

  private readonly endOf = new Map<string, string>();

  private openSession(): { id: string } | undefined {
    return this.db.prepare('SELECT id FROM sessions WHERE ended_at IS NULL').get() as
      | { id: string }
      | undefined;
  }

  private body(docId: string): WorkoutBody | null {
    return readWorkout(this.db, this.rows, docId);
  }

  private reopen(docId: string): void {
    this.db.prepare('UPDATE sessions SET ended_at = NULL WHERE id = ?').run(docId);
    this.loseMark(docId);
  }

  private countWrite(): void {
    if (this.applied === null) return;
    this.applied += 1;
    if (this.applied === 2) this.onStep('apply: half-way');
  }

  private withSteps(store: WorkoutSyncStore): WorkoutSyncStore {
    return new Proxy(store, {
      get: (target, name) => {
        const method = Reflect.get(target, name) as (...args: unknown[]) => unknown;
        if (typeof name !== 'string' || !WRITES.includes(name)) return method.bind(target);
        return async (...args: unknown[]) => {
          this.onStep(`${name}: before`);
          if (name === 'apply') this.applied = 0;
          try {
            const result = await method.apply(target, args);
            this.applied = null;
            this.onStep(`${name}: saved`);
            return result;
          } finally {
            this.applied = null;
          }
        };
      },
    });
  }
}
