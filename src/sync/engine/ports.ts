// What the engine needs from its host (VW-1304): a store, and a way to reach the server.
//
// Every store method is one transaction: it happens completely or not at all, also when the app dies
// half-way. The engine hashes and waits for the network only between them.

import { type DocumentVersion, type MergeNote, type OpenFailure } from '../document/version.js';
import { type DocumentHeads, type PushReply, type PushRequest } from '../protocol.js';
import { type VersionServer } from '../version-server.js';

/** Hosts differ: one SQLite driver answers at once, another later. */
export type Awaitable<T> = T | Promise<T>;

/** The server as one paired device sees it. Rejects with `SyncRefusedError` when refused. */
export interface SyncServer extends Pick<VersionServer, 'changes' | 'version' | 'documents'> {
  /** This device's id, as `PairReply` gave it and as the server stamps what this device sends. */
  readonly deviceId: string;
  push(request: PushRequest): Promise<PushReply>;
}

/**
 * Throw this when the server gave no usable answer: no network, a timeout, a broken reply. Nothing
 * is known about the request then; the server may have stored the version all the same.
 */
export class SyncUnreachableError extends Error {
  constructor(message = 'the sync server could not be reached') {
    super(message);
    this.name = 'SyncUnreachableError';
  }
}

/** The last version of a document that this device and the server both hold. */
export interface AgreedVersion {
  readonly versionId: string;
  /** Hash of that version's body as this build reads it, so an unchanged document matches it. */
  readonly bodyHash: string;
}

/** One document as the store holds it now, all read in one transaction. */
export interface LocalDocument<Body> {
  /** `null` when there is nothing to send: unknown here, not finished, or practice only. */
  readonly body: Body | null;
  /** The mark's counter, or `null` when the document has not been touched since it was sent. */
  readonly changes: number | null;
  readonly agreed: AgreedVersion | null;
  /** A version that was being sent when the last run stopped. The server may or may not hold it. */
  readonly sending: DocumentVersion | null;
}

/**
 * Why a pulled document was stored but not applied. It is tried again on later runs.
 *
 * - An `OpenFailure`: the version could not be read.
 * - `missing`: the server named a version that it does not hold.
 * - `owned_elsewhere`: one of its sets belongs to another workout here.
 * - `unsent_edit`: this device has to send a change or a merge of its own first, and cannot.
 * - `merge_failed`: merging gave a body that breaks a rule, or the server refused it.
 * - `needs_choice`: two versions that only the lifter can choose between. What this device showed
 *   stays as it is. See `choice.ts`.
 * - `overlaps`: the store holds another document that cannot be in use beside it: a second program
 *   with the same dates. The lifter has to put one of them away or move it. The question holds the
 *   version that waits, and it goes in by itself once there is room.
 * - `store_refused`: the store could not hold it, for example because of a broken constraint.
 */
export type ParkReason =
  | OpenFailure
  | 'missing'
  | 'owned_elsewhere'
  | 'unsent_edit'
  | 'merge_failed'
  | 'needs_choice'
  | 'overlaps'
  | 'store_refused';

export interface ParkedDocument extends DocumentHeads {
  readonly reason: ParkReason;
  /** Only with `needs_choice` and `overlaps`. Kept whole, so that the lifter can choose without a network. */
  readonly question: OpenQuestion | null;
}

export interface OpenQuestion {
  /** The open versions themselves, in the order of `heads`. Read them with `openVersion`. */
  readonly versions: readonly DocumentVersion[];
  /** The version the lifter chose, until the server has the answer. Always `null` for `overlaps`. */
  readonly chosen: string | null;
}

export interface PulledDocument<Body> {
  readonly docId: string;
  readonly body: Body;
  readonly agreed: AgreedVersion;
  /** Differences to show the lifter. Empty unless the version is a merge. */
  readonly notes: readonly MergeNote[];
  /** True when `body` holds more than the version did. Mark the document, so that it is sent. */
  readonly resend: boolean;
  /**
   * Ids to move here from the document that holds them now. Its own new version, which no longer
   * has them, is parked and follows. Do not mark that document.
   */
  readonly take: readonly string[];
}

