// One device's store, in memory (VW-1304). Keeps whole documents where the real store keeps rows, but
// holds to the same promises: every method is one transaction, every edit raises the mark's counter,
// and a row belongs to one document only.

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
import { WORKOUT_KIND, type WorkoutBody } from '../workout/schema.js';
import { liveSets, releaseSet } from '../workout/tombstones.js';
import {
  type DeviceParkedList,
  type DeviceStore,
  type KindStore,
  type StepHook,
} from './device-store.js';

interface Tracking {
  readonly changes: number | null;
  readonly agreed: AgreedVersion | null;
  readonly sending: DocumentVersion | null;
}

interface Data<Body> {
  readonly documents: Map<string, Body>;
  readonly tracking: Map<string, Tracking>;
  readonly notes: Map<string, readonly MergeNote[]>;
  /** Documents applied since `tidyUp` last finished. */
  readonly untidy: Set<string>;
  epoch: string | null;
  position: number;
  /** The workout being recorded, which is not a document yet. */
  open: { readonly docId: string; readonly body: Body } | null;
}

const UNTRACKED: Tracking = { changes: null, agreed: null, sending: null };
const parkedKey = (kind: string, docId: string): string => `${kind}:${docId}`;

/** What the store has to know about the kind it keeps. */
export interface StoreShape<Body> {
  readonly kind: string;
  /** False for a document that stays on its device. */
  readonly isSent: (body: Body) => boolean;
  readonly ownedIds: (body: Body) => ReadonlySet<string>;
  /** The body without a row that went elsewhere, and without a word about it. */
  readonly without: (body: Body, id: string) => Body;
}

/** The one list of parked documents of a device. */
export class MemoryParkedList implements DeviceParkedList {
  onStep: StepHook = () => undefined;
  private documents: ReadonlyMap<string, ParkedDocument> = new Map();

  park(parked: ParkedDocument): void {
    this.write('park', (all) => all.set(parkedKey(parked.kind, parked.docId), parked));
  }

  unpark(kind: string, docId: string): void {
    this.write('unpark', (all) => all.delete(parkedKey(kind, docId)));
  }

  parkedDocuments(): ParkedDocument[] {
    return [...this.documents.values()];
  }

  remove(kind: string, docId?: string): void {
    const stays = (parked: ParkedDocument): boolean =>
      parked.kind !== kind || (docId !== undefined && parked.docId !== docId);
    this.documents = new Map([...this.documents].filter(([, parked]) => stays(parked)));
  }

  private write(name: string, change: (all: Map<string, ParkedDocument>) => unknown): void {
    this.onStep(`${name}: before`);
    const copy = new Map(this.documents);
    change(copy);
    this.documents = copy;
    this.onStep(`${name}: saved`);
  }
}

export class MemoryStore<Body> implements SyncStore<Body>, KindStore<Body> {
  constructor(
    private readonly shape: StoreShape<Body>,
    readonly parked: DeviceParkedList = new MemoryParkedList(),
  ) {}

  private data: Data<Body> = {
    documents: new Map(),
    tracking: new Map(),
    notes: new Map(),
    untidy: new Set(),
    epoch: null,
    position: 0,
    open: null,
  };

  onStep: StepHook = () => undefined;
  readonly forEngine = this;

  // What the lifter does ---------------------------------------------------------------------

  startWorkout(docId: string, body: Body): void {
    this.write('start', (data) => void (data.open = { docId, body }));
  }

  finishWorkout(): void {
    this.write('finish', (data) => {
      const { docId, body } = data.open!;
      data.open = null;
      data.documents.set(docId, body);
      mark(data, docId);
    });
  }

  /** Changes a document. Marks it even when nothing differs, as the real triggers do. */
  edit(docId: string, change: (body: Body) => Body): void {
    this.write('edit', (data) => {
      data.documents.set(docId, change(data.documents.get(docId)!));
      mark(data, docId);
    });
  }

  /** Changes two documents in one transaction, as moving a row between them does. */
  editBoth(a: string, b: string, change: (a: Body, b: Body) => readonly [Body, Body]): void {
    this.write('move', (data) => {
      const [first, second] = change(data.documents.get(a)!, data.documents.get(b)!);
      data.documents.set(a, first).set(b, second);
      mark(data, a);
      mark(data, b);
    });
  }

  /** Adds a document made here, finished from the start. */
  add(docId: string, body: Body): void {
    this.write('add', (data) => {
      data.documents.set(docId, body);
      mark(data, docId);
    });
  }

  /** An app update: every stored document is rewritten, which marks nothing. */
  migrate(change: (body: Body) => Body): void {
    this.write('migrate', (data) => {
      for (const [docId, body] of data.documents) data.documents.set(docId, change(body));
    });
  }

  // What a test looks at ---------------------------------------------------------------------

  documents(): ReadonlyMap<string, Body> {
    return this.data.documents;
  }

