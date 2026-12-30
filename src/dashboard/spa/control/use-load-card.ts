import { useStore } from 'zustand';

import { dashboardStore } from '../store';
import { doubtForLift, type LoadDoubt } from './load-doubt';
import { loadStore } from './load-taps';
import { readLoadView } from './load-view';

/** The load nobody could confirm, while the lift on screen may use one of its units. */
export function useLoadDoubt(): LoadDoubt | null {
  const doubt = useStore(loadStore, (s) => s.unconfirmed);
  const snapshot = useStore(dashboardStore, (s) => s.snapshot);
  return doubtForLift(doubt, snapshot);
}

/** Whether the load card has something to show: a load to change, or one nobody could confirm. */
export function useHasLoadCard(): boolean {
  const hasDoubt = useLoadDoubt() !== null;
  const hasView = useStore(dashboardStore, (s) => readLoadView(s.snapshot) !== null);
  return hasView || hasDoubt;
}
