import { useStore } from 'zustand';

import { dashboardStore } from '../../dashboard/spa/store';
import type { SessionModel } from '../live/model';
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
 * While it asks how the units are joined, what free cables are set to does not matter yet.
 */
export function useCardGivesLoad({ loadState }: Pick<SessionModel, 'loadState'>): boolean {
  const hasDoubt = useLoadDoubt() !== null;
  const snapshot = useStore(dashboardStore, (s) => s.snapshot);
  const view = readLoadView(snapshot);
  const isAskingFirst = view?.ask != null && loadState === 'unloaded';
  return hasDoubt || isAskingFirst || (view?.nowLbs ?? null) !== null;
}
