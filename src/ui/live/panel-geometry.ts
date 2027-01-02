/**
 * What the live stage and the IDLE stage share about `LiveFatiguePanel` that titan does not
 * export. Padding, gap, card width and the hero/card split come from titan's `panelLayout` and
 * `panelBodySplit`, called by both stages; only the stage-side body-height rule stays local.
 *
 * Pure — no `react-native` import — so the node-side vitest run can assert on them
 * (see `spa-panel-geometry.test.ts`); anything defined in a `.tsx` here is untestable.
 */

import { HERO_EYEBROW_ALLOWANCE, panelBodySplit, type panelLayout } from '@titan-design/react-ui';

/** Stays local: titan sizes `bodyHeight` inside its padding but exports no stage-side chrome. */
export const FATIGUE_PANEL_CHROME = 48;

/** Stays local: titan's `bodyHeight` default (508) is a parameter default, not an export. */
export const FATIGUE_PANEL_FALLBACK_BODY = 508;

/**
 * The panel body height for a measured stage height, matching what `SingleFatigueStage` feeds
 * `LiveFatiguePanel`. An unmeasured stage (0, before the first `onLayout`) falls back to
 * titan's own default rather than collapsing to nothing.
 */
export function panelBodyHeight(stageHeight: number): number {
  if (stageHeight <= 0) return FATIGUE_PANEL_FALLBACK_BODY;
  return Math.max(0, stageHeight - FATIGUE_PANEL_CHROME);
}

/** titan's `EmptyState` with a title and a two-line description, as it renders. */
export const IDLE_FULL_COPY_HEIGHT = 276;
/** The same words with no icon and none of `EmptyState`'s own padding. */
export const IDLE_COMPACT_COPY_HEIGHT = 72;
/** The loaded weight and its label; on a shared bar, with a caption that may take two lines. */
export const IDLE_LOAD_HEIGHT = 60;
export const IDLE_BAR_LOAD_HEIGHT = 96;
/** The baseline under the copy, and the gap between the copy and the loaded weight. */
const IDLE_BASELINE_HEIGHT = 12;
export const IDLE_COPY_GAP = 8;

export interface IdleStageSplit {
  heroHeight: number;
  /** Null when the outline of the fatigue card would take the room the load needs. */
  cardHeight: number | null;
  /** Whether the copy keeps its icon and spacing. */
  hasFullCopy: boolean;
}

/**
 * The idle stage's heights (VW-1176). The load on the units is a safety readout, so on a short
 * stage everything else gives way to it: first the copy's icon, then the card's outline, which
 * holds no reading. With room for both this is titan's own split, so the first set populates the
 * panel in place.
 */
export function idleStageSplit(
  bodyHeight: number,
  layout: ReturnType<typeof panelLayout>,
  loadHeight: number,
): IdleStageSplit {
  const load = loadHeight === 0 ? 0 : loadHeight + IDLE_COPY_GAP;
  const fullHeight = IDLE_FULL_COPY_HEIGHT + load + IDLE_BASELINE_HEIGHT;
  const compactHeight = IDLE_COMPACT_COPY_HEIGHT + load + IDLE_BASELINE_HEIGHT;
  const { cardHeight } = panelBodySplit(bodyHeight, layout);
  const alone = Math.max(0, bodyHeight - HERO_EYEBROW_ALLOWANCE);
  const besideCard = layout.stacked ? alone - layout.gap - cardHeight : alone;
  if (!layout.stacked || besideCard >= compactHeight) {
    return { heroHeight: besideCard, cardHeight, hasFullCopy: besideCard >= fullHeight };
  }
  return { heroHeight: alone, cardHeight: null, hasFullCopy: alone >= fullHeight };
}
