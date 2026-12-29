// How old a screen is, judged by the server alone (VW-1143).
//
// Every snapshot carries a `Freshness`. A screen sends it back untouched with a command, and
// the server compares it with a new one. The screen's own clock is never read.

import { z } from 'zod';

import type { ActiveSession, CompletedSetRecord } from '../state/live-state.js';

/** Older than this and the lifter is acting on something they can no longer see. */
export const MAX_SCREEN_AGE_MS = 10_000;

export const FreshnessSchema = z.strictObject({
  /** New on every server start. */
  bootId: z.string(),
  sessionId: z.string().nullable(),
  /** The exercise id, or its name when the session was started by name. */
  exercise: z.string().nullable(),
  /** The last set to close on any unit. */
  lastSetId: z.string().nullable(),
  /** This server's clock when the snapshot was read, in epoch ms. */
  serverTime: z.number(),
});

export type Freshness = z.infer<typeof FreshnessSchema>;

export type StaleReason =
  | 'server_restarted'
  | 'session_changed'
  | 'exercise_changed'
  | 'set_changed'
  | 'screen_too_old';

/** The part of a unit's live state a {@link Freshness} is read from. */
export interface FreshnessUnit {
  live: {
    snapshotSession(): ActiveSession | undefined;
    snapshotCompletedSets?(): CompletedSetRecord[];
  };
}

/** The first unit with a session names it, as in the snapshot. */
export function readFreshness(
  slots: Iterable<FreshnessUnit>,
  bootId: string,
  serverTime: number,
): Freshness {
  const units = [...slots];
  const session = units.map(({ live }) => live.snapshotSession()).find((open) => open);
  return {
    bootId,
    sessionId: session?.sessionId ?? null,
    exercise: session?.exerciseId ?? session?.exerciseName ?? null,
    lastSetId: lastSetId(units),
    serverTime,
  };
}

/** Why `shown` may not be acted on, or null while it still matches `current`. */
export function staleReason(shown: Freshness, current: Freshness): StaleReason | null {
  if (shown.bootId !== current.bootId) return 'server_restarted';
  if (shown.sessionId !== current.sessionId) return 'session_changed';
  if (shown.exercise !== current.exercise) return 'exercise_changed';
  if (shown.lastSetId !== current.lastSetId) return 'set_changed';
  const ageMs = current.serverTime - shown.serverTime;
  // A time in the future was not read here, or the clock went back. Neither proves an age.
  return ageMs >= 0 && ageMs <= MAX_SCREEN_AGE_MS ? null : 'screen_too_old';
}

function lastSetId(units: readonly FreshnessUnit[]): string | null {
  const closed = units
    .flatMap(({ live }) => live.snapshotCompletedSets?.() ?? [])
    .map(({ set }) => ({ id: set.setId, endedAt: set.endedAt ?? '' }));
  return closed.sort((a, b) => a.endedAt.localeCompare(b.endedAt)).at(-1)?.id ?? null;
}
