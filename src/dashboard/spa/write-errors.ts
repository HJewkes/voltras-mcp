// Why a write was not saved, for a screen that has to say so. No browser global is named here.

/**
 * Thrown when the server cannot say whether a write took effect (VW-502). The
 * caller must re-read state and show the human what is actually stored. It must
 * NOT resubmit under a fresh id: the first attempt may well have landed.
 */
export class IndeterminateWriteError extends Error {
  readonly actionId: string;
  constructor(message: string, actionId: string) {
    super(message);
    this.name = 'IndeterminateWriteError';
    this.actionId = actionId;
  }
}

/**
 * Thrown when an allowlisted tool ran and refused (a non-ok outcome, HTTP 400). The tool's own
 * code survives here, where a bare `Error` would have reduced it to "HTTP 400". The action
 * route sends no `message`, so the message falls back to the code.
 */
export class ActionRefusedError extends Error {
  readonly code: string;
  readonly result: unknown;
  readonly status: number;
  readonly actionId: string;
  constructor(init: {
    code: string;
    message?: string;
    result: unknown;
    status: number;
    actionId: string;
  }) {
    super(init.message ?? init.code);
    this.name = 'ActionRefusedError';
    this.code = init.code;
    this.result = init.result;
    this.status = init.status;
    this.actionId = init.actionId;
  }
}
