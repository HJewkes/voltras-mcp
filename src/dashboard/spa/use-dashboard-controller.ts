import { useEffect } from 'react';
import { useStore } from 'zustand';

import { resumeLoad } from '../../ui/control/load-taps';
import type { PrescriptionView } from './adapter';
import { createLiveStreamController } from './live-stream';
import { refreshSnapshot } from './refresh-snapshot';
import { screenSource } from './source-in-use';
import { dashboardStore } from './store';

// Reconciliation backstop (VMCP-03.04): structural changes now arrive instantly via
// the `snapshot` SSE push, so the poll no longer needs to be fast. It stays as the
// correctness net that catches anything the stream misses (SSE unavailable/reconnecting,
// or a connection/settings change that isn't a set boundary).
const POLL_INTERVAL_MS = 2000;
const TICK_INTERVAL_MS = 1000;
/** Strength trend is historical, not live — poll it slowly, and on exercise change. */
const TREND_INTERVAL_MS = 15_000;

/**
 * Owns the store's I/O: the 2 s `/api/snapshot` poll + 1 s staleness tick, the
 * ~15 s prescription refetch (refetched when the active exercise changes), and the
 * live SSE subscription. Each just calls a store action — no component state lives
 * here. `LivePagePanel` reads the resulting store slices directly.
 */
export function useDashboardController(): void {
  // Server resolves the active exercise when no id is given; refetch history on change.
  const exerciseName = useStore(dashboardStore, (s) => s.snapshot?.session?.exerciseName ?? null);

  useEffect(() => {
    void refreshSnapshot();
    void resumeLoad();
    const pollId = setInterval(() => void refreshSnapshot(), POLL_INTERVAL_MS);
    const tickId = setInterval(() => dashboardStore.getState().tick(Date.now()), TICK_INTERVAL_MS);

    return () => {
      clearInterval(pollId);
      clearInterval(tickId);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const fetchSlow = async (): Promise<void> => {
      try {
        const path = '/api/session-plan';
        const { plan } = await screenSource().read<{ plan?: PrescriptionView | null }>(path);
        if (!cancelled) dashboardStore.getState().applyHistorical({ prescription: plan ?? null });
      } catch {
        // best-effort; keep the last-known values on a transient failure
      }
    };
    void fetchSlow();
    const id = setInterval(() => void fetchSlow(), TREND_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [exerciseName]);

  // The live SSE subscription now lives in the store; start it once. The overlay
  // frames feed `setLive`; the structural `snapshot` push feeds `applySnapshot`
  // (rev-guarded), so set/session boundaries reflect immediately without the poll.
  useEffect(
    () =>
      createLiveStreamController(
        (m, slot) => dashboardStore.getState().setLive(m, slot),
        (snap) => dashboardStore.getState().applySnapshot(snap, Date.now()),
        (signal, slot) => dashboardStore.getState().setIsometric(signal, slot),
        (result) => dashboardStore.getState().setIsometricResult(result),
        (line) => dashboardStore.getState().setCoachLine(line),
      ),
    [],
  );
}