/** An id that belongs to another document on this device. */
export interface OwnedElsewhere {
  readonly id: string;
  readonly docId: string;
}

export type ApplyOutcome =
  | 'applied'
  | 'changed'
  | 'workout_open'
  | 'refused'
  | 'owned_elsewhere'
  | 'overlaps';

/**
 * The documents that wait on this device, of every kind in one list. That includes kinds this app
 * does not know, which wait for an update.
 */
export interface ParkedList {
  /** Replaces what was parked for the same document. */
  park(parked: ParkedDocument): Awaitable<void>;
  unpark(kind: string, docId: string): Awaitable<void>;
  parkedDocuments(): Awaitable<readonly ParkedDocument[]>;
}

/**
 * Documents of one kind, and what sync remembers about them. Each kind has its own epoch and
 * position, so that one this app learns later starts from the beginning while the others go on from
 * where they were.
 *
 * A document may name one of another kind that is not here: a workout names its rig and its plan.
 * The two can arrive in either order, and the second one may never come. Store the name as it is
 * and treat what it names as unknown. Never refuse the document for it, blank it or guess.
 */
export interface SyncStore<Body> {
  /**
   * True while a workout is being recorded here, whatever kind this store keeps. Sync does nothing
   * then.
   */
  isWorkoutOpen(): Awaitable<boolean>;

  readPosition(): Awaitable<{ readonly epoch: string | null; readonly position: number }>;
  savePosition(position: number): Awaitable<void>;
  /**
   * The server is new, rebuilt or restored, or this app has just learned this kind. Save the epoch,
   * set the position to 0, mark every document, and forget what was agreed, being sent or parked.
   * All of it for this kind only.
   */
  startEpoch(epoch: string): Awaitable<void>;

  markedDocuments(): Awaitable<readonly string[]>;
  /** Every document this device could send, marked or not. */
  documentIds(): Awaitable<readonly string[]>;
  /** Mark these documents and forget that they were agreed, so that they are sent afresh. */
  forgetSent(docIds: readonly string[]): Awaitable<void>;
  read(docId: string): Awaitable<LocalDocument<Body>>;

  /** Remember the version about to be sent, or with `null` that none is. */
  recordSending(docId: string, version: DocumentVersion | null): Awaitable<void>;
  /**
   * The server confirmed a version. Save it as agreed and forget that it was being sent. Clear the
   * mark ONLY if its counter still equals `changes`; otherwise something changed since the body was
   * read, and the mark must stay. `null` never clears it.
   */
  recordSent(docId: string, agreed: AgreedVersion, changes: number | null): Awaitable<void>;
  /** Clear the mark if its counter still equals `changes`. */
  clearMark(docId: string, changes: number): Awaitable<void>;

  /**
   * Make the document look like `body`, save `agreed` and `notes`, and take it off the parked list.
   * This must not mark the document, except when `resend` asks for it. Writes nothing and answers:
   *
   * - `workout_open` while a workout is being recorded;
   * - `changed` when the document is marked: the lifter's change must be sent first;
   * - `owned_elsewhere` when one of its sets belongs to another document and is not in `take`;
   * - `overlaps` when another document here cannot be in use beside it;
   * - `refused` when the store cannot hold it.
   *
   * A set marked deleted is removed only if it still belongs to this document.
   */
  apply(pulled: PulledDocument<Body>): Awaitable<ApplyOutcome>;

  /** Which of `ids` belong to another document than `docId` here, and to which. */
  ownersOf(docId: string, ids: readonly string[]): Awaitable<readonly OwnedElsewhere[]>;

  /**
   * Work out again whatever depends on documents applied since this last finished: setups,
   * baselines and the like. The store remembers which, so a run that dies first loses nothing.
   * Called for every kind once all of them are applied, so that one may look at another.
   */
  tidyUp(): Awaitable<void>;
}
