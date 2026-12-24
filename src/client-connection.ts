// One MCP client connection, over the shared `ServerState` (VMCP-01.60).
//
// Today exactly one connection exists: `runServer` creates it and binds it to
// stdio. The point of this module is that nothing here assumes that. Every
// per-connection artifact — the `McpServer`, its placeholder map, its channel
// publisher, its resource registrations — lives on the returned handle rather
// than in `runServer`'s scope, so VMCP-01.62 can construct one of these per
// socket accepted by the daemon without touching the tool layer.
//
// That works because `ServerState` is threaded BY REFERENCE into every
// `register*Tools(server, state, placeholders)` call: N servers over one state
// is already the shape the tool layer is written against.
//
// STILL SINGULAR (deliberately out of scope here, see VMCP-01.63): the
// `state.channels` publisher and the `state.server` handle are single fields on
// `ServerState`, so with two connections the last `activate()` would win. This
// module does not touch them — `runServer` still owns that wiring, and the
// fan-out rework is P3's job. Do not "fix" it by assigning them from
// `activate()`; that would silently make the second connection steal channel
// delivery from the first.

import { McpServer, type RegisteredTool } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { McpChannelPublisher, noopChannelPublisher } from './state/channel-publisher.js';
import { applyToolCallJournal } from './tools/tool-call-journal.js';
import { publishCoachLine } from './state/event-bridge.js';
import { errorResult, type ToolResult } from './tools/helpers.js';
import { CORE_TOOL_NAMES, DEBUG_GATED_TOOL_NAMES, MOCK_TOOL_NAMES } from './tool-registry.js';
import type { DebugToolsMode } from './config.js';
import type { ServerState } from './state/server-state.js';

import { registerDeviceTools } from './tools/device-tools.js';
import { registerSessionTools } from './tools/session-tools.js';
import { registerSetTools } from './tools/set-tools.js';
import { registerSetLogTools } from './tools/set-log-tools.js';
import { registerBarDisagreementTools } from './tools/bar-disagreement-tools.js';
import { registerMetricsTools } from './tools/metrics-tools.js';
import { registerExerciseTools } from './tools/exercise-tools.js';
import { registerMockTools } from './tools/mock-tools.js';
import { registerTimerTools } from './tools/timer-tools.js';
import { registerServerTools } from './tools/server-tools.js';
import { registerDebugTools } from './tools/debug-tools.js';
import { registerSystemTools } from './tools/tts-tools.js';
import { registerVoiceTools } from './tools/voice-tools.js';
import { makeVoiceSafety } from './tools/voice-safety.js';
import { makeVoiceWeight } from './tools/voice-weight-context.js';
import { registerCueTools } from './tools/cue-tools.js';
import { registerSlotTools } from './tools/slot-tools.js';
import { registerProgressionTools } from './tools/progression-tools.js';
import { registerIsometricTools } from './tools/isometric-tools.js';
import { registerPlanTools } from './tools/plan-tools.js';
import { registerWarmupRampTools } from './tools/warmup-ramp-tools.js';
import { registerPlanScheduleTools } from './tools/plan-schedule-tools.js';
import { registerBaselineTools } from './tools/baseline-tools.js';
import { registerDriftGuardTools } from './tools/drift-guard-tools.js';
import { registerMrvGuardTools } from './tools/mrv-guard-tools.js';
import { registerCoachingTools } from './tools/coaching-tools.js';
import { registerRirVelocityTools } from './tools/rir-velocity-tools.js';
import { registerTrueCoachTools } from './tools/truecoach-tools.js';
import { registerReportTools } from './tools/report-tools.js';
import { registerAccountabilityTools } from './tools/accountability-tools.js';
import { registerGoalTools } from './tools/goal-tools.js';
import { registerProfileTools } from './tools/profile-tools.js';
import { registerLeaseTools } from './tools/lease-tools.js';
import { applyMcpAudit } from './actions/mcp-audit.js';
import { applyLeaseGuard } from './lease-guard.js';
import { logUnreleasedSlots, needsSurrender, surrenderDevice } from './tools/device-surrender.js';
import { log } from './logger.js';
import { registerDeviceResource } from './resources/device-resource.js';
import { registerSessionResource } from './resources/session-resource.js';
import { registerSetResource } from './resources/set-resource.js';

