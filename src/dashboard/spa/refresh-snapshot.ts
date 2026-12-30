import type { Snapshot } from './adapter';
import { readJson } from './api-client';
import { dashboardStore } from './store';

/** Read `/api/snapshot` into the store, or mark the poll failed. Never throws. */
export async function refreshSnapshot(signal?: AbortSignal): Promise<void> {
  try {
    // `readJson` is also what sends a revoked phone back to the pairing page, on every route.
    const data = await readJson<Snapshot>('/api/snapshot', signal);
    dashboardStore.getState().applySnapshot(data, Date.now());
  } catch {
    dashboardStore.getState().markError();
  }
}
