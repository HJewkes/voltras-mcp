// The tool handlers a control command may run (VW-1143), with no lease guard on them.
//
// Only code that runs on a loan may hold these. They are kept apart from the action layer's
// captured tools, and no route takes a tool name to reach one.

import { captureTools } from '../actions/capture-handlers.js';
import { runHandler } from '../actions/execute.js';
import type { ServerState } from '../state/server-state.js';
import { registerDeviceTools } from '../tools/device-tools.js';
import { registerPlanTools } from '../tools/plan-tools.js';
import { registerSessionTools } from '../tools/session-tools.js';
import type { CommandResult } from './run-command.js';

/** `set.start` and every guided load are absent, because they switch a motor on. */
export const CONTROL_TOOLS = [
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

/** Capture once, at startup. A tool error comes back as `failed` with the tool's own code. */
export function captureDeviceHandlers(state: ServerState): ControlHandlers {
  const tools = captureTools(state, [registerDeviceTools, registerSessionTools, registerPlanTools]);
  const handlers = CONTROL_TOOLS.map((name) => {
    const tool = tools.get(name);
    if (tool === undefined) throw new Error(`${name} was not captured`);
    return [name, async (args: unknown) => toResult(await runHandler(tool.handler, args))];
  });
  return Object.freeze(Object.fromEntries(handlers) as ControlHandlers);
}

function toResult({ ok, code, result }: Awaited<ReturnType<typeof runHandler>>): CommandResult {
  if (ok) return { outcome: 'ok', result };
  const { message } = (result ?? {}) as { message?: unknown };
  return {
    outcome: 'failed',
    error: code ?? 'TOOL_ERROR',
    message: typeof message === 'string' ? message : 'the tool reported an error',
    result,
  };
}
