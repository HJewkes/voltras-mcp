/**
 * The three small `#/weight` charts as positions (VW-1010): the change each week as bars
 * from a zero line, and the body-fat readings as dots with their measurement error, joined
 * only within one source's run. Pure.
 */
import type { BodyFatPoint, WeeklyChange } from '../../read-models/weight-overview.js';
import { convertMass, type MassUnit } from '../live-page/mass.js';
import {
  clampLabelX,
  dayMs,
  linePath,
  paddedDomain,
  scale,
  type Domain,
} from './chart-geometry.js';
import type { PlacedText } from './trend-chart-model.js';
import { dayText, signedNumber } from './weight-model.js';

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
}

export interface WeeklyBarsModel {
  zeroY: number;
  bars: WeekBar[];
}

export function buildWeeklyBars(
  weeks: readonly WeeklyChange[],
  unit: MassUnit,
  width: number,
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
  return {
    zeroY,
    bars: values.map((v, i) => {
      const x = i * slot + slot * 0.15;
      const barWidth = slot * 0.7;
      if (v === null) return { x, width: barWidth, bar: null, latest: i === values.length - 1 };
      const end = y(v);
      const labelY = v < 0 ? end + 12 : end - 4;
      const text = signedNumber(v);
      return {
        x,
        width: barWidth,
        bar: {
          y: Math.min(end, zeroY),
          height: Math.max(1, Math.abs(end - zeroY)),
          label: labelled(i) ? { x: x + barWidth / 2, y: labelY, text, anchor: 'middle' } : null,
        },
        latest: i === values.length - 1,
      };
    }),
  };
}

export interface BodyFatDot {
  x: number;
  y: number;
  error: { top: number; bottom: number } | null;
  /** Only the latest reading is labelled once there are more than a few. */
  label: PlacedText | null;
}

export interface BodyFatModel {
  dots: BodyFatDot[];
  /** One path per run of two or more same-source readings. */
  runPaths: string[];
  xLabels: PlacedText[];
}

const MAX_LABELLED_DOTS = 5;
const BF_INSET = { left: 16, right: 52, top: 10, bottom: 22 };

function bodyFatDomain(points: readonly BodyFatPoint[]): Domain {
  const values = points.flatMap((p) => [
    p.pct - (p.errorPctPoints ?? 0),
    p.pct + (p.errorPctPoints ?? 0),
  ]);
  return paddedDomain(values, 0.5) ?? { min: 0, max: 1 };
}

export function buildBodyFat(
  runs: readonly BodyFatPoint[][],
  width: number,
  today: string,
): BodyFatModel {
  const all = runs.flat();
  const xs = all.map((p) => dayMs(p.on));
  const xDomain = { min: Math.min(...xs), max: Math.max(...xs) };
  const left = BF_INSET.left;
  const right = width - BF_INSET.right;
  const x = xDomain.min === xDomain.max ? () => (left + right) / 2 : scale(xDomain, left, right);
  const y = scale(bodyFatDomain(all), SMALL_CHART_HEIGHT - BF_INSET.bottom, BF_INSET.top);
  const at = (p: BodyFatPoint) => ({ x: x(dayMs(p.on)), y: y(p.pct) });
  const labelled = (i: number) => all.length <= MAX_LABELLED_DOTS || i === all.length - 1;
  const dots = all.map((p, i): BodyFatDot => {
    const { x: px, y: py } = at(p);
    const e = p.errorPctPoints;
    return {
      x: px,
      y: py,
      error: e === null ? null : { top: y(p.pct + e), bottom: y(p.pct - e) },
      label: labelled(i)
        ? { x: px + 10, y: py + 4, text: `${p.pct.toFixed(1)}%`, anchor: 'start' }
        : null,
    };
  });
  const ends = all.length > 1 ? [all[0], all[all.length - 1]] : all;
  return {
    dots,
    runPaths: runs.filter((r) => r.length > 1).map((r) => linePath(r.map(at))),
    xLabels: ends.map((p) => {
      const text = dayText(p.on, today);
      return {
        x: clampLabelX(at(p).x, text, 0, width),
        y: SMALL_CHART_HEIGHT - 4,
        text,
        anchor: 'middle',
      };
    }),
  };
}
