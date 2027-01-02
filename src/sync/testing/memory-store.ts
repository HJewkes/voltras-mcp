// One device's store, in memory (VW-1304). Keeps whole workouts where the real store keeps rows, but
// holds to the same promises: every method is one transaction, every edit raises the mark's counter,
// and a set belongs to one workout only.

import { type DocumentVersion, type MergeNote } from '../document/version.js';
import {
  type AgreedVersion,
  type ApplyOutcome,
  type LocalDocument,
  type OwnedElsewhere,
  type ParkedDocument,
  type PulledDocument,
  type SyncStore,
} from '../engine/ports.js';
import { type WorkoutBody, type WorkoutContents } from '../workout/schema.js';
import { liveSets, releaseSet } from '../workout/tombstones.js';

interface Tracking {
  readonly changes: number | null;
  readonly agreed: AgreedVersion | null;
  readonly sending: DocumentVersion | null;
}

interface Data {
  readonly workouts: Map<string, WorkoutBody>;
  readonly tracking: Map<string, Tracking>;
  readonly parked: Map<string, ParkedDocument>;
  readonly notes: Map<string, readonly MergeNote[]>;
  /** Workouts applied since `tidyUp` last finished. */
  readonly untidy: Set<string>;
  epoch: string | null;
  position: number;
  /** The workout being recorded, which is not a document yet. */
  open: { readonly docId: string; readonly body: WorkoutBody } | null;
}

const UNTRACKED: Tracking = { changes: null, agreed: null, sending: null };
const parkedKey = (kind: string, docId: string): string => `${kind}:${docId}`;

/**
 * Called at every step of a store method: before it, half-way through its writes, and after it is
 * saved. Throw from it to kill the device there.
 */
export type StepHook = (step: string) => void;

export class MemoryStore implements SyncStore<WorkoutBody> {
  private data: Data = {
    workouts: new Map(),
    tracking: new Map(),
    parked: new Map(),
    notes: new Map(),
    untidy: new Set(),
    epoch: null,
    position: 0,
    open: null,
  };

  onStep: StepHook = () => undefined;

  // What the lifter does ---------------------------------------------------------------------

  startWorkout(docId: string, body: WorkoutBody): void {
    this.write('start', (data) => void (data.open = { docId, body }));
  }

  finishWorkout(): void {
    this.write('finish', (data) => {
      const { docId, body } = data.open!;
      data.open = null;
      data.workouts.set(docId, body);
      mark(data, docId);
    });
  }

  /** Changes a finished workout. Marks it even when nothing differs, as the real triggers do. */
  edit(docId: string, change: (body: WorkoutBody) => WorkoutBody): void {
    this.write('edit', (data) => {
      data.workouts.set(docId, change(data.workouts.get(docId)!));
      mark(data, docId);
    });
  }

  moveSet(setId: string, from: string, to: string, at: string): void {
    this.write('move', (data) => {
      const source = data.workouts.get(from) as WorkoutContents;
      const target = data.workouts.get(to) as WorkoutContents;
      const set = source.sets.find((entry) => entry.row.id === setId)!;
      const deletedSets = target.deletedSets.filter((entry) => entry.id !== setId);
      data.workouts.set(from, { ...source, ...releaseSet(source, setId, at) });
      data.workouts.set(to, { ...target, sets: [...target.sets, set], deletedSets });
      mark(data, from);
      mark(data, to);
    });
  }

  /** An app update: every stored workout is rewritten, which marks nothing. */
  migrate(change: (body: WorkoutBody) => WorkoutBody): void {
    this.write('migrate', (data) => {
      for (const [docId, body] of data.workouts) data.workouts.set(docId, change(body));
    });
  }

  // What a test looks at ---------------------------------------------------------------------

  workouts(): ReadonlyMap<string, WorkoutBody> {
    return this.data.workouts;
  }

  notes(docId: string): readonly MergeNote[] {
    return this.data.notes.get(docId) ?? [];
  }

  untidy(): readonly string[] {
    return [...this.data.untidy];
  }

  openWorkout(): WorkoutBody | null {
    return this.data.open?.body ?? null;
  }

  /** Loses a mark without sending anything, as a fault might. */
  loseMark(docId: string): void {
    this.write('lose', (data) => track(data, docId, { changes: null }));
  }

  // What the engine asks ---------------------------------------------------------------------

  isWorkoutOpen(): boolean {
    return this.data.open !== null;
  }

  readPosition(): { epoch: string | null; position: number } {
    return { epoch: this.data.epoch, position: this.data.position };
  }

  savePosition(position: number): void {
    this.write('savePosition', (data) => void (data.position = position));
  }

