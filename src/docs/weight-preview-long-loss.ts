// The `long-loss` lifter behind `npm run dashboard:preview -- weight --state long-loss`
// (VW-1100). Invented throughout: twenty months from about 330 lb to about 272, most days
// weighed, a waist every week apart from six weeks without one, and five air-displacement
// scans, the first on another machine. A sixth scan row is an estimate, not a test. Between
// scans fat falls by 20 to 40 lb and lean moves by 3 to 8, so some lean changes are past what
// a repeat test can see and some are not.

import type { PutBodyMetricInput } from '../store/types.js';

export const LONG_LOSS_HISTORY_DAYS = 600;

/** Days ago and the weight under the wobble on that day. */
const PATH: readonly [number, number][] = [
  [600, 330],
  [360, 300],
  [150, 285],
  [30, 272],
  [0, 272],
];

const WOBBLE = [0.9, -0.6, 1.4, -1.1, 0.2, 0.8, -1.5, 0.4, -0.3, 1.2, -0.8];

/** Days ago, lean mass in lb, the machine as written, and the odd note. */
const SCANS: readonly [number, number, string, string?][] = [
  [582, 197, 'Bod Pod, north clinic'],
  [420, 205, 'Bod Pod, south clinic'],
  [270, 208, 'Bod Pod, south clinic'],
  [200, 204, 'Bod Pod, south clinic', 'estimated from a home scale'],
  [150, 216, 'Bod Pod, south clinic'],
  [45, 213, 'Bod Pod, south clinic'],
];

const NO_WAIST = { from: 320, to: 278 } as const;

function pathLbs(daysAgo: number): number {
  const after = PATH.findIndex(([day]) => day <= daysAgo);
  if (after <= 0) return PATH[0][1];
  const [d0, w0] = PATH[after - 1];
  const [d1, w1] = PATH[after];
  return w0 + ((d0 - daysAgo) / (d0 - d1)) * (w1 - w0);
}

export function longLossLbs(daysAgo: number): number {
  return Math.round((pathLbs(daysAgo) + WOBBLE[daysAgo % WOBBLE.length]) * 10) / 10;
}

/** Most days: one in six has no weigh-in. */
export function longLossDays(): number[] {
  const days: number[] = [];
  for (let daysAgo = LONG_LOSS_HISTORY_DAYS; daysAgo >= 0; daysAgo--) {
    if (daysAgo % 6 !== 4) days.push(daysAgo);
  }
  return days;
}

/** About an inch for every 8 lb, with tape wobble on top. */
function waistOn(daysAgo: number, lbs: number): number | undefined {
  if (daysAgo % 7 !== 0 || daysAgo > 560) return undefined;
  if (daysAgo > NO_WAIST.to && daysAgo < NO_WAIST.from) return undefined;
  const tape = WOBBLE[(daysAgo / 7) % WOBBLE.length] * 0.4;
  return Math.round((52 - (330 - lbs) / 8 + tape) * 10) / 10;
}

function scanOn(daysAgo: number, lbs: number) {
  const found = SCANS.find(([day]) => day === daysAgo);
  if (found === undefined) return {};
  const [, leanLbs, measurementProtocol, note] = found;
  return {
    bodyFatPct: Math.round(((lbs - leanLbs) / lbs) * 1000) / 10,
    bodyFatSource: 'bodpod' as const,
    measurementProtocol,
    ...(note === undefined ? {} : { note }),
  };
}

export function longLossRow(daysAgo: number): Omit<PutBodyMetricInput, 'userId' | 'measuredAt'> {
  const bodyweightLbs = longLossLbs(daysAgo);
  const waistIn = waistOn(daysAgo, bodyweightLbs);
  return {
    bodyweightLbs,
    ...(waistIn === undefined ? {} : { waistIn }),
    ...scanOn(daysAgo, bodyweightLbs),
  };
}