/**
 * Identity of a single connected MCP client. Opaque and process-local: it
 * exists so shared state can be attributed to a caller (which tool call came
 * from whom), which is the prerequisite for the write-lease in VMCP-01.61.
 * Before this, `src/` scoped state to `slotId` only and had no notion of a
 * caller at all.
 */
export type ClientId = string;

let clientSeq = 0;

/** Mint the next client id. Monotonic within a process; not persisted. */
export function mintClientId(): ClientId {
  clientSeq += 1;
  return `client-${clientSeq}`;
}

/**
 * Reset the id counter. Test-only — keeps ids stable across test cases. The
 * `__` prefix follows the repo's convention for test seams exported from
 * production modules (cf. `__resetSessionRecorder`).
 */
export function __resetClientIdSequence(): void {
  clientSeq = 0;
}

/**
 * A single client's view of the server: its own protocol handle and tool
 * registrations, sharing the one process-wide `ServerState`.
 */
export interface ClientConnection {
  readonly clientId: ClientId;
  readonly server: McpServer;
  /** Placeholder handles, hot-swapped to real handlers by {@link activate}. */
  readonly placeholders: Map<string, RegisteredTool>;
  /** This connection's channel publisher, bound to its own `McpServer`. */
  readonly channels: McpChannelPublisher;
  /**
   * Swap the `STARTING` placeholders for real handlers bound to `state`.
   * Idempotent per connection is NOT guaranteed — call exactly once, after
   * bootstrap resolves.
   */
  activate(state: ServerState): void;
  /**
   * Tear this connection down: unregister it and close its `McpServer`.
   *
   * At N=1 behind `process.exit` this is nearly ceremonial, but the daemon
   * (VMCP-01.62) drops a connection per closed socket, and each one owns an
   * `McpServer`, an ~80-entry `RegisteredTool` map, three resource
   * registrations and an `McpChannelPublisher` that keeps a dead transport
   * reachable from shared state. Leaking those per socket is a real leak, so
   * the seam exists from the start rather than being retrofitted.
   */
  close(state: ServerState): Promise<void>;
}

/**
 * Register a connection against the shared state.
 *
 * Rejects a duplicate `clientId` rather than overwriting: a silent overwrite
 * leaves the displaced connection alive and serving tool calls while untracked
 * by everything that reasons about `state.clients` (the write-lease, for one).
 * Reachable today only by mixing explicit ids with minted ones — the daemon
 * keys by socket — but the failure is invisible, so it fails loud instead.
 */
export function registerClient(state: ServerState, connection: ClientConnection): void {
  if (state.clients.has(connection.clientId)) {
    throw new Error(`duplicate clientId: ${connection.clientId}`);
  }
  state.clients.set(connection.clientId, connection);
}

/**
 * Permissive placeholder schema. Without a paramsSchema the SDK invokes the
 * handler with only `extra` (no `args`), which would silently drop every tool
 * argument once the real handlers are swapped in. Each real handler's
 * `wrapHandler(schema, fn)` does the actual typed validation.
 */
const PLACEHOLDER_SCHEMA = z.object({}).passthrough().shape;

/** Single shared `STARTING` response — returned by every placeholder. */
function startingResult(): ToolResult {
  return errorResult({
    code: 'STARTING',
    message: 'Server is initializing — try again in a moment.',
  });
}

/**
 * Register a `STARTING`-returning placeholder for every tool name (R6/EC-16),
 * so a tool call arriving during the bootstrap window returns a structured
 * error rather than a missing-tool error.
 *
 * The debug-gated tools get no placeholder unless `VMCP_DEBUG_TOOLS=on`
 * (VW-935). Skipping them here, rather than dropping them at activation the
 * way the mock tools are, keeps them out of `tools/list` during the bootstrap
 * window too, and with no placeholder their modules install nothing.
 */
