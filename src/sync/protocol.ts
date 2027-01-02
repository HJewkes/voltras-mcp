// What a device and the sync server say to each other (VW-1304). Shared by both ends, so neither
// can drift. All bodies are JSON except the first copy, which is a file.
//
// Two rules shape every reply:
//
// - The server never opens a document body. It checks hashes, keeps every version and hands them on.
// - Every successful reply but pairing's carries the server's `epoch`. When it differs from the one
//   the device saved, the server was rebuilt or restored: forget agreed versions and the pull
//   position, and mark every document to be sent again.
//
// How a device proves who it is belongs to the listener and is not described here.

import { type DocumentVersion } from './document/version.js';

/** Paths, each with the one place they are spelled. Ids are escaped here; do not build your own. */
export const SYNC_PATHS = {
  /** POST `PairRequest` -> `PairReply`. The only request made without a key. */
  pair: '/v1/pair',
  /** POST `PushRequest` -> `PushReply`. */
  versions: '/v1/versions',
  /** GET -> `VersionReply`. */
  version: (versionId: string): string => `/v1/versions/${encodeURIComponent(versionId)}`,
  /** GET -> `ChangesReply`. `after` is the last saved position, or 0 for everything. */
  changes: (after: number): string => `/v1/changes?after=${after}`,
  /** GET -> `DocumentsReply`. */
  documents: '/v1/documents',
  /** PUT or GET the file itself. Its `FirstCopyManifest` travels beside it. */
  firstCopy: '/v1/first-copy',
  /** GET -> `StatusReply`. */
  status: '/v1/status',
} as const;

/** What the server adds to a version when it first stores it. Never changes afterwards. */
export interface ServerStamp {
  /** Arrival order on this server: whole, rising, from 1. May have gaps. A new epoch restarts it. */
  readonly seq: number;
  /** Which value wins when two versions differ. See `rankFor`; compare with `compareByRank`. */
  readonly rank: number;
  /** The device that sent it first. */
  readonly deviceId: string;
  /** The server's clock, ISO 8601. For showing only; order comes from `seq` and `rank`. */
  readonly receivedAt: string;
}

/** A stored version without its body and notes. Fetch those by `versionId`. */
export interface VersionHeader
  extends
    Pick<DocumentVersion, 'kind' | 'docId' | 'schema' | 'bodyHash' | 'parents' | 'versionId'>,
    ServerStamp {}

/**
 * The open versions of one document: those no stored version names as a parent, in rank order.
 *
 * One means the document is settled and that is its current version. More means they still have to
 * be merged, or for a plan, chosen between. Never empty.
 */
export interface DocumentHeads {
  readonly kind: string;
  readonly docId: string;
  readonly heads: readonly VersionHeader[];
}

/**
 * The rank of a version being stored. An ordinary version takes its own `seq`. A merge takes the
 * higher rank of its two parents, so that merging late does not make old values look new. A parent
 * this server does not hold is passed as `undefined`; if it holds neither, the merge takes `seq`.
 *
 * `parentRanks` has one entry for each of the version's `parents`.
 */
export function rankFor(seq: number, parentRanks: readonly (number | undefined)[]): number {
  if (parentRanks.length < 2) return seq;
  const known = parentRanks.filter((rank) => rank !== undefined);
  return known.length === 0 ? seq : Math.max(...known);
}

/**
 * Sorts versions so that the one whose values win comes last. A merge shares its rank with a
 * parent, so equal ranks fall back to `seq`; every device therefore gets the same order.
 */
export function compareByRank(
  a: Pick<ServerStamp, 'rank' | 'seq'>,
  b: Pick<ServerStamp, 'rank' | 'seq'>,
): number {
  return a.rank - b.rank || a.seq - b.seq;
}

/** POST /v1/pair */
export interface PairRequest {
  /** As typed by the lifter from the server's own screen. One use, five minutes. */
  readonly code: string;
}

/** The only time the key is ever sent. Store it at once, outside the training database. */
export interface PairReply {
  readonly deviceId: string;
  readonly deviceKey: string;
}

/** POST /v1/versions. One version a request, so that one bad document cannot hold up the others. */
export interface PushRequest {
  readonly version: DocumentVersion;
}

/**
 * The version is stored. Sending it again returns this same reply, first stamp included.
 *
 * A version that does not descend from the current one is stored too, and is not an error: it shows
 * up as a second head. So is one whose parent the server does not hold.
 */
export interface PushReply {
  readonly epoch: string;
  readonly versionId: string;
  readonly stamp: ServerStamp;
}

/** GET /v1/versions/:id. Pass `version` to `openVersion`; do not read its body directly. */
export interface VersionReply {
  readonly epoch: string;
  readonly version: DocumentVersion;
  readonly stamp: ServerStamp;
}

/** GET /v1/changes. One page; the server chooses its size. */
export interface ChangesReply {
  readonly epoch: string;
  /** Versions with `seq` above `after`, in `seq` order, the device's own included. */
  readonly versions: readonly VersionHeader[];
  /**
   * The heads of each document in `versions`, as they are NOW. They may include versions from
   * before this page or after it.
   */
  readonly documents: readonly DocumentHeads[];
  /** The position to ask from next: the last `seq` in the page, or `after` when it is empty. */
  readonly next: number;
  /** True when there is another page. An empty page with `more: false` means up to date. */
  readonly more: boolean;
}

/** GET /v1/documents. Every document, for the weekly check that nothing was left unsent. */
export interface DocumentsReply {
  readonly epoch: string;
  readonly documents: readonly DocumentHeads[];
}

/** Describes the database file that fills a new device. Check all of it before using the file. */
export interface FirstCopyManifest {
  /** SHA-256 of the file's bytes, 64 lower-case hex digits. */
  readonly sha256: string;
  readonly bytes: number;
  /** The STORE's schema version, not a document's. An app older than this must refuse the file. */
  readonly storeSchema: number;
  readonly rowCounts: Readonly<Record<string, number>>;
}

/**
 * GET /v1/status. Ages are in seconds by the server's clock, so a device's clock never matters.
 * `null` means no such copy is known. Show that as a problem, never as "up to date".
 */
export interface StatusReply {
  readonly epoch: string;
  /** ISO 8601. */
  readonly serverTime: string;
  readonly nightlyCopyAgeSec: number | null;
  readonly nasCopyAgeSec: number | null;
}

/**
 * Why a request was refused, with the HTTP status each one uses.
 *
 * There is no "conflict": a second version of a document is always accepted.
 */
export const SYNC_ERROR_STATUS = {
  /** The request or the version's envelope has the wrong shape. Sending it again will not help. */
  bad_request: 400,
  /** The contents do not match a hash. Build the version again from the store. */
  hash_mismatch: 422,
  /** The key is missing, unknown or revoked. Keep all unsent work and ask to pair again. */
  unauthorized: 401,
  /** The code is wrong, used or out of time. The reply does not say which. */
  pairing_refused: 403,
  not_found: 404,
  too_large: 413,
  /** The server failed. Try again later; nothing was confirmed. */
  server_error: 500,
} as const;

export type SyncErrorCode = keyof typeof SYNC_ERROR_STATUS;

/** The body of every refusal. Holds no contents, codes or keys, so it is safe to log. */
export interface SyncErrorReply {
  readonly error: SyncErrorCode;
  /** For a log. Never shown to the lifter and never parsed. */
  readonly message: string;
}
