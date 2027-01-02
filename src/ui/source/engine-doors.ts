// What a screen in an app asks the engine for, with no web server in between (VW-1298). Each door
// does what the route of the same name does in `src/dashboard/server.ts`, through the same code.

import { captureTools, type CapturedTools } from '../../actions/capture-handlers.js';
import { executeAction, type ActionOutcome, type ActionRequest } from '../../actions/execute.js';
import type { CommandSource, Submission } from '../../control/run-command.js';
import {
  activeSessionContext,
  type DashboardServerState,
} from '../../dashboard/dashboard-state.js';
import { openLiveFeed } from '../../dashboard/live-feed.js';
import { fetchMusclePlan } from '../../dashboard/muscle-plan-api.js';
import { recordRelease } from '../../dashboard/release-record.js';
import { executeRestTap } from '../../dashboard/rest-routes.js';
import { fetchSessionPlan } from '../../dashboard/session-plan-api.js';
import { fetchSessionSummary } from '../../dashboard/session-summary-api.js';
import { buildSnapshotWithRev, runningRest } from '../../dashboard/snapshot-builder.js';
import type { ActionResponse } from '../../dashboard/spa/api-client.js';
import { ActionRefusedError, IndeterminateWriteError } from '../../dashboard/spa/write-errors.js';
import { randomUUID } from '../../host/ids.js';
import type { ServerState } from '../../state/server-state.js';
import { registerSessionTools } from '../../tools/session-tools.js';
import { registerSetTools } from '../../tools/set-tools.js';
import type { EngineDoors } from './engine-source.js';
import type { ControlCommand, RestCommand } from './screen-source.js';
import type { CommandReply } from './send-once.js';

/** Every tap in the app is the lifter's own. */
const SOURCE = { surface: 'phone' } as const satisfies CommandSource;
const SUMMARY_PATH = '/api/session-summary/';
/** The only tools a shared screen saves an answer with: the effort of a set and the check-in. */
const ANSWER_TOOLS = [registerSessionTools, registerSetTools];

export interface EngineDoorsOptions {
  /** One try to connect, for a tap. An app counts its own tries. */
  connect(
    onlySide?: 'left' | 'right',
  ): Promise<{ outcome: string; error?: string; result?: unknown }>;
}

export function openEngineDoors(state: ServerState, options: EngineDoorsOptions): EngineDoors {
  const tools = captureTools(state, ANSWER_TOOLS);
  const connects = new Map<string, CommandReply>();

  const connect = async ({ actionId, fields }: ControlCommand): Promise<CommandReply> => {
    connects.set(actionId, { outcome: 'running' });
    const reply = replyOf(await options.connect(fields.onlySide as 'left' | 'right' | undefined));
    connects.set(actionId, reply);
    return reply;
  };
  return {
    run: (command) => (command.name === 'connect' ? connect(command) : submit(state, command)),
    ask: async (actionId) =>
      connects.get(actionId) ?? replyOf(state.control!.commands.lookup(actionId, {})),
    rest: async (command) => replyOfAction(await tapRest(state, command)),
    release: () => release(state),
    read: (path) => read(state, path),
    act: async <T>(name: string, input: unknown, meta?: { actionId?: string }) =>
      answerOf<T>(await save(state, tools, name, input, meta)),
    feed: (tell) => openLiveFeed(state, tell),
  };
}

async function submit(state: ServerState, command: ControlCommand): Promise<CommandReply> {
  const { commands } = state.control!;
  const { name, fields, actionId } = command;
  const known = commands.commandAt(`/api/control/${name}`);
  if (known === null) return { outcome: 'refused', error: 'not_found' };
  return replyOfSubmission(await commands.submit(known, { ...fields, actionId }, SOURCE));
}

function replyOfSubmission(submission: Submission): CommandReply {
  switch (submission.kind) {
    case 'invalid':
      return { outcome: 'refused', error: 'invalid_input' };
    case 'id_reused':
      return { outcome: 'refused', error: 'action_id_reused' };
    case 'report':
      return replyOf(submission.report);
  }
}

/** Anything that is not one of the answers a screen knows stays `unknown`. */
function replyOf(report: { outcome: string; error?: string; result?: unknown }): CommandReply {
  const { outcome, error = outcome, result } = report;
  switch (outcome) {
    case 'ok':
      return { outcome, result };
    case 'refused':
    case 'failed':
      return { outcome, error, ...(result === undefined ? {} : { result }) };
    case 'running':
      return { outcome };
    default:
      return { outcome: 'unknown' };
  }
}

function request(state: ServerState, name: string, actionId: string): Omit<ActionRequest, 'input'> {
  const { sessionId } = activeSessionContext(state);
  return { name, actionId, actor: 'user', ...SOURCE, sessionId };
}

function tapRest(state: ServerState, command: RestCommand): Promise<ActionOutcome> {
  const { name, fields, actionId } = command;
  const input = { restId: fields.restId, skipped: fields.skipped };
  const action = name === 'extend' ? 'rest.extend' : 'rest.skip';
  return executeRestTap(action, { ...request(state, action, actionId), input }, input, {
    store: state.store,
    adjustment: state.restAdjustment,
    currentRest: () => runningRest(state),
    cancelRestTicks: () => {
      for (const slotId of state.slots.keys()) state.restTimers.cancel(slotId, 'skipped');
    },
    liveSignals: state.liveSignals,
  });
}

function replyOfAction({ body }: ActionOutcome): CommandReply {
  if (body.ok) return { outcome: 'ok', result: body.result };
  return { outcome: 'refused', error: body.error ?? 'refused' };
}

/** The answer does not wait for the record, and a record that fails changes nothing in it. */
async function release(state: ServerState): Promise<unknown> {
  const report = await state.control!.releaseLoad();
  const { sessionId } = activeSessionContext(state);
  void recordRelease(state.store, randomUUID(), { ...SOURCE, sessionId }, report);
  return report;
}

async function save(
  state: ServerState,
  tools: CapturedTools,
  name: string,
  input: unknown,
  { actionId = randomUUID(), ...flow }: { actionId?: string } = {},
): Promise<ActionOutcome> {
  const deps = { store: state.store, tools, now: () => new Date() };
  return executeAction({ ...request(state, name, actionId), ...flow, input }, deps);
}

/** As `postAction` answers, so a shared screen cannot tell the two apart. */
function answerOf<T>({ status, body }: ActionOutcome): ActionResponse<T> {
  if (body.ok) return body as ActionResponse<T>;
  const { error: code = `http_${status}`, message, result, actionId = '' } = body;
  if (code === 'indeterminate') throw new IndeterminateWriteError(message ?? code, actionId);
  throw new ActionRefusedError({ code, message, result, status, actionId });
}

async function read(state: ServerState, path: string): Promise<unknown> {
  const dashboard: DashboardServerState = state;
  switch (path) {
    case '/api/snapshot':
      return buildSnapshotWithRev(dashboard);
    case '/api/todays-workout':
      return { workout: await state.control!.todaysWorkout() };
    case '/api/session-plan':
      return { plan: await fetchSessionPlan(dashboard) };
    case '/api/muscle-plan':
      return (await fetchMusclePlan(dashboard)) ?? null;
  }
  if (path.startsWith(SUMMARY_PATH)) {
    const sessionId = decodeURIComponent(path.slice(SUMMARY_PATH.length));
    return (await fetchSessionSummary(dashboard, sessionId)) ?? null;
  }
  throw new Error(`The app has nothing at ${path}`);
}
