// Server entry point. Owns the process lifecycle:
//   1. loadConfig() and build a `ClientConnection` (see client-connection.ts)
//      — an `McpServer` with `STARTING` placeholders for every tool name
//      (R6/EC-16) and resources pre-registered.
//   2. Connect `StdioServerTransport` (R5 — only stdio in v1).
//   3. Run `bootProcess(config)` — opens BLE adapter + SQLite store and wires
//      the event publisher and bridge. May take measurable time.
//   4. On success: register the connection, so the event hub reaches it, then
//      `connection.activate` to swap placeholders for real handlers.
//   5. On failure: close the server (releases the transport — FIX #8) before
//      `process.exit(1)` so a request queued mid-teardown doesn't get a
//      `STARTING` reply just before the channel disappears.
//
// Approach choice: PLACEHOLDER-REPLACE. The MCP SDK's `RegisteredTool`
// exposes `.update({ callback })` (see `node_modules/@modelcontextprotocol
// /sdk/dist/esm/server/mcp.d.ts:278`), so the same `RegisteredTool`
// reference can be hot-swapped after bootstrap — no dispatch table needed.
//
// VMCP-01.60 split this file in two. Everything PER-CONNECTION moved to
// `client-connection.ts`; what stays here is what is genuinely
// PER-PROCESS: config, bootstrap, the event bridge, the dashboard sidecar,
// and the shutdown hook. `serve.ts` runs the same process parts with no
// client at all (VW-1279).

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { loadConfig, type Config } from './config.js';
import { configureLogger, log } from './logger.js';
import { bootstrapState } from './state/bootstrap-state.js';
import type { ServerState } from './state/server-state.js';
import { publishCoachLine, wireEventBridge } from './state/event-bridge.js';
import { EventHub } from './state/event-hub.js';
import type { UnitOwner } from './state/unit-owner.js';
import { startMacSync } from './sync/host/node/mac-sync.js';
import { installIsometricLiveTee } from './state/isometric-live-signal-tee.js';
import { installPushDetail } from './state/push-detail.js';
import { recordLoads, rememberedLoads, startLoadRecorder } from './state/load-record.js';
import { saveHeldSetsAtStop } from './state/unsaved-sets.js';
import { startSessionJournal } from './state/journal-install.js';
import { installDashboardControl } from './control/install.js';
import { prepareReplay } from './state/replay-boot.js';
import { installCueLayer } from './voice/cue-delivery/install.js';
import { createClientConnection, registerClient } from './client-connection.js';
import { captureActionHandlers } from './actions/capture-handlers.js';
import { makeSafetySpeaker } from './tools/voice-safety.js';
import {
  startDashboardServer,
  isAddressInUse,
  dashboardPortInUseMessage,
  DEFAULT_DASHBOARD_PORT,
  DEFAULT_DASHBOARD_HOST,
  DASHBOARD_SPA_PATH,
  type DashboardServerHandle,
  type DashboardServerOptions,
  type LoopbackRoutes,
} from './dashboard/server.js';
import { startRemoteAccess } from './dashboard/remote/listener.js';
import { PairedDevices } from './dashboard/remote/paired-devices.js';
import { PairingCodes } from './dashboard/remote/pairing-codes.js';
import { pairingRoutes } from './dashboard/remote/pairing-routes.js';

/**
 * Resolve the dashboard sidecar port from `VMCP_DASHBOARD_PORT`. Returns
 * `null` when the user has explicitly disabled the sidecar (`'off'` or
 * `'0'`); returns the parsed port otherwise. Invalid / non-numeric values
 * fall back to {@link DEFAULT_DASHBOARD_PORT} so a typo doesn't silently
 * disable the dashboard.
 */
export function resolveDashboardPort(env: NodeJS.ProcessEnv = process.env): number | null {
  const raw = env.VMCP_DASHBOARD_PORT;
  if (raw === undefined || raw === '') return DEFAULT_DASHBOARD_PORT;
  if (raw === 'off' || raw === '0') return null;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 0) return DEFAULT_DASHBOARD_PORT;
  return parsed;
}

