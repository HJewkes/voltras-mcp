// `voltras-mcp stop` (VW-1281): ask the running `voltras-mcp serve` to stop.
//
// It talks to the dashboard port, as a page on this computer does. It has no way to force a stop
// past a loaded unit but the option that says so.

import { setTimeout as delay } from 'node:timers/promises';

import { WRITE_TOKEN_HEADER } from './dashboard/write-guard.js';
import { DEFAULT_DASHBOARD_HOST } from './dashboard/server.js';
import { STOP_PATH, type StopReply } from './serve-stop.js';
import { SHUTDOWN_HARD_TIMEOUT_MS, resolveDashboardPort } from './server.js';

export const LEAVE_WEIGHT_ON = '--leave-weight-on';

const USAGE = `Usage: voltras-mcp stop [${LEAVE_WEIGHT_ON}]`;
const POLL_MS = 100;

export interface StopOutcome {
  isStopped: boolean;
  message: string;
}

/** Called from `bin.ts`. */
export async function runStop(args: readonly string[]): Promise<void> {
  const { isStopped, message } = await stopServe(args, resolveDashboardPort());
  (isStopped ? process.stdout : process.stderr).write(`${message}\n`);
  process.exitCode = isStopped ? 0 : 1;
}

export async function stopServe(
  args: readonly string[],
  port: number | null,
): Promise<StopOutcome> {
  if (args.some((arg) => arg !== LEAVE_WEIGHT_ON)) return notStopped(USAGE);
  if (port === null) return notStopped('VMCP_DASHBOARD_PORT is off, so there is nothing to stop.');
  const origin = `http://${DEFAULT_DASHBOARD_HOST}:${String(port)}`;
  let answer: Response;
  try {
    answer = await askToStop(origin, args.includes(LEAVE_WEIGHT_ON));
  } catch {
    return notStopped(`\`voltras-mcp serve\` does not answer on port ${String(port)}.`);
  }
  if (answer.status === 404) {
    return notStopped(
      `The server on port ${String(port)} is not \`voltras-mcp serve\`. If Claude started it, ` +
        'close that Claude session.',
    );
  }
  const reply = (await answer.json()) as StopReply | { error: string; message?: string };
  if (!('ok' in reply)) return refused(reply);
  if (!(await hasEnded(origin))) return notStopped('Voltras did not stop in time.');
  const weight = reply.mayBeLoaded ? ' The weight may still be on.' : '';
  return { isStopped: true, message: `Voltras stopped.${weight}` };
}

async function askToStop(origin: string, leaveWeightOn: boolean): Promise<Response> {
  const bootstrap = await fetch(`${origin}/api/bootstrap`);
  const { token } = (await bootstrap.json()) as { token: string };
  return fetch(origin + STOP_PATH, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json', [WRITE_TOKEN_HEADER]: token },
    body: JSON.stringify({ leaveWeightOn }),
  });
}

function refused({ error, message }: { error: string; message?: string }): StopOutcome {
  const why = message ?? error;
  if (error !== 'may_be_loaded') return notStopped(why);
  return notStopped(`${why}\nTo stop and leave the weight on: voltras-mcp stop ${LEAVE_WEIGHT_ON}`);
}

const notStopped = (message: string): StopOutcome => ({ isStopped: false, message });

async function hasEnded(origin: string): Promise<boolean> {
  const deadline = Date.now() + SHUTDOWN_HARD_TIMEOUT_MS + 1000;
  while (Date.now() < deadline) {
    try {
      await (await fetch(`${origin}/api/health`)).arrayBuffer();
    } catch {
      return true;
    }
    await delay(POLL_MS);
  }
  return false;
}
