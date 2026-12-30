// `voltras-mcp serve` (VW-1279): the server with no MCP client. It runs the database, the
// dashboard page, the set loop and the load checks, and nothing about it depends on stdin.
//
// Two things differ from the server Claude starts (`runServer`):
//   - it owns the units from the start, or does not start;
//   - it gets the dashboard port it was given, or does not start. A paired iPad knows one address.

import { loadConfig, type AdapterKind, type Config } from './config.js';
import {
  isAddressInUse,
  startDashboardServer,
  type DashboardServerHandle,
  type DashboardServerOptions,
} from './dashboard/server.js';
import { UserFacingError } from './errors.js';
import { configureLogger, log } from './logger.js';
import {
  bootProcess,
  dashboardUrlFor,
  resolveDashboardPort,
  shutdownOnce,
  startPages,
  STOP_SIGNALS,
  type ProcessPages,
} from './server.js';
import { leaveUnits, stopRoutes } from './serve-stop.js';
import type { ServerState } from './state/server-state.js';
import { UnitOwner } from './state/unit-owner.js';

export interface RunningServe {
  readonly state: ServerState;
  readonly url: string;
  /** Leave the units as they are, then close the page. Once, however many ask. */
  close(): Promise<void>;
  /** What a signal and the stop command do. */
  stop(): void;
}

/** Called from `bin.ts`. */
export async function runServe(): Promise<void> {
  try {
    const config = loadConfig();
    configureLogger(config);
    const running = await startServe(config, resolveDashboardPort(), (handle) =>
      shutdownOnce(handle, () => Promise.resolve()),
    );
    // `on`, not `once`: a second signal must not end the process while a set is being saved.
    for (const signal of STOP_SIGNALS) process.on(signal, running.stop);
    log.info(`voltras-mcp serve ready at ${running.url}`);
  } catch (err) {
    if (err instanceof UserFacingError) log.error(err.message);
    else log.error('voltras-mcp serve could not start', err);
    process.exit(1);
  }
}

/** `makeStop` turns the close into the stop: the process also ends, a test's does not. */
export async function startServe(
  config: Config,
  port: number | null,
  makeStop: (handle: ProcessPages) => () => void = (handle) => () => void handle.close(),
): Promise<RunningServe> {
  refuseRealUnits(config.adapter);
  const fixedPort = requirePort(port);
  const owner = new UnitOwner(config.unitLockPath, 'serve');
  owner.claim();
  try {
    const state = await bootProcess(config, owner);
    let closing: Promise<void> | undefined;
    const close = (): Promise<void> => (closing ??= endServe(state, opening, owner));
    const stop = makeStop({ close });
    const opening = startPages(state, fixedPort, bindOrRefuse, stopRoutes(state, stop));
    await opening;
    return { state, url: dashboardUrlFor(fixedPort), close, stop };
  } catch (err) {
    owner.release();
    throw err;
  }
}

async function endServe(
  state: ServerState,
  opening: Promise<ProcessPages>,
  owner: UnitOwner,
): Promise<void> {
  try {
    await leaveUnits(state);
    await (await opening).close();
  } finally {
    owner.release();
  }
}

/**
 * Practice units only, until `serve` remembers a load across a restart and stops safely with a
 * weight on. The change that adds those (VW-1279's next slice) removes this function and its call.
 */
function refuseRealUnits(adapter: AdapterKind): void {
  if (adapter === 'mock') return;
  throw new UserFacingError(
    '`voltras-mcp serve` is not ready for real units yet, so it did not start. ' +
      'Set VOLTRA_ADAPTER=mock to try it with a practice unit.',
  );
}

function requirePort(port: number | null): number {
  if (port !== null && port !== 0) return port;
  throw new UserFacingError(
    '`voltras-mcp serve` needs a fixed dashboard port, and VMCP_DASHBOARD_PORT turns it off. ' +
      'Unset it, or set it to a port number.',
  );
}

async function bindOrRefuse(options: DashboardServerOptions): Promise<DashboardServerHandle> {
  try {
    return await startDashboardServer(options);
  } catch (err) {
    if (!isAddressInUse(err)) throw err;
    throw new UserFacingError(
      `Port ${String(options.port)} is already in use, so \`voltras-mcp serve\` did not start. ` +
        'It never moves to another port. Stop the program that has it, or set ' +
        'VMCP_DASHBOARD_PORT to a free one.',
    );
  }
}
