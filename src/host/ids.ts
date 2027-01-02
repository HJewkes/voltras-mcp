// New record ids. One of the host files (VW-1301): the only place shared code may use Node.
// The app build swaps each one for its own version with the same exports.

import { randomUUID as nodeRandomUUID } from 'node:crypto';

export function randomUUID(): string {
  return nodeRandomUUID();
}
