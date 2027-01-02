// The tools a command uses, run as the coach runs them: on the server's own state and with no loan
// (VW-1301). A command's own handlers refuse that, so a test that sets a scene needs these.

import { captureTools } from '../../../actions/capture-handlers.js';
import { runHandler } from '../../../actions/execute.js';
import type { ServerState } from '../../../state/server-state.js';
import { registerDeviceTools } from '../../../tools/device-tools.js';
import { registerPlanTools } from '../../../tools/plan-tools.js';
import { registerSessionTools } from '../../../tools/session-tools.js';
import {
  CONTROL_TOOLS,
  type ControlHandlers,
  type ControlTool,
} from '../../capture-device-handlers.js';
import type { CommandResult } from '../../run-command.js';

export function coachTools(state: ServerState): ControlHandlers {
  const tools = captureTools(state, [registerDeviceTools, registerSessionTools, registerPlanTools]);
  const run = async (name: ControlTool, args: unknown): Promise<CommandResult> => {
    const { ok, code, result } = await runHandler(tools.get(name)!.handler, args);
    if (ok) return { outcome: 'ok', result };
    return { outcome: 'failed', error: code ?? 'TOOL_ERROR', message: 'the tool failed', result };
  };
  const named = CONTROL_TOOLS.map((name) => [name, (args: unknown) => run(name, args)]);
  return Object.fromEntries(named) as ControlHandlers;
}
