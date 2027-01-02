// How `voltras-mcp serve` stops (VW-1281).
//
// It never sends an unload. A bar that drops because a program ended is worse than one that
// stays loaded, and the unit's own controls work without a server. So a stop is refused while a
// unit may be loaded, and an ending that cannot be refused saves what it can and says so.
//
// Nothing here may disconnect a unit either: the SDK stops the motor on its way out.

import type { IncomingMessage, ServerResponse } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';

import {
  readJsonBody,
  sendJson,
  sendRejection,
  writeGuardHeaders,
  type LoopbackRoutes,
} from './dashboard/server.js';
import { checkWriteAccess, type RequestAccess } from './dashboard/write-guard.js';
import { log } from './logger.js';
import { recordLoads, unitsThatMayBeLoaded, type HeldUnit } from './state/load-record.js';
import type { ServerState } from './state/server-state.js';
import { saveHeldSetsAtStop } from './state/unsaved-sets.js';
import { finalizeSet } from './tools/set-tools.js';

export const STOP_PATH = '/api/serve/stop';

/** For the screens to receive the last snapshot before their connection closes. */
const ANNOUNCE_MS = 500;

const StopBody = z.strictObject({ leaveWeightOn: z.boolean().optional() });

/** `POST /api/serve/stop`. A refusal has `error` instead of `ok`. */
export type StopReply =
  | { ok: true; mayBeLoaded: boolean }
  | { error: 'may_be_loaded'; message: string; sides: HeldUnit['side'][] };

/** Only this Mac may stop the server: the listener for paired devices is never given this route. */
export function stopRoutes(state: ServerState, stop: () => void): LoopbackRoutes {
  return (req, res, { pathname }, access) =>
    pathname === STOP_PATH ? answerStop(req, res, access, state, stop) : null;
}

async function answerStop(
  req: IncomingMessage,
  res: ServerResponse,
  access: RequestAccess,
  state: ServerState,
  stop: () => void,
): Promise<void> {
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'method_not_allowed' });
  const rejection = checkWriteAccess(writeGuardHeaders(req), access);
  if (rejection !== null) return sendRejection(res, rejection);
  const body = StopBody.safeParse(await readJsonBody(req).catch(() => null));
  if (!body.success) {
    const message = 'the body takes only `leaveWeightOn`, true or false';
    return sendJson(res, 400, { error: 'invalid_input', message });
  }
  // No wait from here to the stop, so no load can come on in between.
  const reply = judgeStop(unitsThatMayBeLoaded(state), body.data.leaveWeightOn === true);
  sendJson(res, 'ok' in reply ? 200 : 409, reply);
  if ('ok' in reply) stop();
}

function judgeStop(held: HeldUnit[], leaveWeightOn: boolean): StopReply {
  const mayBeLoaded = held.length > 0;
  if (!mayBeLoaded || leaveWeightOn) return { ok: true, mayBeLoaded };
  const sides = held.map(({ side }) => side);
  return { error: 'may_be_loaded', message: refusalWords(held), sides };
}

function refusalWords(held: HeldUnit[]): string {
  const may = `${unitNames(held)} may be loaded, so Voltras did not stop.`;
  const isAnyAway = held.some(({ isConnected }) => !isConnected);
  const next = isAnyAway
    ? 'Connect it, so that it can report. If it is loaded, unload it with its own controls. '
    : 'Unload it with its own controls. ';
  return `${may} ${next}Then stop again.`;
}

function unitNames(held: HeldUnit[]): string {
  const sides = new Set(held.map(({ side }) => side));
  if (sides.has('left') && sides.has('right')) return 'The left unit and the right unit';
  const [side] = sides;
  return side == null || sides.size > 1 ? 'A unit' : `The ${side} unit`;
}

/** Everything `serve` does for the units before it ends. Never rejects, and sends them nothing. */
export async function leaveUnits(state: ServerState): Promise<void> {
  state.isStopping = true;
  // Decided here, because a screen keeps the last snapshot after the server has gone.
  state.mayLeaveLoadOn = unitsThatMayBeLoaded(state).length > 0;
  recordLoads(state, true);
  state.liveSignals?.emit({ type: 'stopping', data: {} });
  await Promise.all([
    delay(ANNOUNCE_MS),
    ...[...state.slots.keys()].map((id) => saveSet(state, id)),
  ]);
  await saveHeldSetsAtStop(state);
  recordLoads(state, true);
}

async function saveSet(state: ServerState, slotId: string): Promise<void> {
  try {
    await finalizeSet(state, slotId, { cause: 'tool', disengageMotor: false });
  } catch (err) {
    log.error(`the open set on slot ${slotId} could not be saved`, err);
  }
}
