// What the made-up devices need from a store beyond what the engine asks (VW-1304): a lifter who
// trains and edits, and a test that looks inside. Every method here answers at once.

import { type MergeNote } from '../document/version.js';
import { type ParkedDocument, type ParkedList, type SyncStore } from '../engine/ports.js';
import { type WorkoutBody } from '../workout/schema.js';

/**
 * Called at every step of a store method: before it, half-way through its writes, and after it is
 * saved. Throw from it to kill the device there.
 */
export type StepHook = (step: string) => void;

interface Hooked {
  onStep: StepHook;
}

/** A device's one list of parked documents, which the stores of all its kinds share. */
export interface DeviceParkedList extends Hooked, ParkedList {
  parkedDocuments(): readonly ParkedDocument[];
  /** Takes one document off, or a whole kind, as part of a store's own transaction. */
  remove(kind: string, docId?: string): void;
}

/** One kind of document on a made-up device. */
export interface KindStore<Body> extends Hooked {
  /** The store as the engine sees it. */
  readonly forEngine: SyncStore<Body>;
  readonly parked: DeviceParkedList;

  /** Changes a document. Marks it even when nothing differs, as the real triggers do. */
  edit(docId: string, change: (body: Body) => Body): void;
  /** Loses a mark without sending anything, as a fault might. */
  loseMark(docId: string): void;

  documents(): ReadonlyMap<string, Body>;
  /** The notes of the last merge applied here. */
  notes(docId: string): readonly MergeNote[];
  /** What `tidyUp` still has to do. */
  untidy(): readonly string[];
  markedDocuments(): readonly string[];
}

/** The workouts of a made-up device. */
export interface DeviceStore extends KindStore<WorkoutBody> {
  startWorkout(docId: string, body: WorkoutBody): void;
  finishWorkout(): void;
  isWorkoutOpen(): boolean;
  openWorkout(): WorkoutBody | null;
  moveSet(setId: string, from: string, to: string, at: string): void;
  /** An app update: every stored workout is rewritten, which marks nothing. */
  migrate(change: (body: WorkoutBody) => WorkoutBody): void;
}
