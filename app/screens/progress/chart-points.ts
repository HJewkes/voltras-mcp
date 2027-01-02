// What the two charts draw. An easy week is left out, and a stretch with nothing in it breaks the
// line, so a chart never draws training that was not done.

import { addDays, mondayOf } from '../../../src/ui/planner/dates';
import type { LiftDay, LoadReading, ReadLbs } from '../../../src/ui/planner/types';

export interface ChartPoint {
  readonly on: string;
  /** `null`: a gap. */
  readonly lbs: number | null;
}

export interface LiftLine {
  /** What every number on the line counts. `null`: there is no line. */
  readonly reads: LoadReading | null;
  readonly points: readonly ChartPoint[];
  /** Days left off because their load counts something else, or none was recorded. */
  readonly leftOut: number;
}

/** A lift day with the estimate the chart draws. */
export type EstimatedDay = LiftDay & { readonly bestSingle: ReadLbs | null };

/** `days` come oldest first. `from` is the first day shown; `null` shows them all. */
export function liftLine(days: readonly EstimatedDay[], from: string | null): LiftLine {
  const shown = days.filter(({ on }) => from === null || on >= from);
  const hard = shown.filter(({ isEasy }) => !isEasy);
  const reads = hard.findLast(({ bestSingle }) => bestSingle !== null)?.bestSingle?.reads ?? null;
  const drawn = hard.flatMap(({ on, bestSingle }) =>
    bestSingle !== null && bestSingle.reads === reads ? [{ on, lbs: bestSingle.lbs }] : [],
  );
  const trained = new Set(shown.map(({ on }) => mondayOf(on)));
  return { reads, points: withGaps(drawn, trained), leftOut: hard.length - drawn.length };
}

/** Puts a gap between two points when a whole week between them has no training in it. */
function withGaps(
  points: readonly { on: string; lbs: number }[],
  trained: ReadonlySet<string>,
): ChartPoint[] {
  return points.flatMap((point, i) => {
    const previous = points[i - 1];
    const empty = previous === undefined ? null : emptyWeek(previous.on, point.on, trained);
    return empty === null ? [point] : [{ on: empty, lbs: null }, point];
  });
}

function emptyWeek(from: string, to: string, trained: ReadonlySet<string>): string | null {
  for (let week = addDays(mondayOf(from), 7); week < mondayOf(to); week = addDays(week, 7)) {
    if (!trained.has(week)) return week;
  }
  return null;
}
