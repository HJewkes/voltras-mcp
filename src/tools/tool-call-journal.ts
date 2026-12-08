// Tee every tool call on a connection into the session journal (VW-1059).
//
// The outer wrap knows the tool's name, its outcome and how long it took; only
// `wrapHandler` knows the input after validation. The two meet through the
// async scope in `tool-call-scope.ts`. A tool that validates without noting its
// input there records no input.
//
// The journal is read from state at call time, and every journal call
// swallows its own faults, so a journal failure never fails a tool call.

import type { RegisteredTool } from '@modelcontextprotocol/sdk/server/mcp.js';

import { journalInput } from '../state/journal-redact.js';
import type { ServerState } from '../state/server-state.js';
import { HANDLER_THREW, outcomeOf, type ToolOutcome, type ToolResult } from './helpers.js';
import { runInToolCallScope, type ToolCallScope } from './tool-call-scope.js';

type ToolHandler = (args: unknown, extra?: unknown) => Promise<ToolResult> | ToolResult;

function record(
  state: ServerState,
  name: string,
  scope: ToolCallScope,
  startedAt: number,
  outcome: ToolOutcome,
): void {
  const journal = state.journal;
  if (journal === undefined) return;
  try {
    const input = scope.noted ? journalInput(name, scope.input) : undefined;
    journal.toolCall({
      name,
      ...(input === undefined ? {} : { input }),
      outcome: outcome.resultStatus,
      ...(outcome.resultCode === undefined ? {} : { code: outcome.resultCode }),
      durationMs: Math.round(performance.now() - startedAt),
    });
  } catch {
    // The journal is best-effort; the call's own result stands.
  }
}

function journaled(name: string, inner: ToolHandler, state: ServerState): ToolHandler {
  return async (args: unknown, extra?: unknown): Promise<ToolResult> => {
    const scope: ToolCallScope = { noted: false, input: undefined };
    const startedAt = performance.now();
    let result: ToolResult;
    try {
      result = await runInToolCallScope(scope, () => inner(args, extra));
    } catch (err) {
      record(state, name, scope, startedAt, { resultStatus: 'error', resultCode: HANDLER_THREW });
      throw err;
    }
    record(state, name, scope, startedAt, outcomeOf(result));
    return result;
  };
}

/** Wrap every tool on this connection. Call last, so the line covers the guards too. */
export function applyToolCallJournal(
  placeholders: Map<string, RegisteredTool>,
  state: ServerState,
): void {
  for (const [name, tool] of placeholders) {
    const inner = tool.handler as ToolHandler;
    tool.update({ callback: journaled(name, inner, state) as never });
  }
}
