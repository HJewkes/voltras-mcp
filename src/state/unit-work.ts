// Writes to a unit that will settle, or raise, a doubt about its load (VW-1200).
//
// Such a write acts on its slot after a wait, so `slot.swap` refuses while one is
// running. Tracked per client, so a new connection starts clean even when an old
// write never ends.

const runningByClient = new WeakMap<object, number>();

/** Run one write, or a sequence of them. `work` is called before this first yields. */
export async function trackUnitWork<T>(client: object, work: () => Promise<T>): Promise<T> {
  adjust(client, 1);
  try {
    return await work();
  } finally {
    adjust(client, -1);
  }
}

/** {@link trackUnitWork} for one sequence that writes to several units. */
export function trackSharedWork<T>(clients: readonly object[], work: () => Promise<T>): Promise<T> {
  return clients.reduceRight<() => Promise<T>>(
    (inner, client) => () => trackUnitWork(client, inner),
    work,
  )();
}

export function hasUnitWork(client: object): boolean {
  return (runningByClient.get(client) ?? 0) > 0;
}

function adjust(client: object, by: 1 | -1): void {
  runningByClient.set(client, (runningByClient.get(client) ?? 0) + by);
}
