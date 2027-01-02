// The top-load trend a lift's history carries. A plain straight line over the last six weeks: the
// real one needs the server's metrics, and the rules only read its verdict.

import { daysBetween } from '../../../analytics/re-entry.js';
import type { LiftHistory, LiftSession } from '../../types.js';

type Trend = LiftHistory['trend'];

const WINDOW_DAYS = 42;
const FEWEST_DAYS = 14;
/** A slope smaller than this share of the load each week is flat. */
const FLAT_SHARE_PER_WEEK = 0.005;

const TOO_LITTLE: Trend = { trend: 'too_little_history', slopeLbsPerWeek: null, windowDays: null };

interface Point {
  readonly week: number;
  readonly lbs: number;
}

export function trendOf(sessions: readonly LiftSession[]): Trend {
  const last = sessions.at(-1);
  if (last === undefined) return TOO_LITTLE;
  const recent = sessions.filter(({ on }) => daysBetween(on, last.on) <= WINDOW_DAYS);
  const windowDays = daysBetween(recent[0].on, last.on);
  const points = recent.flatMap(({ on, top }): Point[] =>
    top === null ? [] : [{ week: daysBetween(recent[0].on, on) / 7, lbs: top.lbs }],
  );
  if (windowDays < FEWEST_DAYS || points.length < 2) return TOO_LITTLE;
  const slope = slopeOf(points);
  const flatBelow = mean(points.map(({ lbs }) => lbs)) * FLAT_SHARE_PER_WEEK;
  const trend = slope <= -flatBelow ? 'declining' : slope < flatBelow ? 'flat' : 'progressing';
  return { trend, slopeLbsPerWeek: Math.round(slope * 10) / 10, windowDays };
}

const mean = (values: readonly number[]): number =>
  values.reduce((sum, value) => sum + value, 0) / values.length;

/** Least squares. */
function slopeOf(points: readonly Point[]): number {
  const week = mean(points.map((point) => point.week));
  const lbs = mean(points.map((point) => point.lbs));
  const along = points.reduce((sum, point) => sum + (point.week - week) ** 2, 0);
  const both = points.reduce((sum, p) => sum + (p.week - week) * (p.lbs - lbs), 0);
  return along === 0 ? 0 : both / along;
}
