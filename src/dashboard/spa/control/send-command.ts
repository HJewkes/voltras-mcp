import type { CommandAnswer } from '../../../ui/source/screen-source.js';
import { newActionId } from '../api-client';
import { dashboardStore } from '../store';
import { webSource } from '../web-source';

export type { CommandAnswer } from '../../../ui/source/screen-source.js';
export { READ_TIMEOUT_MS, within } from '../../../ui/source/send-once.js';

/**
 * Send one command from the screen as it is now, once (VW-1143). Never rejects. `actionId` is for
 * a caller that has to remember it.
 */
export async function sendCommand(
  name: string,
  fields: Record<string, unknown> = {},
  actionId: string = newActionId(),
): Promise<CommandAnswer> {
  const freshness = dashboardStore.getState().snapshot?.freshness;
  const body = { ...fields, freshness };
  return webSource.send({ kind: 'control', name, fields: body, actionId });
}

/** Ask what became of a command that was sent, from this page or from before it was reloaded. */
export async function askForResult(actionId: string): Promise<CommandAnswer> {
  return webSource.lookUp(actionId);
}
