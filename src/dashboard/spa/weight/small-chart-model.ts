/**
 * The two small `#/weight` charts as positions (VW-1010): the change each week as bars
 * from a zero line with the phase start marked, and the waist as labelled dots under its
 * 4-week mean, broken where the readings are more than 21 days apart. Pure.
 */
import type { WaistReading, WeeklyChange } from '../../read-models/weight-overview.js';
import { convertMass, type MassUnit } from '../../../ui/live/mass.js';
import {
  clampLabelX,
  dayMs,
  linePath,
  paddedDomain,
  scale,
  type Domain,
} from './chart-geometry.js';
import type { PlacedText } from './trend-chart-model.js';
import { seriesDayText, signedNumber } from './weight-model.js';

export const SMALL_CHART_HEIGHT = 140;
const ZERO_LABEL_ROOM = 16;
const BAR_LABEL_ROOM = 14;
/** Narrower than this and only every other week, counted back from the latest, is labelled. */
const MIN_LABELLED_SLOT_PX = 30;

export interface WeekBar {
  x: number;
  width: number;
  /** `null` is a week without a change to draw: a blank slot. */
  /** `label` is `null` on every other bar when the bars are too narrow to label each one. */
  bar: { y: number; height: number; label: PlacedText | null } | null;
  latest: boolean;
  /** The whole week ended on or before the phase began: drawn dimmed. */
  beforePhase: boolean;
}

export interface WeeklyBarsModel {
  zeroY: number;
  bars: WeekBar[];
  /** Where the phase began on the bars' time line, or `null` with no phase in view. */
  phaseStart: { x: number; label: PlacedText } | null;
}

const DAY_MS = 86_400_000;

/**
 * The phase start's x: each bar's slot spans its week, so the start falls inside the slot of
 * the week holding it, at the fraction of that week already gone.
 */
function phaseStartMark(
  weeks: readonly WeeklyChange[],
  phaseStartOn: string | null,
  slot: number,
  width: number,
): WeeklyBarsModel['phaseStart'] {
  if (phaseStartOn === null || weeks.length === 0) return null;
  const firstWeekStart = dayMs(weeks[0].endsOn) - 7 * DAY_MS;
  const weeksIn = (dayMs(phaseStartOn) - firstWeekStart) / (7 * DAY_MS);
  if (weeksIn <= 0 || weeksIn >= weeks.length) return null;
  const x = weeksIn * slot;
  const text = 'Phase start';
  return { x, label: { x: clampLabelX(x, text, 0, width), y: 11, text, anchor: 'middle' } };
}

export function buildWeeklyBars(
  weeks: readonly WeeklyChange[],
  unit: MassUnit,
  width: number,
  phaseStartOn: string | null = null,
): WeeklyBarsModel {
  const values = weeks.map((w) => (w.changeLbs === null ? null : convertMass(w.changeLbs, unit)));
  const peak = Math.max(0.5, ...values.map((v) => Math.abs(v ?? 0)));
  const hasUp = values.some((v) => v !== null && v > 0);
  const hasDown = values.some((v) => v !== null && v < 0);
  const top = ZERO_LABEL_ROOM + BAR_LABEL_ROOM;
  const bottom = SMALL_CHART_HEIGHT - BAR_LABEL_ROOM;
  const domain: Domain = { min: hasDown ? -peak : 0, max: hasUp ? peak : 0 };
  if (domain.min === domain.max) domain.max = peak;
  const y = scale(domain, bottom, top);
  const slot = width / Math.max(1, weeks.length);
  const zeroY = y(0);
  const every = slot < MIN_LABELLED_SLOT_PX ? 2 : 1;
  const labelled = (i: number) => (values.length - 1 - i) % every === 0;
  const beforePhase = (i: number) => phaseStartOn !== null && weeks[i].endsOn <= phaseStartOn;
  return {
    zeroY,
    phaseStart: phaseStartMark(weeks, phaseStartOn, slot, width),
    bars: values.map((v, i) => {
      const x = i * slot + slot * 0.15;
      const barWidth = slot * 0.7;
      const shared = {
        x,
        width: barWidth,
        latest: i === values.length - 1,
        beforePhase: beforePhase(i),
      };
      if (v === null) return { ...shared, bar: null };
      const end = y(v);
      const labelY = v < 0 ? end + 12 : end - 4;
      const text = signedNumber(v);
      return {
        ...shared,
        bar: {
          y: Math.min(end, zeroY),
          height: Math.max(1, Math.abs(end - zeroY)),
          label: labelled(i) ? { x: x + barWidth / 2, y: labelY, text, anchor: 'middle' } : null,
        },
      };
    }),
  };
}

export interface WaistModel {
  /** One path per unbroken run of the 4-week mean with two or more points. */
  meanPaths: string[];
  dots: { x: number; y: number }[];
  /** The value over the first and last reading, and over every one when there are few. */
  valueLabels: PlacedText[];
  xLabels: PlacedText[];
}

const WAIST_INSET = { left: 18, right: 18, top: 26, bottom: 24 };
const MAX_LABELLED_WAIST = 5;

export function buildWaist(
  readings: readonly WaistReading[],
  mean: readonly WaistReading[][],
  width: number,
  today: string,
) {
  const xs = readings.map((r) => dayMs(r.on));
  const left = WAIST_INSET.left;
  const right = width - WAIST_INSET.right;
  const xDomain = { min: Math.min(...xs), max: Math.max(...xs) };
  const x = xDomain.min === xDomain.max ? () => (left + right) / 2 : scale(xDomain, left, right);
  const raw = paddedDomain(
    readings.map((r) => r.inches),
    0,
  )!;
  const pad = Math.max(0.3, (raw.max - raw.min) * 0.15);
  const y = scale(
    { min: raw.min - pad, max: raw.max + pad },
    SMALL_CHART_HEIGHT - WAIST_INSET.bottom,
    WAIST_INSET.top,
  );
  const at = (r: WaistReading) => ({ x: x(dayMs(r.on)), y: y(r.inches) });
  const dots = readings.map(at);
  const last = readings.length - 1;
  const labelled = (i: number) => readings.length <= MAX_LABELLED_WAIST || i === 0 || i === last;
  const ends = last > 0 ? [0, last] : [0];
  return {
    meanPaths: mean.filter((run) => run.length > 1).map((run) => linePath(run.map(at))),
    dots,
    valueLabels: readings.flatMap((r, i) => {
      if (!labelled(i)) return [];
      const text = r.inches.toFixed(1);
      return [
        {
          x: clampLabelX(dots[i].x, text, 0, width),
          y: dots[i].y - 10,
          text,
          anchor: 'middle' as const,
        },
      ];
    }),
    xLabels: ends.map((i) => {
      const text = seriesDayText(readings[i].on, readings[0].on, today);
      return {
        x: clampLabelX(dots[i].x, text, 0, width),
        y: SMALL_CHART_HEIGHT - 4,
        text,
        anchor: 'middle' as const,
      };
    }),
  } satisfies WaistModel;
}
