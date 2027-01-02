import { useStore } from 'zustand';

import { dashboardStore } from '../../dashboard/spa/store';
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

/**
 * Whether the card speaks for what is on the units, so the page does not say it a second time. A
 * card with a dash for a number does not: a bar's "treat the bar as loaded" stays up then.
 */
export function useCardGivesLoad(): boolean {
  const hasDoubt = useLoadDoubt() !== null;
  const nowLbs = useStore(dashboardStore, (s) => readLoadView(s.snapshot)?.nowLbs ?? null);
  return hasDoubt || nowLbs !== null;
}
