// How a bar's one count reads in tool results and channel events (VW-1102).
//
// The wording is an instrument note about the two units. It never names a lifter's side,
// an imbalance or a fault: on a rigid bar both cables move together.

import { describeBarCount, type BarCount, type BarCountBasis } from './bar-count.js';

/** The bar count as a tool result or event carries it. */
export interface BarCountView {
  count: number;
  basis: BarCountBasis;
  units_disagree: boolean;
  /** Each unit's own count; null when that unit reported none. Left unit first. */
  units: {
    set_id: string;
    unit: 'left' | 'right' | null;
    device_id: string | null;
    count: number | null;
  }[];
  higher_set_id: string | null;
  /** `units 8/9, counted 8 (left unit 8, right unit 9)`; present only when they disagree. */
  note?: string;
}

export function barCountView(bar: BarCount): BarCountView {
  return {
    count: bar.count,
    basis: bar.basis,
    units_disagree: bar.unitsDisagree,
    units: bar.units.map((unit) => ({
      set_id: unit.setId,
      unit: unit.side,
      device_id: unit.deviceId,
      count: unit.count,
    })),
    higher_set_id: bar.higherSetId,
    ...(bar.unitsDisagree ? { note: describeBarCount(bar) } : {}),
  };
}

/** `8/9`: the two units' counts, left unit first, `-` for a unit that sent none. */
export function barUnitCounts(bar: BarCount): string {
  return bar.units.map((unit) => (unit.count === null ? '-' : String(unit.count))).join('/');
}

interface ChannelPayload {
  meta: Record<string, string>;
  content: string;
}

/**
 * Add the bar's count to the `set_ended` of the second unit to close: the first close
 * cannot know it yet. `rep_count` stays this unit's own count; `bar_rep_count` is the bar's.
 */
export function withBarCount(payload: ChannelPayload, bar: BarCount): ChannelPayload {
  const content = JSON.parse(payload.content) as { summary?: string } & Record<string, unknown>;
  const barLine = bar.unitsDisagree ? describeBarCount(bar) : `both units counted ${bar.count}`;
  return {
    meta: {
      ...payload.meta,
      bar_rep_count: String(bar.count),
      bar_unit_counts: barUnitCounts(bar),
    },
    content: JSON.stringify({
      ...content,
      summary: `${content.summary ?? ''} Bar: ${barLine}.`.trim(),
      bar_count: barCountView(bar),
    }),
  };
}

/**
 * `bar_units_disagree`: the two units on one bar counted differently, or one counted
 * nothing. Replaces `bilateral_divergence` for a rigid pair. Advisory only.
 */
export function buildBarUnitsDisagreePayload(
  bar: BarCount,
  sessionId: string,
  slotId: string,
): ChannelPayload {
  const [first, second] = bar.units;
  const meta: Record<string, string> = {
    source: 'voltras',
    event_type: 'bar_units_disagree',
    slot_id: slotId,
    session_id: sessionId,
    set_id: first.setId,
    partner_set_id: second.setId,
    bar_rep_count: String(bar.count),
    bar_unit_counts: barUnitCounts(bar),
    basis: bar.basis,
  };
  const content = JSON.stringify({
    summary:
      `The two units on one bar read different counts: ${describeBarCount(bar)}. ` +
      'This is a note about the units, not about the lifter.',
    bar_count: barCountView(bar),
  });
  return { meta, content };
}