/**
 * The URL to hand a human for a dashboard bound on `port`.
 *
 * Ends in `/app`, the path the SPA is actually served at (VW-167). The bare
 * `http://host:port` this used to report answered `{"error":"not_found"}`, so
 * every agent that relayed `server.health`'s `dashboardUrl` sent the user to a
 * blank page.
 */
export function dashboardUrlFor(port: number, host: string = DEFAULT_DASHBOARD_HOST): string {
  return `http://${host}:${port}${DASHBOARD_SPA_PATH}`;
}

/**
 * Attach the process-wide collaborators that publish events. They belong to the
 * process, not to a client: the event hub sends to every client registered at
 * the time, so this runs once and before any of them (VW-1279).
 */
function wireProcessState(state: ServerState): EventHub {
  const events = new EventHub(state.clients);
  // Always tee the channel stream through ONE deterministic cue layer, chosen by
  // VMCP_CUE_DELIVERY: the legacy emitter or the cue-delivery layer, never both.
  // The layer reads `state.cueSettings` per event to decide whether to speak, so
  // `system.set_cues` can turn cues on mid-session (VMCP-02.85). Installing
  // conditionally would make that impossible — the tee would not be there to
  // enable. The emitter shares the same voice-listener ref as `system.speak`
  // so spoken cues duck the STT mic. Passthrough is byte-identical either way.
  // VMCP_PUSH_DETAIL compacts only what reaches the clients (VW-832): it wraps the
  // hub innermost, so the cue layer and the isometric tee still read the full payloads.
  const clientChannels = installPushDetail(events, state.config.pushDetail);
  state.channels = installCueLayer(clientChannels, state, {
    settings: state.cueSettings,
    voiceListenerRef: state.voice,
    // Reads `state.channels` at call time, so a cue spoken later publishes
    // through the FULLY teed publisher rather than the one being wrapped here.
    coachLine: (line) => publishCoachLine(state, line),
  });
  // Also tee isometric_phase pushes into the dashboard's live-signal hub (VW-198), so
  // the wall SPA can drive a hold walkthrough off the SAME channel events the cue tee
  // above already sees — no change to isometric-tools.ts. A no-op when the dashboard
  // sidecar is disabled (`state.liveSignals` unset).
  state.channels = installIsometricLiveTee(state.channels, state.liveSignals);
  state.server = events;
  state.safetySpeak = makeSafetySpeaker(state);
  // Wire the SDK event bridge for every slot currently in the slots map.
  // Listener handles persist across `setAdapter`, so subscribing here (before
  // the device.connect tool installs an adapter) is correct for primary. New
  // slots allocated via `createSlot` (device.connect with an explicit slot)
  // self-wire through `slot-manager.ts`, which imports `wireBridgeForSlot`
  // directly.
  wireEventBridge(state);
  return events;
}

/**
 * Boot everything that lives as long as the process and needs no client: the
 * store, the slots, the screen's commands, the event publisher and the journal.
 * `unitOwner` is `serve`'s; without one the units are claimed at the first scan.
 */
export async function bootProcess(config: Config, unitOwner?: UnitOwner): Promise<ServerState> {
  // Undefined unless VMCP_REPLAY_AT is set (VW-1060): then a mock-only server on a copy.
  const replay = await prepareReplay(config);
  // Bootstrap may take measurable time (BLE init, SQLite open).
  const state = await bootstrapState(replay?.config ?? config, unitOwner);
  replay?.install(state);
  // Once, at boot, before any connection: the dashboard action layer must
  // work with zero MCP clients attached, and must not run the lease-wrapped
  // callbacks a connection installs (VW-502, `actions/capture-handlers.ts`).
  state.actionTools = captureActionHandlers(state);
  state.control = installDashboardControl(state);
  state.rememberedLoads = () => rememberedLoads(state);
  startSessionJournal(state, wireProcessState(state));
  // Last, so a unit is read only once everything that reports on it is wired (VW-1281).
  if (replay === undefined) startLoadRecorder(state);
  if (replay === undefined) startMacSync(state);
  return state;
}

/** Binds the dashboard. `undefined` when the process runs on without one. */
export type OpenDashboard = (
  options: DashboardServerOptions & { port: number },
) => Promise<DashboardServerHandle | undefined>;

export type ProcessPages = Pick<DashboardServerHandle, 'close'>;

