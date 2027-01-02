// `POST /api/rest/extend` and `POST /api/rest/skip` (VW-1128): run one tap on the
// running rest as an audited write. Neither is an MCP tool. No timer tool and no
// device call is reachable from here.

import {
  executeAudited,
  hashInput,
  type ActionOutcome,
  type ActionRequest,
  type ActionStore,
  type HandlerOutcome,
} from '../actions/execute.js';
import type { LiveSignalHub } from '../state/live-signal.js';
import {
  addedSeconds,
  isSkipped,
  type CurrentRest,
  type RestAdjustment,
  type RestRefusal,
} from '../state/rest-adjustment.js';

/** Audit names, and the names the paired-device policy lists. */
export const REST_ACTION_NAMES = ['rest.extend', 'rest.skip'] as const;
export type RestActionName = (typeof REST_ACTION_NAMES)[number];

export function isRestAction(name: string): name is RestActionName {
  return (REST_ACTION_NAMES as readonly string[]).includes(name);
}

/** What a rest tap's body says about the ring the client was showing. */
export interface RestTapInput {
  restId: string;
  skipped: boolean;
}

export interface RestTapDeps {
  store: ActionStore;
  adjustment: RestAdjustment;
  /** The rest running now. Undefined with a set open, no session, or no finished set. */
  currentRest: () => CurrentRest | undefined;
  /** Stop the opt-in `rest_status` ticks. */
  cancelRestTicks: () => void;
  liveSignals?: LiveSignalHub | undefined;
}

const REFUSAL_MESSAGES: Record<RestRefusal, string> = {
  rest_over: 'that rest is no longer running; read the snapshot again',
  rest_changed: 'the rest was skipped on another screen; read the snapshot again',
  rest_limit: 'no more time can be added to this rest',
};

export function matchRestRoute(pathname: string): RestActionName | null {
  if (pathname === '/api/rest/extend') return 'rest.extend';
  if (pathname === '/api/rest/skip') return 'rest.skip';
  return null;
}

export function readRestTapInput(body: Record<string, unknown>): RestTapInput | { error: string } {
  const { restId, skipped = false } = body;
  if (typeof restId !== 'string' || restId === '') {
    return { error: 'restId is required, and must be the restId the snapshot shows' };
  }
  if (typeof skipped !== 'boolean') {
    return { error: 'skipped must be true or false, as the snapshot shows it' };
  }
  return { restId, skipped };
}

/** Run one tap. The change is undone if its transaction fails, and announced only once it holds. */
export async function executeRestTap(
  name: RestActionName,
  request: ActionRequest,
  input: RestTapInput,
  deps: RestTapDeps,
): Promise<ActionOutcome> {
  let applied = false;
  const run = async (): Promise<HandlerOutcome> => {
    const outcome = applyTap(name, request.actionId, input, deps);
    applied = outcome.ok;
    return outcome;
  };
  let outcome: ActionOutcome;
  try {
    outcome = await executeAudited(
      { ...request, actionName: name, inputHash: hashInput({ route: name, ...input }), run },
      { store: deps.store, tools: new Map(), now: () => new Date() },
    );
  } catch (err) {
    if (applied) deps.adjustment.remove(request.actionId);
    throw err;
  }
  if (applied) announce(name, input.restId, deps);
  return withRefusalStatus(outcome);
}

function applyTap(
  name: RestActionName,
  actionId: string,
  input: RestTapInput,
  { adjustment, currentRest }: RestTapDeps,
): HandlerOutcome {
  const current = currentRest();
  const kind = name === 'rest.extend' ? 'extend' : 'skip';
  const refusal = adjustment.apply(
    { kind, actionId, restId: input.restId, sawSkip: input.skipped },
    current,
  );
  if (refusal !== null) {
    const result = { error: refusal, message: REFUSAL_MESSAGES[refusal] };
    return { ok: false, code: refusal, result, errorStatus: 409 };
  }
  const { restId, taps } = adjustment.read(current);
  return {
    ok: true,
    result: { restId, addedSeconds: addedSeconds(taps), skipped: isSkipped(taps) },
  };
}

function announce(name: RestActionName, restId: string, deps: RestTapDeps): void {
  if (name === 'rest.skip') deps.cancelRestTicks();
  deps.liveSignals?.emit({
    type: 'rest',
    data: { restId, change: name === 'rest.skip' ? 'skipped' : 'extended' },
  });
}

/** A replayed refusal comes back from the audit layer as a plain 400; it is still a conflict. */
function withRefusalStatus(outcome: ActionOutcome): ActionOutcome {
  const { error } = outcome.body;
  return error !== undefined && error in REFUSAL_MESSAGES ? { ...outcome, status: 409 } : outcome;
}
