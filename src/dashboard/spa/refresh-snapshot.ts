import { dashboardStore } from './store';
import { screenSource } from './source-in-use';

/** Read `/api/snapshot` into the store, or mark the poll failed. Never throws. */
export async function refreshSnapshot(signal?: AbortSignal): Promise<void> {
  try {
    const data = await screenSource().snapshot(signal);
    dashboardStore.getState().applySnapshot(data, Date.now());
  } catch {
    dashboardStore.getState().markError();
  }
}
