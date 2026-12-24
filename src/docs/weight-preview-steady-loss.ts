// The `steady-loss` lifter behind `npm run dashboard:preview -- weight --state steady-loss`
// (VW-1100). Invented throughout: fourteen months from about 215 lb to about 180, weighed four
// days in five, a waist every five days apart from five weeks without one, and four
// air-displacement scans on one machine, the last with no machine written down. Between scans
// fat falls by 8 to 25 lb and lean moves by 2 to 7, so some lean changes are past what a
// repeat test can see and one is not.

import type { PutBodyMetricInput } from '../store/types.js';

export const STEADY_LOSS_HISTORY_DAYS = 420;

/** Days ago and the weight under the wobble on that day. */
const PATH: readonly [number, number][] = [
  [420, 215],
  [300, 205],
  [150, 192],
  [45, 181],
  [0, 180],
];

const WOBBLE = [0.6, -0.4, 0.9, -0.7, 0.1, 0.5, -1.0, 0.3, -0.2, 0.8, -0.5];

/** Days ago, lean mass in lb, and the machine as written, if it was. */
const SCANS: readonly [number, number, string?][] = [
  [410, 150, 'Bod Pod, east lab'],
  [265, 155, 'Bod Pod, east lab'],
  [155, 153, 'Bod Pod, east lab'],
  [50, 146],
];

const NO_WAIST = { from: 230, to: 196 } as const;

function pathLbs(daysAgo: number): number {
  const after = PATH.findIndex(([day]) => day <= daysAgo);
  if (after <= 0) return PATH[0][1];
  const [d0, w0] = PATH[after - 1];
  const [d1, w1] = PATH[after];
  return w0 + ((d0 - daysAgo) / (d0 - d1)) * (w1 - w0);
}

export function steadyLossLbs(daysAgo: number): number {
  return Math.round((pathLbs(daysAgo) + WOBBLE[daysAgo % WOBBLE.length]) * 10) / 10;
}

/** Four days in five. */
export function steadyLossDays(): number[] {
  const days: number[] = [];
  for (let daysAgo = STEADY_LOSS_HISTORY_DAYS; daysAgo >= 0; daysAgo--) {
    if (daysAgo % 5 !== 2) days.push(daysAgo);
  }
  return days;
}

/** About an inch for every 7.5 lb, with tape wobble on top. */
function waistOn(daysAgo: number, lbs: number): number | undefined {
  if (daysAgo % 5 !== 0 || daysAgo > 400) return undefined;
  if (daysAgo > NO_WAIST.to && daysAgo < NO_WAIST.from) return undefined;
  const tape = WOBBLE[(daysAgo / 5) % WOBBLE.length] * 0.3;
  return Math.round((40 - (215 - lbs) / 7.5 + tape) * 10) / 10;
}

function scanOn(daysAgo: number, lbs: number) {
  const found = SCANS.find(([day]) => day === daysAgo);
  if (found === undefined) return {};
  const [, leanLbs, measurementProtocol] = found;
  return {
    bodyFatPct: Math.round(((lbs - leanLbs) / lbs) * 1000) / 10,
    bodyFatSource: 'bodpod' as const,
    ...(measurementProtocol === undefined ? {} : { measurementProtocol }),
  };
}

export function steadyLossRow(daysAgo: number): Omit<PutBodyMetricInput, 'userId' | 'measuredAt'> {
  const bodyweightLbs = steadyLossLbs(daysAgo);
  const waistIn = waistOn(daysAgo, bodyweightLbs);
  return {
    bodyweightLbs,
    ...(waistIn === undefined ? {} : { waistIn }),
    ...scanOn(daysAgo, bodyweightLbs),
  };
}
