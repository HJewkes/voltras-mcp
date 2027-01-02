// A value that follows one call through its waits, a host file (see `ids.ts`).
//
// A phone cannot do this, so there `current` may always be undefined. Use it only for notes that
// may go missing, never to decide whether a command may go on.

import { AsyncLocalStorage } from 'node:async_hooks';

export interface CallScope<T> {
  run<R>(value: T, body: () => R): R;
  /** Undefined outside `run`. */
  current(): T | undefined;
}

export function createCallScope<T>(): CallScope<T> {
  const storage = new AsyncLocalStorage<T>();
  return {
    run: (value, body) => storage.run(value, body),
    current: () => storage.getStore(),
  };
}
