// `server.*` diagnostic tools.
//
// The single tool here, `server.health`, is the "is the right build / SDK /
// adapter actually running" check. It returns:
//   - version       — voltras-mcp's package.json version (read once at module
//                     load).
//   - build         — best-effort short git SHA of the running tree (`unknown`
//                     when git is unavailable or the cwd isn't a repo).
//   - adapter       — `state.config.adapter` ('node' | 'mock').
//   - sdkVersion    — version field from the *resolved* @voltras/node-sdk
//                     package.json so a tarball install reports its real
//                     version, not whatever the parent's package.json says.
//   - analyticsVersion — same trick for @voltras/workout-analytics.
//   - dbPath        — `state.config.dbPath`.
//   - logLevel      — `state.config.logLevel`.
//   - loadLimitLbs  — the load limit in force, from VMCP_LOAD_LIMIT_LBS; null
//                     when unset, meaning no limit (VW-1052). Read-only.
//   - cues / cuesMidSet — LIVE spoken-cue switches (`state.cueSettings`), not
//                     the env vars they were seeded from; `system.set_cues`
//                     moves them at runtime (VMCP-02.85).
//   - channelsWired — a real (non-noop) `claude/channel` publisher is
//                     installed, so the server IS emitting channel
//                     notifications (see below).
//   - channelsLastConfirmedAt — ISO timestamp of the last model-confirmed
//                     channel delivery (reply-tool round-trip), or null.
//   - voiceReady    — presence of the native addon and model that
//                     transcription loads (VW-962); `whisperCli` is deprecated
//                     and mirrors `addon`. `addon: false` means transcription
//                     falls back to the CLI backend, not that speech cannot
//                     transcribe.
//
// Resolution and version reads happen at module load time; the per-call
// handler composes the output from them. Two things are read per call:
// `channelsWired`, off the currently-wired publisher, and `voiceReady`, from
// disk, because the model downloads when the mic is first armed and a cached
// probe would report it missing until restart.

import type { McpServer, RegisteredTool } from '@modelcontextprotocol/sdk/server/mcp.js';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { CuesMidSetMode } from '../config.js';
import { ServerHealthInput } from '../schemas/server.js';
import { noopChannelPublisher } from '../state/channel-publisher.js';
import type { ServerState } from '../state/server-state.js';
import { readVoiceReady } from '../voice/whisper-paths.js';
import { wrapHandler } from './helpers.js';

interface PlaceholderTools {
  get(name: string): RegisteredTool | undefined;
}

interface PackageJsonShape {
  version?: string;
}

const require = createRequire(import.meta.url);

/**
 * Walk up from `start` to find the nearest package.json containing a `name`
 * matching `expectedName`. Used to anchor voltras-mcp's own version read at
 * the right manifest (the resolved SDK / analytics manifests are located
 * separately via `require.resolve`).
 */
