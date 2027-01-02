// How the file that fills a new device travels (VW-1304). `protocol.ts` has its path and manifest.
//
//   PUT     the file, its manifest in a header  -> `FirstCopyReply`. Replaces any earlier file.
//   GET     the file, its manifest and the server's epoch in headers, or `not_found`
//   DELETE  `firstCopyDone(sha256)`             -> `FirstCopyReply`, once the file is in use
//
// The server drops the file by itself after a day.

import { isPlainObject } from './document/canonical-json.js';
import { SYNC_PATHS, type FirstCopyManifest } from './protocol.js';

/** Carries the manifest as JSON. It holds table names and numbers, so it is plain ASCII. */
export const FIRST_COPY_MANIFEST_HEADER = 'x-first-copy-manifest';
/** The reply's body is the file, so the epoch every reply carries is here instead. */
export const FIRST_COPY_EPOCH_HEADER = 'x-sync-epoch';
export const FIRST_COPY_TYPE = 'application/octet-stream';

export interface FirstCopyReply {
  readonly epoch: string;
  /** The file this reply is about. */
  readonly sha256: string;
}

/** Names the file, so that a late confirmation cannot remove a newer one. */
export const firstCopyDone = (sha256: string): string =>
  `${SYNC_PATHS.firstCopy}?sha256=${encodeURIComponent(sha256)}`;

export const writeManifest = (manifest: FirstCopyManifest): string => JSON.stringify(manifest);

/** The manifest in a header, or `null` when it is missing or has another shape. */
export function readManifest(text: string | undefined): FirstCopyManifest | null {
  let value: unknown;
  try {
    value = JSON.parse(text ?? '');
  } catch {
    return null;
  }
  if (!isPlainObject(value)) return null;
  const { sha256, bytes, storeSchema, rowCounts, ...rest } = value;
  if (Object.keys(rest).length > 0 || !isSha256(sha256) || !isPlainObject(rowCounts)) return null;
  const named = Object.entries(rowCounts).every(([name, n]) => TABLE_NAME.test(name) && isCount(n));
  if (!named || !isCount(bytes) || !isCount(storeSchema) || bytes === 0) return null;
  return { sha256, bytes, storeSchema, rowCounts: rowCounts as Record<string, number> };
}

const TABLE_NAME = /^[a-z][a-z0-9_]*$/;
const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0;
export const isSha256 = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