/**
 * Bring up the dashboard on loopback, then the paired-device port. `port` is
 * `null` when `VMCP_DASHBOARD_PORT=off` (or `=0`). `ownRoutes` are the caller's own loopback
 * routes, asked first.
 */
export async function startPages(
  state: ServerState,
  port: number | null,
  openDashboard: OpenDashboard,
  ownRoutes: LoopbackRoutes = () => null,
): Promise<ProcessPages> {
  // From `state.config`: a replay has its own, so it cannot revoke a real device.
  const pairing = {
    devices: new PairedDevices(state.config.pairedDevicesPath),
    codes: new PairingCodes(),
  };
  const forPairing = pairingRoutes({
    ...pairing,
    remoteHost: state.config.remoteHost,
    status: () => state.remoteAccess,
  });
  const loopbackRoutes: LoopbackRoutes = (...request) =>
    ownRoutes(...request) ?? forPairing(...request);
  const dashboard =
    port === null ? undefined : await openDashboard({ port, state, loopbackRoutes });
  if (dashboard !== undefined) {
    log.info(`dashboard sidecar listening at ${dashboardUrlFor(dashboard.port)}`);
  }
  // VW-127/VW-128: the only way an MCP client learns the dashboard exists.
  // Set here rather than left implicit in `dashboard`, because
  // `server.health` (state-only) has no visibility into this function's
  // locals — and because "off"/"port in use" both need to read as
  // `available: false`, not throw or go unreported.
  state.dashboard = {
    available: dashboard !== undefined,
    url: dashboard !== undefined ? dashboardUrlFor(dashboard.port) : null,
    disabledReason: port === null ? 'disabled' : null,
  };
  const remote = await startRemoteAccess(state.config, state, dashboard !== undefined, pairing);
  state.remoteAccess = remote.status;
  return {
    close: async () => {
      await Promise.all([dashboard?.close(), remote.close()]);
    },
  };
}

/**
 * A session's dashboard. Bind failure is logged but not fatal — the MCP server
 * itself stays up so a stuck dashboard port (e.g., a leftover process) doesn't
 * block all tool use.
 */
const openSessionDashboard: OpenDashboard = async (options) => {
  try {
    // VW-167: an idle session that started first owns 7723, and the session
    // actually driving the bench used to get no dashboard at all. Fall back
    // to an OS-assigned port and report the one we really bound.
    return await startDashboardServer({ ...options, fallbackToEphemeralPort: true });
  } catch (err) {
    // Reaching here with EADDRINUSE means even the OS-assigned fallback
    // failed, so this session really does get no dashboard while the
    // operator may be staring at the other server's. Escalate to a loud,
    // unmistakable error (VW-68).
    if (isAddressInUse(err)) {
      log.error(dashboardPortInUseMessage(options.port, DEFAULT_DASHBOARD_HOST));
    } else {
      log.warn('dashboard sidecar failed to start', err);
    }
    return undefined;
  }
};

/**
 * Run the MCP server for the client on stdio. Called from `bin.ts`. On bootstrap
 * failure, closes the server (releases stdio transport — critic FIX #8) before
 * exiting non-zero.
 */
export async function runServer(): Promise<void> {
  const config = loadConfig();
  configureLogger(config);

  const connection = createClientConnection(undefined, { debugTools: config.debugTools });

  const transport = new StdioServerTransport();
  await connection.server.connect(transport);

  try {
    // The journal starts in here, so the first real tool call is journaled (VW-1059).
    const state = await bootProcess(config);
    registerClient(state, connection);
    // Hot-swap real handlers into this connection's placeholders. (Resources
    // were pre-registered before connect; their callbacks now resolve against
    // the live state.)
    connection.activate(state);
    const pages = await startPages(state, resolveDashboardPort(), openSessionDashboard);

    // Register the shutdown hook regardless of whether the dashboard came
    // up — the process still needs to exit on SIGINT/SIGTERM and on stdin
    // EOF, even when the dashboard is disabled (`VMCP_DASHBOARD_PORT=off`)
    // or failed to bind. See VMCP-01.25 (F11): Claude Code abandons the
    // stdio pipe on reconnect rather than closing it cleanly, so we can't
    // rely on stdio teardown to propagate exit.
    installShutdownHook(pages, () =>
      connection
        .close(state)
        .finally(() => recordLoads(state, true))
        .finally(() => saveHeldSetsAtStop(state)),
    );

    // Single-line ready signal emitted once bootstrap is fully done and
    // the shutdown hook is armed. Used by the spawn-based lifecycle
    // tests to know when SIGTERM/stdin-close should produce a clean
    // exit. Cheap log; safe to leave on at info level.
    log.info('voltras-mcp ready');
  } catch (err) {
    log.error('bootstrap failed', err);
    await connection.server.close();
    process.exit(1);
  }
}