function registerStartingPlaceholders(
  server: McpServer,
  debugTools: DebugToolsMode,
): Map<string, RegisteredTool> {
  const placeholders = new Map<string, RegisteredTool>();
  const callback = (): ToolResult => startingResult();
  const gated = new Set<string>(debugTools === 'on' ? [] : DEBUG_GATED_TOOL_NAMES);
  for (const name of [...CORE_TOOL_NAMES, ...MOCK_TOOL_NAMES]) {
    if (gated.has(name)) continue;
    placeholders.set(name, server.tool(name, PLACEHOLDER_SCHEMA, callback));
  }
  return placeholders;
}

/**
 * Hot-swap every placeholder for its real handler. Mock-only tools never have
 * real handlers in node mode, so their placeholders are dropped instead —
 * `tools/list` then reflects only the real surface (R11).
 */
function registerRealTools(
  server: McpServer,
  state: ServerState,
  placeholders: Map<string, RegisteredTool>,
  self: ClientId,
): void {
  if (state.config.adapter !== 'mock') {
    for (const name of MOCK_TOOL_NAMES) {
      placeholders.get(name)?.remove();
      placeholders.delete(name);
    }
  }
  registerDeviceTools(server, state, placeholders, self);
  registerSessionTools(server, state, placeholders);
  registerSetTools(server, state, placeholders);
  registerSetLogTools(server, state, placeholders);
  registerBarDisagreementTools(server, state, placeholders);
  registerMetricsTools(server, state, placeholders);
  registerExerciseTools(server, state, placeholders);
  registerTimerTools(server, state, placeholders);
  registerServerTools(server, state, placeholders);
  registerDebugTools(server, state, placeholders);
  // The coach-line sink reads `state.channels` at call time (VW-289): tools are
  // registered before `wireProcessState` finishes teeing the publisher.
  registerSystemTools(server, placeholders, undefined, state.voice, (line) =>
    publishCoachLine(state, line),
  );
  registerVoiceTools(server, state, placeholders, makeVoiceSafety(state), makeVoiceWeight(state));
  registerCueTools(server, state, placeholders);
  registerSlotTools(server, state, placeholders);
  registerProgressionTools(server, state, placeholders);
  registerIsometricTools(server, state, placeholders);
  registerPlanTools(server, state, placeholders);
  registerPlanScheduleTools(server, state, placeholders);
  registerWarmupRampTools(server, state, placeholders);
  registerProfileTools(server, state, placeholders);
  registerBaselineTools(server, state, placeholders);
  registerDriftGuardTools(server, state, placeholders);
  registerMrvGuardTools(server, state, placeholders);
  registerRirVelocityTools(server, state, placeholders);
  registerCoachingTools(server, state, placeholders);
  registerTrueCoachTools(server, state, placeholders);
  registerReportTools(server, state, placeholders);
  registerAccountabilityTools(server, state, placeholders);
  registerGoalTools(server, state, placeholders);
  registerLeaseTools(server, state, placeholders, self);
  if (state.config.adapter === 'mock') {
    registerMockTools(server, state, placeholders);
  }
  // LAST: the guard wraps whatever handler is installed, so it must run after
  // every registration above. Wrapping earlier would gate a placeholder's
  // `STARTING` response instead of the real work.
  applyLeaseGuard(placeholders, state, self);
  // Outermost, so a lease refusal is recorded too (VW-892).
  applyMcpAudit(placeholders, state, self);
  // The session journal's line covers the guard and the audit too (VW-1059).
  applyToolCallJournal(placeholders, state);
}

