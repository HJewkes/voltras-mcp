// What the made-up devices need from a store beyond what the engine asks (VW-1304): a lifter who
// trains and edits, and a test that looks inside. Every method here answers at once.

import { type MergeNote } from '../document/version.js';
import { type ParkedDocument, type SyncStore } from '../engine/ports.js';
import { type WorkoutBody } from '../workout/schema.js';

/**
 * Called at every step of a store method: before it, half-way through its writes, and after it is
 * saved. Throw from it to kill the device there.
 */
export type StepHook = (step: string) => void;

export interface DeviceStore {
  onStep: StepHook;
  /** The store as the engine sees it. */
  readonly forEngine: SyncStore<WorkoutBody>;

  startWorkout(docId: string, body: WorkoutBody): void;
  finishWorkout(): void;
  /** Changes a finished workout. Marks it even when nothing differs, as the real triggers do. */
  edit(docId: string, change: (body: WorkoutBody) => WorkoutBody): void;
  moveSet(setId: string, from: string, to: string, at: string): void;
  /** An app update: every stored workout is rewritten, which marks nothing. */
  migrate(change: (body: WorkoutBody) => WorkoutBody): void;
  /** Loses a mark without sending anything, as a fault might. */
  loseMark(docId: string): void;

  isWorkoutOpen(): boolean;
  workouts(): ReadonlyMap<string, WorkoutBody>;
  openWorkout(): WorkoutBody | null;
  /** The notes of the last merge applied here. */
  notes(docId: string): readonly MergeNote[];
  /** What `tidyUp` still has to do. */
  untidy(): readonly string[];
  markedDocuments(): readonly string[];
  parkedDocuments(): readonly ParkedDocument[];
}
