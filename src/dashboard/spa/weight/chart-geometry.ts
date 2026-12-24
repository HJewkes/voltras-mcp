/**
 * Scales, ticks and label placement for the `#/weight` charts (VW-1010). Pure: the
 * components hand in data and a box and draw what comes back.
 */

const DAY_MS = 86_400_000;

/** 'YYYY-MM-DD' as epoch ms at UTC midnight: a day's position on a time axis. */
export function dayMs(on: string): number {
  return Date.parse(`${on}T00:00:00Z`);
}

export interface Domain {
  min: number;
  max: number;
}

/** A linear map from `domain` onto `[from, to]` px. */
export function scale(domain: Domain, from: number, to: number): (v: number) => number {
  const span = domain.max - domain.min || 1;
  return (v) => from + ((v - domain.min) / span) * (to - from);
}

const NICE_STEPS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100];

/** Round value ticks, about `target` of them, covering `domain`. */
export function valueTicks(domain: Domain, target = 5): number[] {
  const raw = (domain.max - domain.min) / target;
  const step = NICE_STEPS.find((s) => s >= raw) ?? NICE_STEPS[NICE_STEPS.length - 1];
  const ticks: number[] = [];
  for (let v = Math.ceil(domain.min / step) * step; v <= domain.max + 1e-9; v += step) {
    ticks.push(Math.round(v * 10) / 10);
  }
  return ticks;
}

/** `values`' extent, padded by `pad` either side. A lone value gets the pad alone. */
export function paddedDomain(values: readonly number[], pad: number): Domain | null {
  if (values.length === 0) return null;
  return { min: Math.min(...values) - pad, max: Math.max(...values) + pad };
}

export interface TimeTick {
  ms: number;
  label: string;
}

/** The first of each month inside the domain, every `stepMonths` months. */
function monthStarts(domain: Domain, stepMonths: number): Date[] {
  const start = new Date(domain.min);
  const starts: Date[] = [];
  let year = start.getUTCFullYear();
  let month = start.getUTCMonth() + 1;
  for (;;) {
    year += Math.floor(month / 12);
    month %= 12;
    const at = new Date(Date.UTC(year, month, 1));
    if (at.getTime() > domain.max) return starts;
    if (month % stepMonths === 0) starts.push(at);
    month += 1;
  }
}

/**
 * Month ticks spaced at least `minGapPx` apart: every month, every quarter or every year.
 * January reads as its year, so a long range says where each year starts.
 */
export function timeTicks(domain: Domain, widthPx: number, minGapPx = 56): TimeTick[] {
  const pxPerMonth = (widthPx / (domain.max - domain.min)) * 30.4 * DAY_MS;
  const stepMonths = [1, 3, 6, 12].find((m) => m * pxPerMonth >= minGapPx) ?? 12;
  return monthStarts(domain, stepMonths).map((at) => ({
    ms: at.getTime(),
    label:
      at.getUTCMonth() === 0
        ? String(at.getUTCFullYear())
        : at.toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' }),
  }));
}

/**
 * Move label positions apart so no two sit closer than `gap`, keeping each as near its own
 * place as the others allow, and all inside `[low, high]`. Returns positions in input order.
 */
export function spreadLabels(
  positions: readonly number[],
  gap: number,
  low: number,
  high: number,
): number[] {
  if (positions.length === 0) return [];
  const order = positions.map((p, i) => ({ p, i })).sort((a, b) => a.p - b.p);
  const placed = order.map((o) => Math.min(Math.max(o.p, low), high));
  for (let k = 1; k < placed.length; k++) placed[k] = Math.max(placed[k], placed[k - 1] + gap);
  placed[placed.length - 1] = Math.min(placed[placed.length - 1], high);
  for (let k = placed.length - 2; k >= 0; k--) placed[k] = Math.min(placed[k], placed[k + 1] - gap);
  const out = new Array<number>(positions.length);
  order.forEach((o, k) => (out[o.i] = placed[k]));
  return out;
}

/** About how wide a label is at the chart font, in px. */
export function labelWidth(text: string, fontPx = 12): number {
  return text.length * fontPx * 0.6;
}

/** A centred label's x, pulled in so the whole label stays between `left` and `right`. */
export function clampLabelX(x: number, text: string, left: number, right: number): number {
  const half = labelWidth(text) / 2;
  return Math.min(Math.max(x, left + half), right - half);
}

/** An SVG path through `points`. */
export function linePath(points: readonly { x: number; y: number }[]): string {
  return points.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join('');
}
