import { delay } from '../../host/timers';

/** The store's own code for it. The rest of its error is words. */
const BUSY = 'STORE_TRANSACTION_BUSY';
const WAIT_MS = 40;
/** Longer than any transaction of this app. */
const MOST_TRIES = 75;

const isBusy = (error: unknown): boolean => (error as { code?: unknown } | null)?.code === BUSY;

/**
 * Reads again while the store is inside a transaction of sync or of the engine, which refuses every
 * other caller. Only for reads: work that was half written must not run twice.
 */
export async function whenFree<T>(read: () => Promise<T>, tries = MOST_TRIES): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (!isBusy(error) || tries <= 1) throw error;
  }
  await delay(WAIT_MS);
  return whenFree(read, tries - 1);
}
