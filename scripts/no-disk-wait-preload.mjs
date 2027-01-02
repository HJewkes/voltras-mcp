// no-disk-wait-preload: let a scripted server keep a scratch store without waiting for the disk.
//
// Loaded into the MCP server with `node --import <this file> dist/bin.js` by
// `scripts/token-budget.mjs`. Nothing in `src/` changes.
//
// `set.end` saves the set before it answers, and SQLite waits for the disk while it saves. On a
// slow disk that took over a second. The server reads no frames during the wait, so its answer
// said that no movement data was arriving, and the budget check failed on those extra words.
//
// Only for a store that is thrown away: a power cut can corrupt a file written this way.

import { DatabaseSync } from 'node:sqlite';

const opened = new WeakSet();

for (const name of ['exec', 'prepare']) {
  const original = DatabaseSync.prototype[name];
  DatabaseSync.prototype[name] = function (...args) {
    if (!opened.has(this)) {
      opened.add(this);
      // The setting is for one connection, and cannot change inside a transaction.
      this.exec('PRAGMA synchronous = OFF');
    }
    return original.apply(this, args);
  };
}
