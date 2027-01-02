// How long a screen waits for a command, and how it asks for an answer that was lost (VW-1143).
// Every source sends through here, so none of them can send a command twice.

import type { CommandAnswer, ControlCommand } from './screen-source.js';

/** With no answer by then, the screen stops waiting and asks what became of the command. */
export const ANSWER_TIMEOUT_MS = 10_000;
export const ASK_EVERY_MS = 1000;
/** One question is dropped after this long: a phone that was away can hold a dead connection. */
export const READ_TIMEOUT_MS = 3000;
/** How long it goes on asking before it says that nobody can tell. */
export const ASK_FOR_MS = 15_000;

export type CommandReply = CommandAnswer | { outcome: 'running' };

/** What carries a command to whatever runs it. Each call is one try, and rejects when it is lost. */
export interface CommandWire {
  /** A command that was turned away before it ran is an answer: `refused`. */
  post(command: ControlCommand, signal: AbortSignal): Promise<CommandReply>;
  ask(actionId: string, signal: AbortSignal): Promise<CommandReply>;
}

/**
 * Send one command, once. A phone that was away, or a request that was cut off, asks for the
 * result by its id. The command is never sent again: a second try is a new tap. Never rejects.
 */
export async function sendOnce(wire: CommandWire, command: ControlCommand): Promise<CommandAnswer> {
  const { actionId, askForMs } = command;
  try {
    const reply = await within(ANSWER_TIMEOUT_MS, (signal) => wire.post(command, signal));
    return readReply(reply) ?? (await askForResult(wire, actionId, askForMs));
  } catch {
    return askForResult(wire, actionId, askForMs);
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
  wire: Pick<CommandWire, 'ask'>,
  actionId: string,
  askForMs: number = ASK_FOR_MS,
): Promise<CommandAnswer> {
  const stopAt = Date.now() + askForMs;
  while (Date.now() < stopAt) {
    try {
      const reply = await within(READ_TIMEOUT_MS, (signal) => wire.ask(actionId, signal));
      const answer = readReply(reply);
      if (answer !== null) return answer;
    } catch {
      // Out of reach: ask again.
    }
    await new Promise((resolve) => setTimeout(resolve, ASK_EVERY_MS));
  }
  return { outcome: 'unknown' };
}

/** Null while the command is still running. Anything this cannot read is `unknown`. */
function readReply(reply: CommandReply): CommandAnswer | null {
  switch (reply.outcome) {
    case 'running':
      return null;
    case 'ok':
      return { outcome: 'ok', result: reply.result };
    case 'failed':
      return { outcome: 'failed', error: reply.error, result: reply.result };
    case 'refused':
      return { outcome: 'refused', error: reply.error };
    default:
      return { outcome: 'unknown' };
  }
}