/**
 * Install signal + stdin handlers that close the dashboard sidecar (if
 * present) and exit the process. The MCP server's stdio transport does NOT
 * reliably terminate the process when the parent (e.g., Claude Code on
 * reconnect) abandons the pipe rather than closing it, so we must drive
 * the exit ourselves. The `shuttingDown` guard makes double-signal /
 * signal-plus-stdin-close idempotent.
 */
/**
 * Bound on the shutdown sequence.
 *
 * Raised from 2s (VMCP-01.61): the connection close now surrenders the device —
 * finalize the set (a store write) and unload (a BLE write) on every slot.
 * Since VW-1018 every slot's unload goes out together before any save settles,
 * so the bound can cut off a slow save but not a release. Two seconds would
 * still routinely cut the saves off and lose the very sets the surrender
 * exists to persist. Still bounded, because a wedged radio must not keep the process
 * alive (VMCP-01.25 / F11).
 */
export const SHUTDOWN_HARD_TIMEOUT_MS = 6000;

/**
 * Run the shutdown sequence: tear the connection down, close the dashboard,
 * then exit.
 *
 * The connection close is AWAITED, not fire-and-forget. It surrenders the
 * device when this client was driving it (finalize the set so it is persisted,
 * then drop the load — see `device-surrender.ts`), and that is real async BLE
 * and store work. Voiding it would mean the process exits first and the
 * surrender silently never happens, which is indistinguishable from working in
 * any test that awaits `close()` directly.
 *
 * Both closes run concurrently under one bounded window: a wedged radio must
 * not hold the process open, so {@link SHUTDOWN_HARD_TIMEOUT_MS} still forces a
 * non-zero exit. That bound means a very slow surrender can be cut off with the
 * cable still loaded — accepted, because the alternative is a server that will
 * not die (VMCP-01.25 / F11).
 *
 * Exported for tests; `installShutdownHook` is the production caller.
 */
export function runShutdown(
  handle: Pick<DashboardServerHandle, 'close'> | undefined,
  closeConnection: () => Promise<void>,
  exit: (code: number) => void,
): void {
  const hardTimeout = setTimeout(() => exit(1), SHUTDOWN_HARD_TIMEOUT_MS);
  hardTimeout.unref();
  const closes: Array<Promise<unknown>> = [
    closeConnection().catch((err) => log.warn('connection close failed', err)),
  ];
  if (handle) {
    closes.push(handle.close().catch((err) => log.warn('dashboard sidecar close failed', err)));
  }
  void Promise.all(closes).finally(() => {
    clearTimeout(hardTimeout);
    exit(0);
  });
}

/** A shutdown that runs once, however many signals ask for it. */
export function shutdownOnce(
  handle: Pick<DashboardServerHandle, 'close'>,
  closeConnection: () => Promise<void>,
): () => void {
  let shuttingDown = false;
  return () => {
    if (shuttingDown) return;
    shuttingDown = true;
    runShutdown(handle, closeConnection, (code) => process.exit(code));
  };
}

/** Ctrl-C, a stop or a logout, and a closed terminal. */
export const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

function installShutdownHook(
  handle: Pick<DashboardServerHandle, 'close'>,
  closeConnection: () => Promise<void>,
): void {
  const shutdown = shutdownOnce(handle, closeConnection);
  for (const signal of STOP_SIGNALS) process.once(signal, shutdown);
  // Claude Code may abandon the stdio pipe rather than closing it
  // cleanly; the 'end' / 'close' events on stdin fire when the parent
  // does close the write side, and let us exit promptly in that path
  // too. See VMCP-01.25 (F11).
  process.stdin.once('end', shutdown);
  process.stdin.once('close', shutdown);
}
