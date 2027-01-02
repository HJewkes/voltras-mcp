// The async scope that carries a tool call's validated input from
// `wrapHandler` out to the session journal's wrap (VW-1059). It imports
// one host file, so `helpers.ts`, which every tool module loads, gains nothing else.
//
// The first note wins, so a tool that calls another handler inside records its
// own input.

import { createCallScope } from '../host/call-scope.js';

export interface ToolCallScope {
  noted: boolean;
  input: unknown;
}

const callScope = createCallScope<ToolCallScope>();

/** Run one tool call inside `scope`, so `wrapHandler` can note its input there. */
export function runInToolCallScope<T>(scope: ToolCallScope, run: () => T): T {
  return callScope.run(scope, run);
}

/** Record the validated input of the tool call in progress, if one is being journaled. */
export function noteValidatedInput(input: unknown): void {
  const scope = callScope.current();
  if (scope === undefined || scope.noted) return;
  scope.noted = true;
  scope.input = input;
}