  startEpoch(epoch: string): void {
    this.write('startEpoch', (data) => {
      data.epoch = epoch;
      data.position = 0;
      data.parked.clear();
      for (const docId of data.workouts.keys()) {
        track(data, docId, { agreed: null, sending: null });
        mark(data, docId);
      }
    });
  }

  markedDocuments(): string[] {
    return [...this.data.tracking].filter(([, t]) => t.changes !== null).map(([docId]) => docId);
  }

  documentIds(): string[] {
    return [...this.data.workouts].filter(([, body]) => isSent(body)).map(([docId]) => docId);
  }

  forgetSent(docIds: readonly string[]): void {
    this.write('forgetSent', (data) => {
      for (const docId of docIds) {
        track(data, docId, { agreed: null, sending: null });
        mark(data, docId);
      }
    });
  }

  read(docId: string): LocalDocument<WorkoutBody> {
    const body = this.data.workouts.get(docId);
    const tracking = this.data.tracking.get(docId) ?? UNTRACKED;
    return { body: body !== undefined && isSent(body) ? body : null, ...tracking };
  }

  recordSending(docId: string, version: DocumentVersion | null): void {
    this.write('recordSending', (data) => track(data, docId, { sending: version }));
  }

  recordSent(docId: string, agreed: AgreedVersion, changes: number | null): void {
    this.write('recordSent', (data) => {
      track(data, docId, { agreed, sending: null });
      unmark(data, docId, changes);
    });
  }

  clearMark(docId: string, changes: number): void {
    this.write('clearMark', (data) => unmark(data, docId, changes));
  }

  apply(pulled: PulledDocument<WorkoutBody>): ApplyOutcome {
    const { docId, body, take } = pulled;
    if (this.isWorkoutOpen()) return 'workout_open';
    if ((this.data.tracking.get(docId) ?? UNTRACKED).changes !== null) return 'changed';
    const owners = this.ownersOf(docId, [...liveSets(body).keys()]);
    if (owners.some(({ id }) => !take.includes(id))) return 'owned_elsewhere';
    this.write('apply', (data) => {
      for (const { id, docId: owner } of owners) {
        const other = data.workouts.get(owner) as WorkoutContents;
        const sets = other.sets.filter((set) => set.row.id !== id);
        data.workouts.set(owner, { ...other, sets });
      }
      this.onStep('apply: half-way');
      data.workouts.set(docId, body);
      data.untidy.add(docId);
      data.parked.delete(parkedKey('workout', docId));
      if (pulled.notes.length > 0) data.notes.set(docId, pulled.notes);
      track(data, docId, { agreed: pulled.agreed });
      if (pulled.resend) mark(data, docId);
    });
    return 'applied';
  }

  ownersOf(docId: string, ids: readonly string[]): OwnedElsewhere[] {
    return [...this.data.workouts]
      .filter(([other]) => other !== docId)
      .flatMap(([other, body]) => {
        const sets = liveSets(body);
        return ids.filter((id) => sets.has(id)).map((id) => ({ id, docId: other }));
      });
  }

  park(parked: ParkedDocument): void {
    this.write('park', (data) => data.parked.set(parkedKey(parked.kind, parked.docId), parked));
  }

  unpark(kind: string, docId: string): void {
    this.write('unpark', (data) => data.parked.delete(parkedKey(kind, docId)));
  }

  parkedDocuments(): ParkedDocument[] {
    return [...this.data.parked.values()];
  }

  tidyUp(): void {
    this.write('tidyUp', (data) => data.untidy.clear());
  }

  /** Works on a copy and saves it whole, so that dying anywhere in between changes nothing. */
  private write(name: string, change: (data: Data) => unknown): void {
    this.onStep(`${name}: before`);
    const copy: Data = {
      ...this.data,
      workouts: new Map(this.data.workouts),
      tracking: new Map(this.data.tracking),
      parked: new Map(this.data.parked),
      notes: new Map(this.data.notes),
      untidy: new Set(this.data.untidy),
    };
    change(copy);
    this.data = copy;
    this.onStep(`${name}: saved`);
  }
}

/** A workout done only on practice units stays on its device. */
function isSent(body: WorkoutBody): boolean {
  return body.deleted || !body.sets.length || body.sets.some((set) => set.row.source !== 'mock');
}

function track(data: Data, docId: string, change: Partial<Tracking>): void {
  data.tracking.set(docId, { ...(data.tracking.get(docId) ?? UNTRACKED), ...change });
}

function mark(data: Data, docId: string): void {
  const changes = (data.tracking.get(docId)?.changes ?? 0) + 1;
  track(data, docId, { changes });
}

function unmark(data: Data, docId: string, changes: number | null): void {
  if (changes !== null && data.tracking.get(docId)?.changes === changes) {
    track(data, docId, { changes: null });
  }
}
