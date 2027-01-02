// A made-up device whose store is the real one (VW-1304). The engine gets `WorkoutSyncStore`; the
// lifter's acts are written straight to the rows, with the real change triggers watching.

import { type SqlDriver, type SqlStatement } from '../../../store/driver.js';
import { openNodeDriver } from '../../../store/node-driver.js';
import { SqliteSessionStore } from '../../../store/sqlite-store.js';
import { type MergeNote } from '../../document/version.js';
import { type ParkedList, type SyncStore } from '../../engine/ports.js';
import {
  type DeviceParkedList,
  type DeviceStore,
  type StepHook,
} from '../../testing/device-store.js';
import {
  deletedPlanKeys,
  livePlanKeys,
  PLAN_KIND,
  PLAN_PART_NAMES,
  planRowKey,
  planRows,
  type PlanBody,
} from '../../plan/schema.js';
import { RIG_KIND } from '../../rig/columns.js';
import { type RigBody } from '../../rig/schema.js';
import { type PlanStore } from '../../testing/plan-device.js';
import { type RigStore } from '../../testing/rig.js';
import { WORKOUT_KIND, type WorkoutBody } from '../../workout/schema.js';
import { goneSets, liveSets } from '../../workout/tombstones.js';
import { type KindSyncStore } from '../kind-store.js';
import { planIds, readPlan } from '../plan-reader.js';
import { PlanSyncStore } from '../plan-store.js';
import { writePlan, writePlanRows } from '../plan-writer.js';
import { readRig, RigSyncStore, writeRig } from '../rig-store.js';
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
] satisfies (keyof KindSyncStore<unknown>)[];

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

/** Calls `onStep` around every write the engine asks a store for. */
class Steps {
  onStep: StepHook = () => undefined;
  /** Writes of the `apply` under way; the second one is its half-way point. */
  private applied: number | null = null;

  countWrite(): void {
    if (this.applied === null) return;
    this.applied += 1;
    if (this.applied === 2) this.onStep('apply: half-way');
  }

  around<Store extends object>(store: Store): Store {
    return new Proxy(store, {
      get: (target, name) => {
        const method = Reflect.get(target, name) as (...args: unknown[]) => unknown;
        if (typeof name !== 'string' || !WRITES.includes(name)) return method.bind(target);
        return (...args: unknown[]) => this.step(name, () => method.apply(target, args));
      },
    });
  }

  private async step(name: string, method: () => unknown): Promise<unknown> {
    this.onStep(`${name}: before`);
    if (name === 'apply') this.applied = 0;
    try {
      const result = await method();
      this.applied = null;
      this.onStep(`${name}: saved`);
      return result;
    } finally {
      this.applied = null;
    }
  }
}

function notesOf(db: SqlDriver, kind: string, docId: string): readonly MergeNote[] {
  const rows = db
    .prepare(
      `SELECT note_json AS note FROM sync_notes
        WHERE version_id = (SELECT version_id FROM sync_notes WHERE kind = ? AND doc_id = ?
                             ORDER BY rowid DESC LIMIT 1)
        ORDER BY note_index`,
    )
    .all(kind, docId) as { note: string }[];
  return rows.map(({ note }) => JSON.parse(note) as MergeNote);
}

const loseMark = (db: SqlDriver, kind: string, docId: string): void =>
  void db.prepare('DELETE FROM sync_marks WHERE kind = ? AND doc_id = ?').run(kind, docId);

/** The device's parked list, as the engine reaches it through one of its stores. */
const parkedThrough = (db: SqlDriver, store: ParkedList): DeviceParkedList => ({
  onStep: () => undefined, // the store calls its own
  park: (parked) => store.park(parked),
  unpark: (kind, docId) => store.unpark(kind, docId),
  parkedDocuments: () => parkedDocuments(db),
  remove: (kind, docId) =>
    void db
      .prepare('DELETE FROM sync_parked WHERE kind = ? AND doc_id = coalesce(?, doc_id)')
      .run(kind, docId ?? null),
});

/** The rigs of a device, in the same file as its workouts. */
class SqliteRigs implements RigStore {
  readonly forEngine: SyncStore<RigBody>;

  constructor(
    private readonly db: SqlDriver,
    private readonly steps: Steps,
    readonly parked: DeviceParkedList,
    store: RigSyncStore,
  ) {
    this.forEngine = steps.around(store);
  }

  set onStep(hook: StepHook) {
    this.steps.onStep = hook;
  }

  add(docId: string, body: RigBody): void {
    writeRig(this.db, docId, body);
  }

