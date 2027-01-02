// Timers, a host file (see `ids.ts`).

import { setTimeout as nodeDelay } from 'node:timers/promises';

export function delay(ms: number): Promise<void> {
  return nodeDelay(ms);
}

/** Lets the process end while `timer` is still pending. Returns the same timer. */
export function quietTimer(timer: ReturnType<typeof setTimeout>): typeof timer {
  return timer.unref();
}
