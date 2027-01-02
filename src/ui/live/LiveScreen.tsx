import { type ReactElement } from 'react';
import { useStore } from 'zustand';

import { dashboardStore } from '../../dashboard/spa/store';
import { ColdBootView } from './ColdBootView';
import { LivePage, type LivePageVariant } from './LivePage';
import { deriveLivePageProps } from './live-page-props';

/**
 * The live and rest screens, without the nav and the top bar around them. Reads the store itself,
 * so the live frames redraw only this.
 *
 * @param variantOverride the URL's manual stage pin, or `null` to select from state.
 */
export function LiveScreen({
  variantOverride = null,
}: {
  variantOverride?: LivePageVariant | null;
}): ReactElement {
  const snapshot = useStore(dashboardStore, (s) => s.snapshot);
  const accumulator = useStore(dashboardStore, (s) => s.accumulator);
  const prescription = useStore(dashboardStore, (s) => s.prescription);
  const live = useStore(dashboardStore, (s) => s.live);
  // The HTTP poll status folds into BOTH the TopBar's per-device connection glyph (VW-67) and
  // the idle stage's connection hint (VW-68), so a sidecar-unreachable / stale poll degrades
  // the dot and flips the empty-state copy rather than showing a false green.
  const status = useStore(dashboardStore, (s) => s.status);
  // The 1 Hz clock (also bumped on every snapshot) — drives the rest stage's count-up
  // between sets. During a live set the `live` slice already re-renders this at ~20 Hz,
  // so the extra subscription only adds ticks while resting, which is when they matter.
  const nowMs = useStore(dashboardStore, (s) => s.nowMs);
  // The wall's chosen weight/force display unit (VW-63) — read here so the mapper can
  // label `SessionModel.unit` correctly; `LivePage` reads the same slice again for the
  // corner toggle and its own direct `displayUnit`-taking consumers.
  const displayUnit = useStore(dashboardStore, (s) => s.displayUnit);

  const page = deriveLivePageProps(
    { snapshot, accumulator, live, prescription, nowMs, pollStatus: status, displayUnit },
    variantOverride,
  );
  // No snapshot has landed yet (VW-68): an honest "connecting" state, not a blank stage.
  return page === null ? <ColdBootView /> : <LivePage {...page} />;
}
