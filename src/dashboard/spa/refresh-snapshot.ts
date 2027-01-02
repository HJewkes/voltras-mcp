import { dashboardStore } from './store';
import { webSource } from './web-source';

/** Read `/api/snapshot` into the store, or mark the poll failed. Never throws. */
export async function refreshSnapshot(signal?: AbortSignal): Promise<void> {
  try {
    const data = await webSource.snapshot(signal);
    dashboardStore.getState().applySnapshot(data, Date.now());
  } catch {
    dashboardStore.getState().markError();
  }
}