// Server-level onboarding text handed to every connecting client (VW-126).
// Tool descriptions cover individual calls; this covers what a client cannot
// infer from any single one — how the namespaces divide up, and which surfaces
// read internal state rather than prescribe an action.
const SERVER_INSTRUCTIONS = [
  'Voltras MCP drives a Voltra cable-resistance trainer and records what it measures.',
  '',
  'Namespaces:',
  '- `device.*`, `slot.*`, `bilateral.cascade` — connect over BLE and set weight, mode, chains, ' +
    'eccentric overload, isokinetic config. A `slot` is one device: `primary` for single-device ' +
    'flows, `left`/`right` for bilateral.',
  '- `session.*` / `set.*` — the recording lifecycle. Open a session, then a set per working ' +
    'bout; `set.end` is what persists reps and triggers downstream derivation, so never skip it.',
  '- `exercise.*` — the exercise catalog (search by name, get by id).',
  '- `metrics.compute` — derived analytics over recorded work (VBT, rep quality, fatigue, ' +
    'volume, readiness, strength), selected by the `pipeline` field.',
  '- `plan.*` — programs, blocks, weeks, workout templates, planned exercises, and progression ' +
    'suggestions.',
  '- `profile.*`, `progression.*` — athlete self-report, derived tier signal, and per-exercise ' +
    'history.',
  '- `timer.*`, `system.speak`, `system.listen_*` — rest timers and local voice I/O.',
  '- `system.set_cues` — turn the automatic spoken cues (and the mid-set subset) on or off ' +
    'at runtime; `server.health` reports the live values.',
  '- `system.lease_*` — the single-writer lease over the device. Acquire before driving hardware.',
  '- `server.health`, `debug.*`, `mock.*` — operator diagnostics and the mock-adapter surface.',
  '- `coaching.explain` — RP-derived coaching knowledge on demand, by topic (onboarding/live/' +
    'meso/diet). Always returns tier-qualified prose plus its source citations; never a bare ' +
    'number.',
  '',
  'DASHBOARD: a local web dashboard may be running alongside this server. Its existence and URL ' +
    'are NOT in this instructions text (the dashboard binds after this text is already sent) — ' +
    'call `server.health` and read `dashboardAvailable`/`dashboardUrl` (VW-127/VW-128). When ' +
    'available, suggest the URL to the user rather than assuming they already know about it.',
  '',
  'DIAGNOSTIC-ONLY surfaces: `driftguard.check`, `mrvguard.check`, and `baselines.get` are reads ' +
    'over internal state, not prescriptive tools. `baselines.get` reports how much the server ' +
    'knows about an exercise (the COLD -> SHAPE_ONLY -> PROVISIONAL -> CALIBRATED -> STALE ' +
    'confidence machine); `driftguard.check` reports whether two sessions are comparable enough ' +
    'for the in-process detectors to have used them; `mrvguard.check` reports whether two ' +
    'consecutive sessions underperformed their prior benchmark (the B04 MRV/under-recovery ' +
    'signal). None returns a recommendation, and any code that acts on these verdicts calls the ' +
    'underlying function in-process rather than through the tool — treat all three as "why did ' +
    'the system decide that", never as a coaching answer to relay verbatim.',
  '',
  'FATIGUE CHANNELS: soreness and recovery timing move set count; only measured performance ' +
    'decline drives the fatigue-reduction ladder (`deloadAdvisory` on `plan.next_workout`). ' +
    'Subjective fatigue never triggers a rung on its own. Relay an advised rung as a suggestion ' +
    'and let the lifter decide; never apply it. File their answer with ' +
    '`plan.respond_deload_advisory`, never one of your own.',
].join('\n');

export interface ClientConnectionOptions {
  /** `VMCP_DEBUG_TOOLS`; read before bootstrap, so it is passed in here. */
  readonly debugTools?: DebugToolsMode;
}

/**
 * Build a client connection: an `McpServer` with placeholder tools and
 * resources registered, ready for `server.connect(transport)`.
 *
 * Resources are registered here, BEFORE the caller connects a transport,
 * because `registerResource` extends server capabilities and the SDK forbids
 * that after connect. They read through a lazy box that {@link
 * ClientConnection.activate} fills, so their callbacks resolve against live
 * state once bootstrap completes. The box enumerates slots at read time, so
 * bilateral flows that allocate `'left'`/`'right'` after bootstrap surface in
 * the resource list automatically.
 */
