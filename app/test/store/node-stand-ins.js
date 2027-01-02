// What the store still imports from Node, for the browser check only. Later slices of VW-1301
// take these imports out of the store; this file goes with them.

/** Right for synchronous work only, so the check never opens the store's async transactions. */
export class AsyncLocalStorage {
  current = undefined;
  getStore() {
    return this.current;
  }
  run(value, work) {
    const before = this.current;
    this.current = value;
    try {
      return work();
    } finally {
      this.current = before;
    }
  }
}

export const randomUUID = () => globalThis.crypto.randomUUID();

export class DatabaseSync {
  constructor() {
    throw new Error("The app must not open Node's SQLite.");
  }
}
