// The tool handlers a control command may run (VW-1143), with no lease guard on them.
//
// Only code that runs as a control command may hold these. They are kept apart from the action layer's
// captured tools, and no route takes a tool name to reach one.

import { captureTools } from '../actions/capture-handlers.js';
import { runHandler, type HandlerOutcome } from '../actions/execute.js';
import { fence } from '../state/lease-fence.js';
import type { ServerState } from '../state/server-state.js';
import { registerDeviceTools } from '../tools/device-tools.js';
import { registerPlanTools } from '../tools/plan-tools.js';
import { registerSessionTools } from '../tools/session-tools.js';
import { judgeCascade } from './cascade-outcome.js';
import type { CommandResult } from './run-command.js';
import type { WorkoutDeps } from './workout-sessions.js';

/** `set.start` and every guided load are absent, because they switch a motor on. */
export const CONTROL_TOOLS = [
  'device.scan',
  'device.connect',
  'bilateral.cascade',
  'session.start',
  'session.end',
  'session.set_exercise',
  'plan.attach_to_session',
  'plan.complete_workout',
] as const;

export type ControlTool = (typeof CONTROL_TOOLS)[number];
export type ControlHandlers = Readonly<
  Record<ControlTool, (args: unknown) => Promise<CommandResult>>
>;

/** What runs with no loan: connecting the units (VW-1280). */
const WITHOUT_LOAN: readonly ControlTool[] = ['device.scan', 'device.connect'];

/** The units for one command. Only the runner calls this, with the state of that command's loan. */
export function bindUnits(state: ServerState): WorkoutDeps {
  return { state, handlers: captureDeviceHandlers(state) };
}

/**
 * Captured again for each command, so that everything below a handler reads that command's loan.
 * From any other state every handler refuses, except the two that connect.
 *
 * A tool error comes back as `failed` with the tool's own code, and so does an answer whose own
 * `ok` is false. A cascade is also held to what each unit reported.
 */
export function captureDeviceHandlers(state: ServerState): ControlHandlers {
  const tools = captureTools(state, [registerDeviceTools, registerSessionTools, registerPlanTools]);
  const handlers = CONTROL_TOOLS.map((name) => {
    const tool = tools.get(name);
    if (tool === undefined) throw new Error(`${name} was not captured`);
    const mayRun = WITHOUT_LOAN.includes(name) || state.lease.isOnLoan();
    const run = async (args: unknown): Promise<HandlerOutcome> => {
      if (!mayRun) return NO_LOAN;
      return state.lease.isTransferring() ? LEASE_LOST : runHandler(tool.handler, args);
    };
    const isCascade = name === 'bilateral.cascade';
    return [
      name,
      isCascade ? confirmed(state, run) : async (args: unknown) => toResult(await run(args)),
    ];
  });
  return Object.freeze(Object.fromEntries(handlers) as ControlHandlers);
}

/** A handler somebody kept from outside the command, which could not tell that the loan is over. */
const NO_LOAN: HandlerOutcome = {
  ok: false,
  code: 'NO_LOAN',
  result: {
    message: 'Nothing was changed: this did not come from the command that has the units.',
  },
};

/** A command whose loan is over starts nothing more, not even in the store. */
const LEASE_LOST: HandlerOutcome = {
  ok: false,
  code: 'LEASE_LOST',
  result: { message: 'This command no longer has the units, so nothing more was changed.' },
};

/**
 * The cascade's own lease checks end at its last write. A handover while it waits for the
 * reports also releases the load, so what it read back no longer holds.
 */
function confirmed(state: ServerState, run: (args: unknown) => Promise<HandlerOutcome>) {
  return async (args: unknown): Promise<CommandResult> => {
    const held = fence(state, 'bilateral.cascade');
    const answer = await run(args);
    if (!answer.ok) return toResult(answer);
    const { result } = answer;
    if (held.intact()) return judgeCascade(result);
    const message = 'Another client took the units while they were reporting their settings.';
    return { outcome: 'failed', error: 'LEASE_LOST', message, result };
  };
}

function toResult({ ok, code, result }: HandlerOutcome): CommandResult {
  const { message, ok: ownOk } = (result ?? {}) as { message?: unknown; ok?: unknown };
  if (ok && ownOk !== false) return { outcome: 'ok', result };
  return {
    outcome: 'failed',
    error: code ?? 'TOOL_ERROR',
    message: typeof message === 'string' ? message : 'the tool reported an error',
    result,
  };
}