export function createClientConnection(
  clientId: ClientId = mintClientId(),
  options: ClientConnectionOptions = {},
): ClientConnection {
  const server = new McpServer(
    { name: 'voltras-mcp', version: '0.1.0' },
    {
      instructions: SERVER_INSTRUCTIONS,
      capabilities: {
        tools: {},
        resources: { subscribe: true },
        // Experimental: declares support for `claude/channel` push events so
        // hosts that opt in route our notifications/claude/channel messages
        // back to the model inline as <channel> tags. Hosts without channel
        // support silently ignore the declaration. See
        // state/channel-publisher.ts for delivery semantics.
        experimental: { 'claude/channel': {} },
      },
    },
  );
  const channels = new McpChannelPublisher(server);
  const placeholders = registerStartingPlaceholders(server, options.debugTools ?? 'off');

  const stateBox: { value?: ServerState } = {};
  const lazyState = {
    liveForSlot: (slotId: string) => stateBox.value?.slots.get(slotId)?.live,
    slotIds: () => (stateBox.value ? [...stateBox.value.slots.keys()] : []),
    repSource: () => stateBox.value?.config.repSource ?? 'analytics',
  };
  registerDeviceResource(server, lazyState);
  registerSessionResource(server, lazyState);
  registerSetResource(server, lazyState);

  return {
    clientId,
    server,
    placeholders,
    channels,
    activate(state: ServerState): void {
      stateBox.value = state;
      registerRealTools(server, state, placeholders, clientId);
    },
    async close(state: ServerState): Promise<void> {
      // A departed client cannot drive the device, so its lease must not strand
      // the hardware until the idle timeout. But releasing alone would hand the
      // NEXT client a still-loaded cable, which is the same hazard a forced
      // steal guards against — so surrender first when this client was driving.
      //
      // stdio pipes drop routinely here: VMCP-01.25 (F11) documents Claude Code
      // abandoning the pipe on reconnect rather than closing it. So this is the
      // ordinary path, not an exotic one, and surrendering also PERSISTS the
      // in-flight set that would otherwise be lost.
      if (state.lease.isHeldBy(clientId) && needsSurrender(state)) {
        // Freeze first, as the steal and release paths do: a departing client
        // can still have an in-flight write tool that would re-engage the motor
        // while we are unloading.
        //
        // If another client is ALREADY mid-handover it is surrendering the
        // device for us, so we neither surrender nor touch the freeze. Calling
        // abortTransfer() unconditionally here would unfreeze THEIR transfer
        // mid-surrender and reopen the window this exists to close.
        let frozenByUs = false;
        try {
          state.lease.beginTransfer();
          frozenByUs = true;
        } catch {
          // Another client is already mid-handover; leave its freeze alone.
        }
        if (frozenByUs) {
          try {
            // Nobody is left to read the result, so a slot that may still be
            // loaded is logged. The next holder sees it too: the slot keeps its
            // load-uncertainty mark, which device.get_state reports (VW-1027).
            logUnreleasedSlots(await surrenderDevice(state), 'surrender on client disconnect');
          } catch (err) {
            log.error('failed to surrender the device on client disconnect', err);
          } finally {
            state.lease.abortTransfer();
          }
        }
      }
      state.lease.releaseOnDisconnect(clientId);
      state.clients.delete(clientId);
      // These two fields are process-wide but currently point at whichever
      // connection wired them (see wireProcessState). If that was US, clear them
      // rather than leave a dangling reference — otherwise the event bridge goes
      // on publishing into a closed McpServer. Fanning them out per client is
      // VMCP-01.63; this just stops close() making it worse.
      if (state.server === server) {
        delete state.server;
        state.channels = noopChannelPublisher;
      }
      // Drop the state reference so a closed connection's resource callbacks
      // cannot resolve against live state after teardown.
      delete stateBox.value;
      await server.close();
    },
  };
}
