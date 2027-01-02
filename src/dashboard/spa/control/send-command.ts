import type { CommandReport } from '../../../control/run-command.js';
import {
  ActionRefusedError,
  newActionId,
  readJson,
  WriteRejectedError,
  writeJson,
} from '../api-client';
import { dashboardStore } from '../store';

/** With no answer by then, the screen stops waiting and asks what became of the command. */
export const ANSWER_TIMEOUT_MS = 10_000;
export const ASK_EVERY_MS = 1000;
/** One question is dropped after this long: a phone that was away can hold a dead connection. */
export const READ_TIMEOUT_MS = 3000;
/** How long it goes on asking before it says that nobody can tell. */
export const ASK_FOR_MS = 15_000;

/** What a tap came to. `unknown` means it may have run, so it is never shown as done. */
export type CommandAnswer =
  | { outcome: 'ok'; result: unknown }
  | { outcome: 'refused' | 'failed'; error: string; result?: unknown }
  | { outcome: 'unknown' };

/**
 * Send one command from the screen as it is now, once (VW-1143). A phone that was away, or a
 * request that was cut off, asks for the result by its id. The command is never sent again: a
 * second try is a new tap. Never rejects. `actionId` is for a caller that has to remember it, and
 * `askForMs` for a command that takes longer than the others.
 */
export async function sendCommand(
  name: string,
  fields: Record<string, unknown> = {},
  actionId: string = newActionId(),
  askForMs: number = ASK_FOR_MS,
): Promise<CommandAnswer> {
  const freshness = dashboardStore.getState().snapshot?.freshness;
  const url = `/api/control/${name}`;
  const body = { ...fields, freshness };
  try {
    const report = await within(ANSWER_TIMEOUT_MS, (signal) =>
      writeJson<CommandReport>('POST', url, body, actionId, signal),
    );
    return readReport(report) ?? (await askForResult(actionId, askForMs));
  } catch (err) {
    if (err instanceof ActionRefusedError || err instanceof WriteRejectedError) {
      return { outcome: 'refused', error: err.code };
    }
    return askForResult(actionId, askForMs);
  }
}

/** Run a request that is cancelled after `ms`. */
export async function within<T>(
  ms: number,
  request: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const gaveUp = new AbortController();
  const timer = setTimeout(() => gaveUp.abort(), ms);
  try {
    return await request(gaveUp.signal);
  } finally {
    clearTimeout(timer);
  }
}

/** Ask what became of a command that was sent, from this page or from before it was reloaded. */
export async function askForResult(
  actionId: string,
  askForMs: number = ASK_FOR_MS,
): Promise<CommandAnswer> {
  const stopAt = Date.now() + askForMs;
  while (Date.now() < stopAt) {
    try {
      const report = await within(READ_TIMEOUT_MS, (signal) =>
        readJson<CommandReport>(`/api/control/${actionId}`, signal),
      );
      const answer = readReport(report);
      if (answer !== null) return answer;
    } catch {
      // Out of reach: ask again.
    }
    await new Promise((resolve) => setTimeout(resolve, ASK_EVERY_MS));
  }
  return { outcome: 'unknown' };
}

/** Null while the command is still running. Anything this cannot read is `unknown`. */
function readReport(report: CommandReport): CommandAnswer | null {
  switch (report.outcome) {
    case 'running':
      return null;
    case 'ok':
      return { outcome: 'ok', result: report.result };
    case 'failed':
      return { outcome: 'failed', error: report.error, result: report.result };
    case 'refused':
      return { outcome: 'refused', error: report.error };
    default:
      return { outcome: 'unknown' };
  }
}
