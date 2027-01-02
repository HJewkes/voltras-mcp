/**
 * The ported north-star live page (VW-38) — the DEFAULT live route.
 *
 * The `?live=1` opt-in is retired: this is what `/app` renders (see `main.tsx`), no query
 * param involved. `?variant=` survives as a manual stage pin only (see
 * `ui/live/stage-variant.ts`).
 *
 * SINGLE vs DUAL comes from STATE (VMCP-04.07), not from a hand-typed URL:
 * {@link selectLiveVariant} reads which limb slots are bound off the snapshot, so a second
 * Voltra joining mid-session swaps the page to the diverging stage and a drop swaps it
 * back, with no reload. It is recomputed on every snapshot rather than latched at mount —
 * a latched variant would be wrong at exactly those two moments. `?variant=` survives as a
 * manual override for testing (see `readVariantOverride`).
 *
 * Self-subscribes to the store's `live` slice for the same reason `LiveReadout` does —
 * the SSE overlay writes at ~20 Hz, and reading it through the shell's `useDashboardModel`
 * would re-render every other panel at that rate. The shell passes only the slow slices.
 */
import React from 'react';
import { useStore } from 'zustand';
import { dashboardStore } from '../store';
import { DashboardChrome } from './DashboardChrome';
import { type LivePageVariant } from '../../../ui/live/LivePage';
import { LiveScreen } from '../../../ui/live/LiveScreen';
import { allowsWorkout, hasOpenSet } from '../adapter';
import { needsHold } from '../../../ui/control/use-hold';
import { useScreenWakeLock } from '../use-screen-wake-lock';

/**
 * @param variantOverride the URL's manual stage pin, or `null` to select from state.
 */
export function LivePagePanel({
  variantOverride = null,
}: {
  variantOverride?: LivePageVariant | null;
}): React.JSX.Element {
  // A phone with workout buttons may be in a pocket during a set, where a dark screen takes no taps
  // (VW-1143). Without them it stays on, for the live bars.
  const isInPocket = useStore(
    dashboardStore,
    ({ snapshot }) => needsHold() && allowsWorkout(snapshot) && hasOpenSet(snapshot!),
  );
  useScreenWakeLock(!isInPocket);

  // The shell chrome (SideNav + TopBar, both store-fed) is shared with the planner
  // routes — see `DashboardChrome`. The wall gets `scroll` off: a wall dashboard is
  // exactly one screen, never a scrolling document.
  return (
    <DashboardChrome route={{ name: 'live' }}>
      <LiveScreen variantOverride={variantOverride} />
    </DashboardChrome>
  );
}