  edit(docId: string, change: (body: RigBody) => RigBody): void {
    writeRig(this.db, docId, change(readRig(this.db, docId)!));
  }

  loseMark(docId: string): void {
    loseMark(this.db, RIG_KIND, docId);
  }

  documents(): ReadonlyMap<string, RigBody> {
    const ids = this.db.prepare('SELECT id FROM rigs ORDER BY id').all() as { id: string }[];
    return new Map(ids.map(({ id }) => [id, readRig(this.db, id)!]));
  }

  notes(docId: string): readonly MergeNote[] {
    return notesOf(this.db, RIG_KIND, docId);
  }

  untidy(): readonly string[] {
    return [];
  }

  markedDocuments(): readonly string[] {
    return markedDocuments(this.db, RIG_KIND);
  }
}

/** The plans of a device, in the same file as its workouts. */
class SqlitePlans implements PlanStore {
  readonly forEngine: SyncStore<PlanBody>;
  readonly parked: DeviceParkedList;

  constructor(
    private readonly db: SqlDriver,
    private readonly steps: Steps,
    store: PlanSyncStore,
  ) {
    const watched = steps.around(store);
    this.forEngine = watched;
    this.parked = parkedThrough(db, watched);
  }

  set onStep(hook: StepHook) {
    this.steps.onStep = hook;
  }

  add(docId: string, body: PlanBody): void {
    writePlan(this.db, docId, body);
  }

  edit(docId: string, change: (body: PlanBody) => PlanBody): void {
    const before = readPlan(this.db, docId)!;
    const after = change(before);
    writePlanRows(this.db, docId, after);
    // The delete trigger writes the record; a row that was forgotten must not have one.
    const forget = this.db.prepare(
      'DELETE FROM sync_deletions WHERE kind = ? AND doc_id = ? AND item = ? AND item_id = ?',
    );
    const known = new Set([...livePlanKeys(after), ...deletedPlanKeys(after)]);
    for (const part of PLAN_PART_NAMES) {
      for (const { id } of planRows(before, part)) {
        if (!known.has(planRowKey(part, id))) forget.run(PLAN_KIND, docId, part, id);
      }
    }
  }

  loseMark(docId: string): void {
    loseMark(this.db, PLAN_KIND, docId);
  }

  documents(): ReadonlyMap<string, PlanBody> {
    const ids = planIds(this.db).sort();
    return new Map(ids.map((id) => [id, readPlan(this.db, id)!]));
  }

  notes(docId: string): readonly MergeNote[] {
    return notesOf(this.db, PLAN_KIND, docId);
  }

  untidy(): readonly string[] {
    return [];
  }

  markedDocuments(): readonly string[] {
    return markedDocuments(this.db, PLAN_KIND);
  }
}

export class SqliteDeviceStore implements DeviceStore {
  readonly rigs: RigStore;
  readonly plans: PlanStore;
  readonly planSync: PlanSyncStore;
  private readonly steps = new Steps();
  private readonly rigSteps = new Steps();
  private readonly planSteps = new Steps();
  readonly forEngine: SyncStore<WorkoutBody>;
  readonly parked: DeviceParkedList;
  readonly db: SqlDriver;
  readonly rows: SqliteSessionStore;

  constructor(path = ':memory:') {
    this.db = openNodeDriver(path);
    this.rows = SqliteSessionStore.openOn(
      watchWrites(this.db, () => {
        this.steps.countWrite();
        this.rigSteps.countWrite();
        this.planSteps.countWrite();
      }),
      path,
    );
    const base = { store: this.rows, isWorkoutOpen: () => this.isWorkoutOpen() };
    const watched = this.steps.around(new WorkoutSyncStore({ ...base, rederive: () => undefined }));
    this.forEngine = watched;
    this.parked = parkedThrough(this.db, watched);
    this.rigs = new SqliteRigs(this.db, this.rigSteps, this.parked, new RigSyncStore(base));
    this.planSync = new PlanSyncStore(base);
    this.plans = new SqlitePlans(this.db, this.planSteps, this.planSync);
  }

  get onStep(): StepHook {
    return this.steps.onStep;
  }

  set onStep(hook: StepHook) {
    this.steps.onStep = hook;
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
    loseMark(this.db, WORKOUT_KIND, docId);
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
    return notesOf(this.db, WORKOUT_KIND, docId);
  }

  untidy(): readonly string[] {
    const rows = this.db.prepare('SELECT exercise_id AS id FROM sync_tidy').all();
    return (rows as { id: string }[]).map(({ id }) => id);
  }

  markedDocuments(): readonly string[] {
    return markedDocuments(this.db, WORKOUT_KIND);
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
}
