// Closes sessions nobody ended (VW-856). A session that was never ended is
// invisible to every reader that wants an ended one, so a forgotten session
// leaks out of the day it belongs to.
//
// Two triggers share one rule. At boot, a fresh process holds no connected
// device, no open set and no live session, so nothing the store shows open can
// be live. In a long-lived process, the first rep or session start after a long
// pause ends the stale in-memory session at its last rep before the new
// activity attaches. Neither runs while a set is open.

import { sha256Hex } from '../host/hash.js';
import { randomUUID } from '../host/ids.js';

import { getSlot, type ServerState } from './server-state.js';
import type { SessionCloser, SessionStore, StoredSession } from '../store/types.js';
import { log } from '../logger.js';

/**
 * Hours without a rep before an unended session counts as abandoned. Six hours
 * outlasts a long session with a meal in the middle, yet closes the same day's
 * forgotten session before the next morning.
 */
export const IDLE_SESSION_CLOSE_HOURS = 6;

export const IDLE_SESSION_CLOSER = 'rule:idle' satisfies SessionCloser;

/** Stored on the rule's audit row in place of a hash of an input it never had. */
const IDLE_CLOSE_INPUT_HASH = sha256Hex('rule:idle');

const HOUR_MS = 3_600_000;

export function isIdle(lastRepAt: string, now: Date): boolean {
  return Date.parse(lastRepAt) <= now.getTime() - IDLE_SESSION_CLOSE_HOURS * HOUR_MS;
}

/**
 * The close's row in the activity trail, as the scheduler's (`tick`, shown as `rule`). The trail
 * has no surface for a rule, and this one runs inside the MCP server, so it says `mcp`. A failure
 * is logged: the session is already closed, and `closed_by` still says by whom.
 */
async function recordIdleClose(store: SessionStore, sessionId: string): Promise<void> {
  const actionId = randomUUID();
  try {
    await store.claimUiAction({
      actionId,
      actionName: 'session.end',
      actor: 'tick',
      surface: 'mcp',
      reason: IDLE_SESSION_CLOSER,
      sessionId,
      inputHash: IDLE_CLOSE_INPUT_HASH,
      createdAt: new Date().toISOString(),
    });
    await store.completeUiAction({
      actionId,
      resultStatus: 'ok',
      result: null,
      completedAt: new Date().toISOString(),
    });
  } catch (err) {
    log.warn('idle-session close: recording the close in the activity trail failed', err);
  }
}

async function endAtLastRep(
  store: SessionStore,
  session: StoredSession,
  lastRepAt: string,
): Promise<void> {
  await store.putSession({ ...session, endedAt: lastRepAt, closedBy: IDLE_SESSION_CLOSER });
  await recordIdleClose(store, session.id);
}

/**
 * End every open session, whoever the lifter, whose last rep is at least
 * {@link IDLE_SESSION_CLOSE_HOURS} old, stamping `endedAt` with that last rep
 * (not `now`) so a session that ran past midnight stays on its own day. The
 * closer goes in `closedBy` through `putSession`, the same path `session.end`
 * uses, and the close is recorded in the activity trail. A session with no rep
 * ends at its start. Returns the ids it closed.
 */
export async function closeIdleSessions(store: SessionStore, now: Date): Promise<string[]> {
  const closed: string[] = [];
  for (const session of await store.listOpenSessions()) {
    const lastRepAt = (await store.getLastRepAt(session.id)) ?? session.startedAt;
    if (!isIdle(lastRepAt, now)) continue;
    await endAtLastRep(store, session, lastRepAt);
    closed.push(session.id);
  }
  return closed;
}

/** Boot hook: a failure leaves the sessions open rather than failing the boot. */
export async function closeIdleSessionsAtBoot(store: SessionStore): Promise<void> {
  try {
    const closed = await closeIdleSessions(store, new Date());
    if (closed.length > 0) log.info(`closed ${String(closed.length)} idle session(s) by rule`);
  } catch (err) {
    log.warn('bootstrapState: closing idle sessions failed', err);
  }
}

/** Note a rep the idle pipeline saw, so a stale live session can be told from a busy one. */
export function noteLiveRep(state: ServerState, slotId: string, at: Date): void {
  state.lastIdleRepAtMs?.set(slotId, at.getTime());
}

/** The newest of the session's start, its last idle rep and its last set end on the slot. */
function liveLastRepAt(state: ServerState, slotId: string, startedAt: string): string {
  const startMs = Date.parse(startedAt);
  const candidates = [
    startMs,
    state.lastIdleRepAtMs?.get(slotId) ?? 0,
    (state.lastSetEndedAtMs as Map<string, number> | undefined)?.get(slotId) ?? 0,
  ].filter((ms) => ms >= startMs);
  return new Date(Math.max(...candidates)).toISOString();
}

/**
 * If the slot's live session has had no rep for the idle window and no set is
 * open, drop it from memory NOW (so the caller sees no session) and return the
 * promise that persists its end at the last rep. It never rejects: `false` means
 * the end was not stored, and the next boot closes the session (VW-1173).
 * `undefined` means the session is live, or there is none, and nothing was touched.
 */
export function endStaleLiveSession(
  state: ServerState,
  slotId: string,
  now: Date,
): Promise<boolean> | undefined {
  const stale = readStaleLiveSession(state, slotId, now);
  if (stale === undefined) return undefined;
  getSlot(state, slotId).live.endSession();
  return persistEnd(state.store, stale.sessionId, stale.lastRepAt);
}

/** The session {@link endStaleLiveSession} would end now, or `undefined`. Changes nothing. */
export function readStaleLiveSession(
  state: ServerState,
  slotId: string,
  now: Date,
): { sessionId: string; lastRepAt: string } | undefined {
  const { session, set } = getSlot(state, slotId).live;
  if (session === undefined || set !== undefined) return undefined;
  const lastRepAt = liveLastRepAt(state, slotId, session.startedAt);
  return isIdle(lastRepAt, now) ? { sessionId: session.sessionId, lastRepAt } : undefined;
}

async function persistEnd(
  store: SessionStore,
  sessionId: string,
  lastRepAt: string,
): Promise<boolean> {
  try {
    const stored = await store.getSession(sessionId);
    if (stored !== undefined && stored.endedAt === undefined) {
      await endAtLastRep(store, stored, lastRepAt);
    }
    return true;
  } catch (err) {
    log.warn('idle-session close: persisting the end failed', err);
    return false;
  }
}
