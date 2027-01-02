// The app's version of src/host/call-scope.ts. A phone cannot follow a call through its waits.

import type { CallScope } from '../../src/host/call-scope';

export type { CallScope };

/** `current` is always undefined, so nothing here works before a wait and not after it. */
export function createCallScope<T>(): CallScope<T> {
  return { run: (_value, body) => body(), current: () => undefined };
}
