import type { CommandAnswer } from '../source/screen-source.js';
import { newActionId } from '../../dashboard/spa/api-client';
import { dashboardStore } from '../../dashboard/spa/store';
import { screenSource } from '../../dashboard/spa/source-in-use';

export type { CommandAnswer } from '../source/screen-source.js';
export { READ_TIMEOUT_MS, within } from '../source/send-once.js';

/**
 * Send one command from the screen as it is now, once (VW-1143). Never rejects. `actionId` is for
 * a caller that has to remember it, and `askForMs` for a command that takes longer than the others.
 */
export async function sendCommand(
  name: string,
  fields: Record<string, unknown> = {},
  actionId: string = newActionId(),
  askForMs?: number,
): Promise<CommandAnswer> {
  const freshness = dashboardStore.getState().snapshot?.freshness;
  const body = { ...fields, freshness };
  return screenSource().send({ kind: 'control', name, fields: body, actionId, askForMs });
}

/** Ask what became of a command that was sent, from this page or from before it was reloaded. */
export async function askForResult(actionId: string, askForMs?: number): Promise<CommandAnswer> {
  return screenSource().lookUp(actionId, askForMs);
}
