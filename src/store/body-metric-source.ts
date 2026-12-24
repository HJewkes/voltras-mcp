/**
 * Where a `body_metrics` reading came from (v49, VW-1009). `manual` is a reading the lifter
 * logged through the server, and every row written before v49 is one. The others arrive by
 * import: a scale's own export, a coach check-in, or a lab measurement. The source is part of
 * the row's identity, so an imported reading and a hand-logged one at the same instant are two
 * rows, and neither overwrites the other.
 *
 * v54 (VW-1101) adds two for old weights: `clinic_scale`, a clinic's scale, which reads apart
 * from the home scale and is kept as its own series, and `personal_log`, the lifter's own
 * written log of home weigh-ins.
 */
export const BODY_METRIC_SOURCES = [
  'scale_export',
  'manual',
  'checkin_report',
  'lab',
  'clinic_scale',
  'personal_log',
] as const;

export type BodyMetricSource = (typeof BODY_METRIC_SOURCES)[number];

/** The sources an import batch may carry; a hand-logged reading never belongs to one. */
export const IMPORTED_BODY_METRIC_SOURCES = BODY_METRIC_SOURCES.filter(
  (source): source is Exclude<BodyMetricSource, 'manual'> => source !== 'manual',
);

/**
 * How much of a reading's date is known (v54, VW-1101). `day` is every reading before v54 and
 * every reading logged through the server. `month` is a date the source gave only to within its
 * month: the stored day is the one the source wrote, and nothing may read it as exact.
 */
export const BODY_METRIC_DATE_PRECISIONS = ['day', 'month'] as const;

export type BodyMetricDatePrecision = (typeof BODY_METRIC_DATE_PRECISIONS)[number];

export function isBodyMetricDatePrecision(value: string): value is BodyMetricDatePrecision {
  return (BODY_METRIC_DATE_PRECISIONS as readonly string[]).includes(value);
}

export function isBodyMetricSource(value: string): value is BodyMetricSource {
  return (BODY_METRIC_SOURCES as readonly string[]).includes(value);
}

/**
 * How a weight milestone is judged (v49, VW-1009). `trend_at_or_below` reads the smoothed
 * trend, `reading_below` one counted reading, `held_below` every counted reading in a window.
 * The values themselves are the lifter's, so they live in `weight_milestones`, never in code.
 */
export const WEIGHT_MILESTONE_KINDS = ['trend_at_or_below', 'reading_below', 'held_below'] as const;

export type WeightMilestoneKind = (typeof WEIGHT_MILESTONE_KINDS)[number];
