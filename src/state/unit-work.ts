// Writes to a unit that will settle, or raise, a doubt about its load (VW-1200).
//
// Such a write holds its slot across an await. Until it ends, the slot must not
// be given another unit (`slot.swap` refuses), and a slot removed meanwhile must
// still pass on what the write found. Tracked per client, so a new connection
// starts clean even when an old write never ends.

interface UnitWork {
  running: number;
  onIdle?: () => void;
}

const workByClient = new WeakMap<object, UnitWork>();

/** Run one write, or a sequence of them. `work` is called before this first yields. */
export async function trackUnitWork<T>(client: object, work: () => Promise<T>): Promise<T> {
  const entry = workOf(client);
  entry.running += 1;
  try {
    return await work();
  } finally {
    entry.running -= 1;
    if (entry.running === 0) entry.onIdle?.();
  }
}

export function hasUnitWork(client: object): boolean {
  return (workByClient.get(client)?.running ?? 0) > 0;
}

/** Call `listener` each time the client's work has ended, including work that starts later. */
export function onUnitWorkDone(client: object, listener: () => void): void {
  workOf(client).onIdle = listener;
}

function workOf(client: object): UnitWork {
  const entry = workByClient.get(client) ?? { running: 0 };
  workByClient.set(client, entry);
  return entry;
}