  notes(docId: string): readonly MergeNote[] {
    return this.data.notes.get(docId) ?? [];
  }

  untidy(): readonly string[] {
    return [...this.data.untidy];
  }

  openWorkout(): Body | null {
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
      this.parked.remove(this.shape.kind);
      for (const docId of data.documents.keys()) {
        track(data, docId, { agreed: null, sending: null });
        mark(data, docId);
      }
    });
  }

  markedDocuments(): string[] {
    return [...this.data.tracking].filter(([, t]) => t.changes !== null).map(([docId]) => docId);
  }

  documentIds(): string[] {
    return [...this.data.documents]
      .filter(([, body]) => this.shape.isSent(body))
      .map(([docId]) => docId);
  }

  forgetSent(docIds: readonly string[]): void {
    this.write('forgetSent', (data) => {
      for (const docId of docIds) {
        track(data, docId, { agreed: null, sending: null });
        mark(data, docId);
      }
    });
  }

  read(docId: string): LocalDocument<Body> {
    const body = this.data.documents.get(docId);
    const tracking = this.data.tracking.get(docId) ?? UNTRACKED;
    return { body: body !== undefined && this.shape.isSent(body) ? body : null, ...tracking };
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

  apply(pulled: PulledDocument<Body>): ApplyOutcome {
    const { docId, body, take } = pulled;
    if (this.isWorkoutOpen()) return 'workout_open';
    if ((this.data.tracking.get(docId) ?? UNTRACKED).changes !== null) return 'changed';
    const owners = this.ownersOf(docId, [...this.shape.ownedIds(body)]);
    if (owners.some(({ id }) => !take.includes(id))) return 'owned_elsewhere';
    this.write('apply', (data) => {
      for (const { id, docId: owner } of owners) {
        data.documents.set(owner, this.shape.without(data.documents.get(owner)!, id));
      }
      this.onStep('apply: half-way');
      data.documents.set(docId, body);
      data.untidy.add(docId);
      this.parked.remove(this.shape.kind, docId);
      if (pulled.notes.length > 0) data.notes.set(docId, pulled.notes);
      track(data, docId, { agreed: pulled.agreed });
      if (pulled.resend) mark(data, docId);
    });
    return 'applied';
  }

  ownersOf(docId: string, ids: readonly string[]): OwnedElsewhere[] {
    return [...this.data.documents]
      .filter(([other]) => other !== docId)
      .flatMap(([other, body]) => {
        const own = this.shape.ownedIds(body);
        return ids.filter((id) => own.has(id)).map((id) => ({ id, docId: other }));
      });
  }

  tidyUp(): void {
    this.write('tidyUp', (data) => data.untidy.clear());
  }

  /** Works on a copy and saves it whole, so that dying anywhere in between changes nothing. */
  private write(name: string, change: (data: Data<Body>) => unknown): void {
    this.onStep(`${name}: before`);
    const copy: Data<Body> = {
      ...this.data,
      documents: new Map(this.data.documents),
      tracking: new Map(this.data.tracking),
      notes: new Map(this.data.notes),
      untidy: new Set(this.data.untidy),
    };
    change(copy);
    this.data = copy;
    this.onStep(`${name}: saved`);
  }
}

function track<Body>(data: Data<Body>, docId: string, change: Partial<Tracking>): void {
  data.tracking.set(docId, { ...(data.tracking.get(docId) ?? UNTRACKED), ...change });
}

function mark<Body>(data: Data<Body>, docId: string): void {
  const changes = (data.tracking.get(docId)?.changes ?? 0) + 1;
  track(data, docId, { changes });
}

function unmark<Body>(data: Data<Body>, docId: string, changes: number | null): void {
  if (changes !== null && data.tracking.get(docId)?.changes === changes) {
    track(data, docId, { changes: null });
  }
}

/** A workout done only on practice units stays on its device. */
const WORKOUT_SHAPE: StoreShape<WorkoutBody> = {
  kind: WORKOUT_KIND,
  isSent: (body) =>
    body.deleted || !body.sets.length || body.sets.some((set) => set.row.source !== 'mock'),
  ownedIds: (body) => new Set(liveSets(body).keys()),
  without: (body, id) =>
    body.deleted ? body : { ...body, sets: body.sets.filter((set) => set.row.id !== id) },
};

export class WorkoutMemoryStore extends MemoryStore<WorkoutBody> implements DeviceStore {
  constructor() {
    super(WORKOUT_SHAPE);
  }

  moveSet(setId: string, from: string, to: string, at: string): void {
    this.editBoth(from, to, (source, target) => {
      if (source.deleted || target.deleted) throw new Error('a deleted workout holds no sets');
      const moved = source.sets.filter((set) => set.row.id === setId);
      const deletedSets = target.deletedSets.filter((entry) => entry.id !== setId);
      return [
        { ...source, ...releaseSet(source, setId, at) },
        { ...target, sets: [...target.sets, ...moved], deletedSets },
      ];
    });
  }
}
