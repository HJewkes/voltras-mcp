// `POST /api/control/release-load` (VW-848): what the route reads, and what it records.
// The release itself is `control/release-load.ts`. The other control routes (VW-1143) are
// `control/run-command.ts`; only their paths and answers are here.

import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

import {
  executeAudited,
  hashInput,
  type ActionStore,
  type AuditedWrite,
} from '../actions/execute.js';
import { log } from '../logger.js';
import type { ReleaseLoadReport } from '../control/release-load.js';
import type { Submission } from '../control/run-command.js';

/** The audit name, and the name the paired-device policy lists. Not a tool. */
export const RELEASE_LOAD_ACTION = 'control.release_load';

/**
 * How long a release waits for a body that has not finished arriving. A complete one ends
 * the wait at once, so only a stalled client ever costs this much.
 */
export const RELEASE_BODY_WAIT_MS = 200;

const MAX_RELEASE_BODY_BYTES = 4 * 1024;
const MAX_ACTION_ID_LENGTH = 128;
const RELEASE_FIELDS: ReadonlySet<string> = new Set(['actionId']);

/** The command id in `GET /api/control/:id`, or null when the path is something else. */
export function matchCommandLookup(pathname: string): string | null {
  return /^\/api\/control\/([^/]+)$/.exec(pathname)?.[1] ?? null;
}

/** 200 for a command that ran, or may have. `outcome` says which, so read it and not the status. */
export function submissionReply(submission: Submission): { status: number; body: unknown } {
  switch (submission.kind) {
    case 'invalid':
      return { status: 400, body: { error: 'invalid_input', message: submission.message } };
    case 'id_reused': {
      const message = 'that action id was already used for a different request; use a new id';
      return { status: 409, body: { error: 'action_id_reused', message } };
    }
    case 'report': {
      const { report, replayed } = submission;
      return { status: report.outcome === 'refused' ? 409 : 200, body: { ...report, replayed } };
    }
  }
}

export function matchControlRoute(pathname: string): typeof RELEASE_LOAD_ACTION | null {
  return pathname === '/api/control/release-load' ? RELEASE_LOAD_ACTION : null;
}

export interface ReleaseRequest {
  /** The body was readable and named a field this route does not take. */
  hasUnknownField: boolean;
  actionId: string;
}

/**
 * An unknown field is the only thing in a body that can refuse a release. A body that is
 * late, broken, too large or cut off reads as an empty one.
 */
export async function readReleaseRequest(req: IncomingMessage): Promise<ReleaseRequest> {
  const body = parseObject(await readBodyWithin(req, RELEASE_BODY_WAIT_MS));
  const { actionId } = body;
  const usable =
    typeof actionId === 'string' &&
    actionId.trim() !== '' &&
    actionId.length <= MAX_ACTION_ID_LENGTH;
  return {
    hasUnknownField: Object.keys(body).some((field) => !RELEASE_FIELDS.has(field)),
    actionId: usable ? actionId : randomUUID(),
  };
}

/** Never rejects. It keeps draining a late body, so the connection stays usable. */
function readBodyWithin(req: IncomingMessage, waitMs: number): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const finish = (text: string): void => {
      clearTimeout(timer);
      resolve(text);
    };
    const giveUp = (): void => finish('');
    const timer = setTimeout(giveUp, waitMs);
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size <= MAX_RELEASE_BODY_BYTES) chunks.push(chunk);
      else giveUp();
    });
    req.on('end', () => finish(Buffer.concat(chunks).toString('utf8')));
    req.on('error', giveUp);
    req.on('close', giveUp);
  });
}

function parseObject(text: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(text);
    const isObject = typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed);
    return isObject ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Who tapped: from the pairing on the remote listener, never from the body. */
export type ReleaseSource = Pick<AuditedWrite, 'surface' | 'deviceId' | 'sessionId'>;

/**
 * Record a release that has already happened. Never throws, because nothing about the audit
 * may change what the lifter is told. A repeated id released again, so it gets a row of its own.
 * Returns whether the id was a repeat; false when that could not be read.
 */
export async function recordRelease(
  store: ActionStore,
  actionId: string,
  source: ReleaseSource,
  report: ReleaseLoadReport,
): Promise<boolean> {
  const record = (id: string) =>
    executeAudited(
      {
        ...source,
        actionName: RELEASE_LOAD_ACTION,
        actionId: id,
        actor: 'user',
        inputHash: hashInput({ route: RELEASE_LOAD_ACTION }),
        run: () =>
          Promise.resolve({
            ok: report.ok,
            result: report,
            ...(report.ok ? {} : { code: 'NOT_CONFIRMED' }),
          }),
      },
      { store, tools: new Map(), now: () => new Date() },
    );
  try {
    const first = await record(actionId);
    if (first.body.replayed !== false) await record(randomUUID());
    return first.body.replayed === true;
  } catch (err) {
    log.warn('dashboard: the load was released, but recording it failed', err);
    return false;
  }
}
