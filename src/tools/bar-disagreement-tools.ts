// `set.bar_disagreements` (VW-1102): the bar sets whose two units counted differently.
//
// A read over stored rows only. A unit that keeps reading high can point at that unit, so
// the result tallies which unit read higher. The wording is about the units, never the
// lifter.

import type { McpServer, RegisteredTool } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { z } from 'zod';

import { SetBarDisagreementsInput } from '../schemas/set.js';
import type { ServerState } from '../state/server-state.js';
import { listBarDisagreements } from './bar-count-read.js';
import { wrapHandler } from './helpers.js';

interface PlaceholderTools {
  get(name: string): RegisteredTool | undefined;
}

const DAY_MS = 86_400_000;
const DEFAULT_DAYS = 90;

const SET_BAR_DISAGREEMENTS_DESCRIPTION =
  'List the bar sets, over the last `days` (default 90), where the two units sharing one ' +
  'bar or handle counted differently or one sent no count. Each entry has when it started, ' +
  "the count kept, each unit's own count (`unit` is where the unit stood, never the " +
  "lifter's side), the note and any notes kept on the set. `higher_unit` counts how often " +
  'each unit read higher, so a unit that keeps reading high shows. An instrument note about ' +
  'the units, never about the lifter.';

export function registerBarDisagreementTools(
  _server: McpServer,
  state: ServerState,
  placeholders: PlaceholderTools,
): void {
  const tool = placeholders.get('set.bar_disagreements');
  if (tool === undefined) {
    throw new Error('tool placeholder not registered: set.bar_disagreements');
  }
  tool.update({
    paramsSchema: SetBarDisagreementsInput.shape,
    callback: wrapHandler(SetBarDisagreementsInput, (input) => barDisagreements(state, input)),
    description: SET_BAR_DISAGREEMENTS_DESCRIPTION,
  } as never);
}

/** The last `days` of bar sets whose units disagreed, with the higher-unit tally. */
export async function barDisagreements(
  state: Pick<ServerState, 'store'>,
  input: z.infer<typeof SetBarDisagreementsInput>,
  now: Date = new Date(),
): Promise<Record<string, unknown>> {
  const from = new Date(now.getTime() - (input.days ?? DEFAULT_DAYS) * DAY_MS).toISOString();
  const found = await listBarDisagreements(state.store, {
    from,
    ...(input.exerciseId !== undefined ? { exerciseId: input.exerciseId } : {}),
  });
  return { from, ...found };
}
