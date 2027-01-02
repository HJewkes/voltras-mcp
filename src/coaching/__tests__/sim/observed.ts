// Plain reads of what was lifted, shared by the checks, the simulator and the fixed plan.

import { UNIT_LADDER } from '../../../analytics/bar-target.js';
import { classifyBreak, daysBetween } from '../../../analytics/re-entry.js';
import type { LiftHistory, LiftSession, LoadScale } from '../../types.js';
import { isFreeWeight, isSharedBar } from './lift-facts.js';

/** A lifted session with a load on record. */
export type LoadedSession = LiftSession & { readonly top: NonNullable<LiftSession['top']> };

const REFERENCE_DAYS = 21;

export function scaleFor(exerciseId: string): LoadScale {
  if (isSharedBar(exerciseId)) return 'bar_total';
  return isFreeWeight(exerciseId) ? 'free_weight' : 'each_unit';
}

/** How many units share the number. */
export const unitsIn = (scale: LoadScale): number => (scale === 'bar_total' ? 2 : 1);

export const lightestFor = (scale: LoadScale): number => UNIT_LADDER.minLbs * unitsIn(scale);

/** Down onto what can be set: whole pounds on a unit, so an even total on a shared bar. */
export function setDown(lbs: number, scale: LoadScale): number {
  const step = UNIT_LADDER.stepLbs * unitsIn(scale);
  return Math.max(lightestFor(scale), Math.floor(lbs / step) * step);
}

export function sessionsOf(lifts: readonly LiftHistory[], exerciseId: string): LoadedSession[] {
  const sessions = lifts.find((lift) => lift.exerciseId === exerciseId)?.sessions ?? [];
  return sessions.filter((session): session is LoadedSession => session.top !== null);
}

/**
 * Where the lifter is on a lift: the heaviest session in the three weeks up to the last one. An
 * easy week is light on purpose and the history does not mark it, so the last session alone would
 * read it as a loss. It never looks back over a break: the load from before one is not where the
 * lifter is now.
 */
export function referenceSession(sessions: readonly LoadedSession[]): LoadedSession | undefined {
  const last = sessions.at(-1);
  if (last === undefined) return undefined;
  const recent = sinceLastGap(sessions).filter(
    ({ on }) => daysBetween(on, last.on) <= REFERENCE_DAYS,
  );
  return recent.reduce((best, next) => (next.top.lbs >= best.top.lbs ? next : best));
}

function sinceLastGap(sessions: readonly LoadedSession[]): readonly LoadedSession[] {
  let from = 0;
  for (let at = 1; at < sessions.length; at += 1) {
    const gapDays = daysBetween(sessions[at - 1].on, sessions[at].on);
    if (classifyBreak(gapDays) !== 'none') from = at;
  }
  return sessions.slice(from);
}
