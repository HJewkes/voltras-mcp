// What every step of one sync run shares (VW-1304).

import { type Sha256 } from '../document/version.js';
import { type SyncErrorCode } from '../protocol.js';
import { type SyncRefusedError } from '../version-server.js';
import { type ParkedDocument, type ParkedList, type SyncServer, type SyncStore } from './ports.js';
import { type DocumentRules } from './rules.js';

/**
 * How a run ended. All but `done` leave work for the next run, and none loses any.
 *
 * - `workout_open`: a workout is being recorded, so sync waits.
 * - `unreachable`: no usable answer from the server.
 * - `unauthorized`: the device has to be paired again.
 * - `server_error`: the server failed.
 * - `server_changed`: the server was replaced more than once during the run.
 * - `stopped`: the host cut it off, as when the lifter leaves the app.
 */
export type RunOutcome =
  | 'done'
  | 'workout_open'
  | 'unreachable'
  | 'unauthorized'
  | 'server_error'
  | 'server_changed'
  | 'stopped';

/** Ends the run early, on purpose. */
export class StopRun extends Error {
  constructor(readonly outcome: Exclude<RunOutcome, 'done'>) {
    super(`sync stopped: ${outcome}`);
    this.name = 'StopRun';
  }
}

/** The server answered with another epoch than the saved one, so nothing agreed still holds. */
export class EpochChanged extends Error {
  constructor(readonly epoch: string) {
    super('the sync server was replaced');
    this.name = 'EpochChanged';
  }
}

/** A document the server would not take, or that could not be built. Its mark stays. */
export interface UnsentDocument {
  readonly kind: string;
  readonly docId: string;
  readonly reason: SyncErrorCode | 'invalid';
}

export interface Tally {
  sent: number;
  merged: number;
  /** Versions sent to take a set out of a workout that no longer owns it. */
  released: number;
  applied: number;
  /** By `documentKey`. */
  readonly unsent: Map<string, UnsentDocument>;
}

/** Two documents of different kinds may have the same id. */
export const documentKey = ({ kind, docId }: Pick<UnsentDocument, 'kind' | 'docId'>): string =>
  JSON.stringify([kind, docId]);

/** One run as one kind of document sees it. All kinds share everything but the store and the rules. */
export interface Run<Body> {
  readonly store: SyncStore<Body>;
  readonly parked: ParkedList;
  readonly server: SyncServer;
  readonly rules: DocumentRules<Body>;
  readonly sha256: Sha256;
  readonly tally: Tally;
  /** True on a device that takes in and never sends. See `SyncParts`. */
  readonly fetchOnly: boolean;
}

/** The parked documents of the run's own kind. */
export async function parkedHere<Body>(run: Run<Body>): Promise<ParkedDocument[]> {
  const parked = await run.parked.parkedDocuments();
  return parked.filter(({ kind }) => kind === run.rules.type.kind);
}

/** Checks the epoch of every reply, so that nothing from a replaced server is ever recorded. */
export function forEpoch(server: SyncServer, epoch: string): SyncServer {
  const checked = async <Reply extends { readonly epoch: string }>(
    reply: Promise<Reply>,
  ): Promise<Reply> => {
    const answer = await reply;
    if (answer.epoch !== epoch) throw new EpochChanged(answer.epoch);
    return answer;
  };
  return {
    deviceId: server.deviceId,
    push: (request) => checked(server.push(request)),
    changes: (after) => checked(server.changes(after)),
    version: (versionId) => checked(server.version(versionId)),
    documents: () => checked(server.documents()),
  };
}

/** Refusals that are about this device or the server, not about one document. */
export function stopFor(error: SyncRefusedError): StopRun | null {
  if (error.code === 'unauthorized') return new StopRun('unauthorized');
  if (error.code === 'server_error') return new StopRun('server_error');
  return null;
}
