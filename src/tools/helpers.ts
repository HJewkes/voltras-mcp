// Helpers shared by every MCP tool handler. This module is the single place
// that knows the MCP `ToolResult` shape — tool files compose `wrapHandler`
// with a zod schema and a typed business function and never call
// `JSON.stringify` themselves.
//
// Handler signature note: the MCP SDK's `ToolCallback` (see
// `@modelcontextprotocol/sdk/.../server/mcp.d.ts`) passes
// `(args, extra)` to the registered callback. wrapHandler accepts the same
// `(args, extra)` arity so the returned function can be plugged directly
// into `McpServer.tool(...)` without an adapter.

import type { z } from 'zod';
import { mapSdkError } from '../errors.js';
import { noteValidatedInput } from './tool-call-scope.js';

export type ToolResult =
  | { content: Array<{ type: 'text'; text: string }>; isError?: false }
  | { content: Array<{ type: 'text'; text: string }>; isError: true };

export function textResult(data: unknown): ToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(data) }] };
}

export function errorResult(payload: {
  code: string;
  message: string;
  field?: string;
}): ToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    isError: true,
  };
}

/** The code recorded when a handler threw instead of answering. */
export const HANDLER_THREW = 'HANDLER_THREW';

/** A tool result's outcome and error code, as the audit trail and the session journal store them. */
export interface ToolOutcome {
  resultStatus: 'ok' | 'error';
  resultCode?: string;
}

function errorCodeOf(result: ToolResult): string | undefined {
  const text = result.content[0]?.text;
  if (text === undefined) return undefined;
  try {
    const code: unknown = (JSON.parse(text) as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  } catch {
    return undefined;
  }
}

export function outcomeOf(result: ToolResult): ToolOutcome {
  if (result.isError !== true) return { resultStatus: 'ok' };
  const code = errorCodeOf(result);
  return code === undefined
    ? { resultStatus: 'error' }
    : { resultStatus: 'error', resultCode: code };
}

export function wrapHandler<TIn>(
  schema: z.ZodType<TIn>,
  fn: (input: TIn) => Promise<unknown>,
): (args: unknown, extra?: unknown) => Promise<ToolResult> {
  return async (args: unknown, _extra?: unknown): Promise<ToolResult> => {
    const parsed = schema.safeParse(args);
    if (!parsed.success) {
      return errorResult({
        code: 'INVALID_INPUT',
        message: parsed.error.message,
      });
    }
    noteValidatedInput(parsed.data);
    try {
      return textResult(await fn(parsed.data));
    } catch (err) {
      return errorResult(mapSdkError(err));
    }
  };
}