function readVoltrasMcpVersion(): string {
  try {
    const here = fileURLToPath(import.meta.url);
    // Walk up: dist/tools/server-tools.js -> dist/tools -> dist -> repo root
    let dir = dirname(here);
    for (let i = 0; i < 6; i += 1) {
      const candidate = join(dir, 'package.json');
      try {
        const body = readFileSync(candidate, 'utf8');
        const parsed = JSON.parse(body) as PackageJsonShape & { name?: string };
        if (parsed.name === 'voltras-mcp' && typeof parsed.version === 'string') {
          return parsed.version;
        }
      } catch {
        // not a package.json here — keep walking
      }
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  } catch {
    // fall through
  }
  return 'unknown';
}

/**
 * Resolve a dependency's package.json via `require.resolve(<pkg>/package.json)`
 * and return its `version` field. Reflects the actual installed version even
 * for tarball / file: installs whose declared range in voltras-mcp's
 * package.json may not match what's on disk.
 */
function readResolvedDependencyVersion(pkg: string): string {
  try {
    const manifestPath = require.resolve(`${pkg}/package.json`);
    const body = readFileSync(manifestPath, 'utf8');
    const parsed = JSON.parse(body) as PackageJsonShape;
    return parsed.version ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

/**
 * Best-effort current git short SHA. Returns 'unknown' on any failure (cwd
 * not a repo, git binary missing, detached state, etc.) so the tool never
 * surfaces a noisy error for what is purely informational output.
 */
function readGitShortSha(): string {
  try {
    const out = execSync('git rev-parse --short HEAD', {
      stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf8',
    }).trim();
    if (out.length === 0) return 'unknown';
    return out;
  } catch {
    return 'unknown';
  }
}

// Resolved once at module load; subsequent server.health calls reuse these.
const VMCP_VERSION = readVoltrasMcpVersion();
const SDK_VERSION = readResolvedDependencyVersion('@voltras/node-sdk');
const ANALYTICS_VERSION = readResolvedDependencyVersion('@voltras/workout-analytics');
const BUILD_SHA = readGitShortSha();

/**
 * Reported state of the `claude/channel` push surface.
 *
 * `runServer` always declares the server-side `claude/channel` capability and
 * installs a real publisher, so the server always *intends* to push. Whether
 * those pushes actually reach the model depends on the host being launched with
 * `--dangerously-load-development-channels`, but — critically — that opt-in is
 * a host-internal routing decision that is INVISIBLE to the server: Claude Code
 * declares no matching client capability, and `notifications/claude/channel` is
 * fire-and-forget with no ack (events drop silently when channels aren't loaded).
 * See https://code.claude.com/docs/en/channels-reference.
 *
 * So the server can only truthfully report whether it is *emitting* events, not
 * whether they are *delivered*. `channelsWired` reports exactly that. Actual
 * end-to-end delivery is confirmed via the reply-tool round-trip: push a probe
 * with `debug.push_test_channel` and echo its nonce back with
 * `debug.confirm_channel`. `channelsLastConfirmedAt` surfaces the timestamp of
 * the most recent such confirmation, giving a persistent in-band signal that
 * channels are live (VMCP-01.42 corrects the earlier VMCP-02.30 flags, which
 * read a client capability the host never sends and so always reported
 * `channelsDegraded` even while pushes were live).
 */
interface ChannelStatus {
  /**
   * A real (non-noop) publisher is installed, so the server IS emitting
   * `claude/channel` notifications. This is server-knowable and honest; it is
   * NOT a delivery guarantee (see above). False when no real publisher is
   * wired (e.g. tests), since nothing is being pushed.
   */
  channelsWired: boolean;
  /**
   * ISO timestamp of the most recent model-confirmed channel delivery (via the
   * `debug.push_test_channel` → `debug.confirm_channel` round-trip), or null
   * when no delivery has been confirmed this process. Unlike `channelsWired`,
   * a non-null value here is positive proof the host is routing pushes to the
   * model — the only reliable delivery signal available server-side.
   */
  channelsLastConfirmedAt: string | null;
}

/**
 * Report the channel push surface. A real (non-noop) publisher means the server
 * is actively emitting events; delivery to the model is not directly observable,
 * so `channelsLastConfirmedAt` reflects the last reply-tool confirmation instead.
 */
function resolveChannelStatus(state: ServerState): ChannelStatus {
  const publisherWired = state.channels !== undefined && state.channels !== noopChannelPublisher;
  return {
    channelsWired: publisherWired,
    channelsLastConfirmedAt: state.channelDelivery?.snapshot().lastConfirmedAt ?? null,
  };
}

/**
 * Report the LIVE cue settings (VMCP-02.85) — the current values of
 * `state.cueSettings`, which start from `VMCP_CUES` / `VMCP_CUES_MIDSET` and
 * are then whatever `system.set_cues` last set them to. Before this, the only
 * way to check either was `ps eww -p <pid> | grep VMCP`, which is exactly why a
 * missing `VMCP_CUES_MIDSET` went unnoticed through a bench setup: mid-set cues
 * that never fire produce no error, just silence.
 */
function resolveCueStatus(state: ServerState): { cues: 'on' | 'off'; cuesMidSet: CuesMidSetMode } {
  return {
    cues: state.cueSettings.enabled ? 'on' : 'off',
    cuesMidSet: state.cueSettings.midSetMode,
  };
}

/**
 * Report the device write-lease (VMCP-01.61) so an operator can see who owns
 * the device without calling a second tool. Deliberately does NOT say whether
 * the CALLER holds it — `server.health` is registered without a client identity
 * and reporting a guess would be worse than reporting nothing. Use
 * `system.lease_status` for the caller-relative view.
 */
function resolveLeaseStatus(state: ServerState): {
  leaseHeldBy: string | null;
  leaseAcquiredAt: string | null;
} {
  const holder = state.lease.peek();
  return {
    leaseHeldBy: holder?.clientId ?? null,
    leaseAcquiredAt: holder === null ? null : new Date(holder.acquiredAt).toISOString(),
  };
}

/**
 * Hot-swap the `server.health` placeholder with the real handler. Mirrors
 * the install pattern used by the device/session/set tool registries.
 */
export function registerServerTools(
  _server: McpServer,
  state: ServerState,
  placeholders: PlaceholderTools,
): void {
  const tool = placeholders.get('server.health');
  if (tool === undefined) {
    throw new Error('tool placeholder not registered: server.health');
  }
  tool.update({
    paramsSchema: ServerHealthInput.shape,
    description:
      'Report server/process health: version, build, active adapter (real/mock), SDK and ' +
      'analytics-package versions, db path, log level, the load limit in force (`loadLimitLbs`, ' +
      'from VMCP_LOAD_LIMIT_LBS; null means no limit is set; device writes over it are refused and no tool ' +
      'can change it), live spoken-cue settings ' +
      '(`cues`/`cuesMidSet` — the values `system.set_cues` last set, not just the env vars), ' +
      'whether the server auto-arms a set on the first idle rep of an open session (`autoArm`, ' +
      'from VMCP_AUTO_ARM), which rule decides the mid-set ending cue (`effortCue`: `off` is ' +
      "the watch's own triggers, `on` is the effort resolver's one cue per set, from " +
      'VOLTRAS_EFFORT_CUE), whether the raw-device diagnostics `device.send_raw` and ' +
      '`debug.recent_frames` are registered (`debugTools`, from VMCP_DEBUG_TOOLS), ' +
      'push-channel status, device-lease ' +
      'status, voice-input readiness, read from disk on each call (`voiceReady.addon` — false ' +
      'means the `nodejs-whisper` native addon is missing; `voiceReady.model` — false means the ' +
      'default speech model is not on disk yet, and `system.listen_start` downloads it), ' +
      'and dashboard-sidecar availability. Useful for diagnosing "is this the server I ' +
      'think it is", "who holds the device lease", "are spoken cues actually armed", "can voice ' +
      'input work at all", and "is ' +
      'there a dashboard to point the user ' +
      'at" without a dedicated call for each. `dashboardAvailable`/`dashboardUrl` are the only ' +
      'way to learn the local dashboard exists — it is never mentioned in server instructions ' +
      '(the dashboard binds after those are already sent) and has no MCP tool or resource of ' +
      'its own; when available, suggest the URL to the user rather than relaying it silently. ' +
      '`dashboardUrl` is the full SPA address (it ends in `/app`) and names the port THIS ' +
      'session actually bound — not always the default, since a port already held by another ' +
      'session falls back to an OS-assigned one. Give it to the user verbatim. ' +
      '`dashboardDisabledReason` is `"disabled"` when `VMCP_DASHBOARD_PORT=off` turned the ' +
      'sidecar off on purpose, and `null` for every other unavailable case (e.g. a port conflict). ' +
      '`remoteAccess` says whether paired phones and tablets can reach the dashboard ' +
      '(`listening`), and the `reason` when they cannot. `dashboardControl` is what a dashboard ' +
      'screen may do to the units, from VMCP_DASHBOARD_CONTROL; no tool can change it.',
    callback: wrapHandler(ServerHealthInput, () =>
      Promise.resolve({
        version: VMCP_VERSION,
        build: BUILD_SHA,
        adapter: state.config.adapter,
        sdkVersion: SDK_VERSION,
        analyticsVersion: ANALYTICS_VERSION,
        dbPath: state.config.dbPath,
        logLevel: state.config.logLevel,
        loadLimitLbs: state.config.loadLimitLbs ?? null,
        autoArm: state.config.autoArm,
        effortCue: state.config.effortCue,
        debugTools: state.config.debugTools,
        ...resolveCueStatus(state),
        voiceReady: readVoiceReady(),
        dashboardAvailable: state.dashboard?.available ?? false,
        dashboardUrl: state.dashboard?.url ?? null,
        dashboardDisabledReason: state.dashboard?.disabledReason ?? null,
        remoteAccess: state.remoteAccess ?? null,
        dashboardControl: state.config.dashboardControl,
        ...resolveChannelStatus(state),
        ...resolveLeaseStatus(state),
      }),
    ) as never,
  });
}
