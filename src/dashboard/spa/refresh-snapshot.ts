import type { Snapshot } from './adapter';
import { dashboardStore } from './store';

/** Read `/api/snapshot` into the store, or mark the poll failed. Never throws. */
export async function refreshSnapshot(): Promise<void> {
  try {
    const res = await fetch('/api/snapshot', { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    dashboardStore.getState().applySnapshot((await res.json()) as Snapshot, Date.now());
  } catch {
    dashboardStore.getState().markError();
  }
}
