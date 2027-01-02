import { deriveBarView } from '../../dashboard/spa/bar-lane';
import { type LivePageProps, type LivePageVariant } from './LivePage';
import { mapStoreToDashboardModel, type LiveViewSources } from './live-view';
import {
  mapLastSetToFatigueModel,
  mapStoreToDivergingHeroModel,
  mapStoreToFatigueModel,
} from './fatigue-view';
import { selectLiveVariant } from './stage-variant';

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
