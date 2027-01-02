/**
 * The ported north-star live page (VW-38) — the DEFAULT live route.
 *
 * The `?live=1` opt-in is retired: this is what `/app` renders (see `main.tsx`), no query
 * param involved. `?variant=` survives as a manual stage pin only (see
 * `live-page/stage-variant.ts`).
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
import { LivePage, type LivePageProps, type LivePageVariant } from '../live-page/LivePage';
import { ColdBootView } from '../live-page/ColdBootView';
import { mapStoreToDashboardModel, type LiveViewSources } from './live-view';
import {
  mapLastSetToFatigueModel,
  mapStoreToDivergingHeroModel,
  mapStoreToFatigueModel,
} from './fatigue-view';
import { selectLiveVariant } from '../live-page/stage-variant';
import { deriveBarView } from '../bar-lane';
import { allowsWorkout, hasOpenSet } from '../adapter';
import { needsHold } from '../../../ui/control/use-hold';
import { useScreenWakeLock } from '../use-screen-wake-lock';

/**
 * Everything the live page renders from, off the store slices (pure). Null on cold boot,
 * before any snapshot has landed.
 */
export function deriveLivePageProps(
  sources: LiveViewSources,
  variantOverride: LivePageVariant | null,
): LivePageProps | null {
  // Which stage this frame shows. Derived from the SAME snapshot every model below reads,
  // so a variant swap and the data that justifies it land in one render — the dual stage
  // is never asked to draw a slot that has already gone, and the single stage it falls
  // back to renders the surviving slot's set rather than a blank frame.
  const variant = selectLiveVariant(sources.snapshot, variantOverride);

  const model = mapStoreToDashboardModel(sources);
  if (model === null) return null;
  // The diverging dual hero (VMCP-04.05) + the L/R callout, from the same store slices.
  // Only built when the dual variant is mounted. A null SIDE is an unbound slot, so the
  // stage draws an awaiting wing rather than a fabricated one; a null ASYMMETRY means it
  // could not be computed honestly and the callout simply is not drawn.
  const isDual = variant === 'live-dual';
  const hero = isDual ? mapStoreToDivergingHeroModel(sources) : undefined;
  // ONE fatigue model per page, both variants — `LiveFatigueModel` specifies exactly one
  // athlete-level card even with two devices live (the limbs are folded inside the mapper).
  // The single stage renders it in full via `LiveFatiguePanel`; the diverging stage takes
  // only its `asymmetry`, which is the sole genuinely per-limb figure on it.
  const fatigue = mapStoreToFatigueModel(sources);
  const asymmetry = isDual ? (fatigue?.asymmetry ?? null) : null;
  // Two units sharing one bar (VW-1105): one lane, its agreement chip, and the bar's load.
  const bar = deriveBarView(sources.snapshot, sources.displayUnit ?? 'lbs');

  // Read only between sets: the open set's own model replaces it.
  const lastSet = fatigue === null ? mapLastSetToFatigueModel(sources) : null;

  return { variant, model, hero, asymmetry, fatigue, lastSet, bar };
}

/**
 * @param variantOverride the URL's manual stage pin, or `null` to select from state.
 */
export function LivePagePanel({
  variantOverride = null,
}: {
  variantOverride?: LivePageVariant | null;
}): React.JSX.Element | null {
  const snapshot = useStore(dashboardStore, (s) => s.snapshot);
  // A phone with workout buttons may be in a pocket during a set, where a dark screen takes no taps
  // (VW-1143). Without them it stays on, for the live bars.
  const isInPocket = needsHold() && allowsWorkout(snapshot) && hasOpenSet(snapshot!);
  useScreenWakeLock(!isInPocket);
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

  // The shell chrome (SideNav + TopBar, both store-fed) is shared with the planner
  // routes — see `DashboardChrome`. The wall gets `scroll` off: a wall dashboard is
  // exactly one screen, never a scrolling document. On cold boot (no snapshot yet)
  // the mappers have nothing to read, so the chrome falls back to an idle,
  // device-less shell around the ColdBootView (VW-68) rather than a blank viewport.
  return (
    <DashboardChrome route={{ name: 'live' }}>
      {/* Cold boot: no snapshot has landed yet (VW-68) — an honest "connecting" state inside
          the chrome rather than a blank stage. Once the first poll/SSE frame arrives the live
          page mounts. */}
      {page === null ? <ColdBootView /> : <LivePage {...page} />}
    </DashboardChrome>
  );
}
