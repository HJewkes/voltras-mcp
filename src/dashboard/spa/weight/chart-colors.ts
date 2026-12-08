/**
 * The `#/weight` charts' colours, all titan semantic tokens (VW-1010). One colour for the
 * weight whichever way it moves: nothing here is green for down or red for up.
 */
import { resolveColor } from '@titan-design/react-ui';

export const WEIGHT_CHART_COLORS = {
  series: resolveColor('status-info'),
  dot: resolveColor('text-tertiary'),
  grid: resolveColor('hairline-default'),
  milestone: resolveColor('brand-primary'),
  milestoneText: resolveColor('text-brand'),
  label: resolveColor('text-secondary'),
  strong: resolveColor('text-primary'),
  planned: resolveColor('text-secondary'),
  plane: resolveColor('surface-raised'),
  /** A clinic scale's readings: grey, apart from the home series (VW-1101). */
  clinic: resolveColor('text-tertiary'),
} as const;

/** The chart font, matching the page's body text. */
export const CHART_FONT_PX = 12;

/** The body-scan masses: one colour each, the same whichever way a mass moved. */
export const LAB_COLORS = {
  fat: resolveColor('data-10'),
  lean: resolveColor('data-2'),
} as const;
