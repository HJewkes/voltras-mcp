// expo-sqlite gives each synchronous call 1 MB of new shared memory in a browser. A workout makes
// them faster than the browser takes them back, and then no call works any more.

/** What `invokeWorkerSync` in expo-sqlite asks for. */
const RESULT_BYTES = 1024 * 1024;

let isDone = false;

/**
 * Every synchronous call gets the same memory for its result. That is safe: they come one at a time,
 * the database's worker does them in order, and each has a lock of its own.
 */
export function reuseResultMemory(): void {
  if (isDone || typeof SharedArrayBuffer === 'undefined') return;
  isDone = true;
  const kept = new SharedArrayBuffer(RESULT_BYTES);
  globalThis.SharedArrayBuffer = new Proxy(SharedArrayBuffer, {
    construct: (Memory, args: [number]) => (args[0] === RESULT_BYTES ? kept : new Memory(...args)),
  });
}
