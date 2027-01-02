import { useEffect, useState } from 'react';
import { useStore } from 'zustand';

import type { TodaysWorkout } from '../../dashboard/read-models/todays-workout.js';
import { hasOpenSet, type Snapshot } from '../../dashboard/spa/adapter';
import { screenSource } from '../../dashboard/spa/source-in-use';
import { dashboardStore } from '../../dashboard/spa/store';

const REFRESH_MS = 15_000;

/** Whether a screen may need the plan: up to the first set. The server lists nothing in a replay. */
function isBeforeFirstSet(snapshot: Snapshot | null): boolean {
  if (snapshot === null || hasOpenSet(snapshot)) return false;
  return snapshot.session === null || (snapshot.sets.completed ?? []).length === 0;
}

/**
 * Today's planned lifts, until the first set. Read again when the workout to start or to continue
 * changes, so the list never waits a whole refresh behind the buttons.
 */
export function useTodaysWorkout(): TodaysWorkout | null {
  const isDue = useStore(dashboardStore, (s) => isBeforeFirstSet(s.snapshot));
  const offeredId = useStore(dashboardStore, (s) => s.snapshot?.workoutOffer?.id ?? null);
  const unfinishedId = useStore(dashboardStore, (s) => s.snapshot?.unfinishedWorkout?.id ?? null);
  const [workout, setWorkout] = useState<TodaysWorkout | null>(null);
  useEffect(() => {
    if (!isDue) return;
    const stop = new AbortController();
    const read = async (): Promise<void> => {
      try {
        const url = '/api/todays-workout';
        const answer = await screenSource().read<{ workout: TodaysWorkout | null }>(
          url,
          stop.signal,
        );
        if (!stop.signal.aborted) setWorkout(answer.workout);
      } catch {
        // Keep the last list: the shell already says when the server cannot be reached.
      }
    };
    void read();
    const timer = setInterval(() => void read(), REFRESH_MS);
    return () => {
      stop.abort();
      clearInterval(timer);
    };
  }, [isDue, offeredId, unfinishedId]);
  return isDue ? workout : null;
}
