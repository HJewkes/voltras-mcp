// SHA-256, a host file (see `ids.ts`). Synchronous, because some callers hash while they load.
// Stored rows hold these digests, so every host must give the same one.

import { createHash } from 'node:crypto';

/** The lowercase hex digest of `text` as UTF-8. */
export function sha256Hex(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}
