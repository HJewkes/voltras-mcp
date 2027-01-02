// What a sync server does with versions, whatever holds them (VW-1304). The real server keeps them
// in SQLite; the simulator keeps them in memory. Both run the same contract test
// (`__tests__/version-server-contract.ts`), so the stand-in cannot drift from the real one.

import {
  type ChangesReply,
  type DocumentsReply,
  type PushReply,
  type PushRequest,
  type SyncErrorCode,
  type VersionReply,
} from './protocol.js';

/**
 * Every method rejects with `SyncRefusedError` when the request itself is at fault.
 *
 * A parent counts only within its own document. One held under another `kind` or `docId` is treated
 * like one the server does not hold, so no document can close or rank another's versions.
 */
export interface VersionServer {
  /**
   * Stores a version after working out both hashes again. Resolves only once it is safely stored.
   * Sending it again returns the first stamp and keeps the first notes.
   *
   * @throws {SyncRefusedError} `bad_request` or `hash_mismatch`; nothing is stored.
   */
  push(deviceId: string, request: PushRequest): Promise<PushReply>;
  /**
   * The heads in a reply are never older than its versions. A version stored later always gets a
   * `seq` above every `next` already given out, so a device that pages through misses nothing.
   *
   * @throws {SyncRefusedError} `bad_request` when `after` is not a whole number from 0.
   */
  changes(after: number): Promise<ChangesReply>;
  /** @throws {SyncRefusedError} `not_found`. */
  version(versionId: string): Promise<VersionReply>;
  documents(): Promise<DocumentsReply>;
}

/** A request the server will not serve. The message holds no contents, so it is safe to log. */
export class SyncRefusedError extends Error {
  constructor(
    readonly code: SyncErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'SyncRefusedError';
  }
}
