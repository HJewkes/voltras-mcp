// When a unit last had a load set and read back (VW-1143).
//
// Kept by connection, not by slot: it moves with the unit in `slot.swap`, and a unit that connects
// again starts with none. A screen may end a warning on it, so a time that is missing is safe and
// one that belongs to another unit is not.

interface HasClient {
  client: object;
}

const confirmedAt = new WeakMap<object, number>();

/** Before a load write: whatever was confirmed is about to change. */
export function forgetConfirmedLoad({ client }: HasClient): void {
  confirmedAt.delete(client);
}

export function noteConfirmedLoad({ client }: HasClient): void {
  confirmedAt.set(client, Date.now());
}

/** This server's clock, in epoch ms. */
export function readConfirmedLoadAt({ client }: Partial<HasClient>): number | undefined {
  return client && confirmedAt.get(client);
}
