// What is recorded of a "Release load" tap (VW-848), on the dashboard and in the app.

import {
  executeAudited,
  hashInput,
  type ActionStore,
  type AuditedWrite,
} from '../actions/execute.js';
import type { ReleaseLoadReport } from '../control/release-load.js';
import { randomUUID } from '../host/ids.js';
import { log } from '../logger.js';

/** The audit name, and the name the paired-device policy lists. Not a tool. */
export const RELEASE_LOAD_ACTION = 'control.release_load';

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
