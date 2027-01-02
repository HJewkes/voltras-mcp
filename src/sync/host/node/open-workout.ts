// Whether a workout is being recorded, on this server or on another one with the same store
// (VW-1304).

import { IDLE_SESSION_CLOSE_HOURS } from '../../../state/idle-session-close.js';
import { type ServerState } from '../../../state/server-state.js';
import { type SqlDriver } from '../../../store/driver.js';

const HOUR_MS = 3_600_000;

// A row without an end that has been quiet for as long as the idle rule waits was left by a crash.
// The next start ends it, and sync must not wait for that.
const RECENTLY_ACTIVE_SQL = `
  SELECT 1 FROM sessions AS s
   WHERE s.ended_at IS NULL
     AND (s.started_at > :since
       OR EXISTS (SELECT 1 FROM sets
                   WHERE session_id = s.id AND (started_at > :since OR ended_at > :since))
       OR EXISTS (SELECT 1 FROM idle_reps WHERE session_id = s.id AND observed_at > :since))
   LIMIT 1`.replaceAll(':since', '?');

/** A session this server holds counts as open however long it has been quiet. */
export function isWorkoutOpen(
  { slots }: Pick<ServerState, 'slots'>,
  db: SqlDriver,
  now: Date,
): boolean {
  for (const { live } of slots.values()) {
    if (live.session !== undefined || live.set !== undefined) return true;
  }
  const since = new Date(now.getTime() - IDLE_SESSION_CLOSE_HOURS * HOUR_MS).toISOString();
  return db.prepare(RECENTLY_ACTIVE_SQL).get(since, since, since, since) !== undefined;
}
